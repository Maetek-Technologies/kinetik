import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CheckoutSessionSchema,
  type PricingAuditRecord,
  type SessionReplayResult,
  type StoredQuote,
  replaySessionPricing,
  validateProduct,
  validateRuleSet,
  validateStoredRuleSet,
} from '@maetek/kinetik-core';
import { z } from 'zod';

export const ReplayInputSchema = z.object({
  session: CheckoutSessionSchema,
  quote: z.object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    productId: z.string().min(1),
    productSlug: z.string().min(1),
    ruleSetId: z.string().min(1),
    ruleSetVersion: z.number().int().positive(),
    cartContext: z.record(z.string(), z.unknown()),
    environmentContext: z.record(z.string(), z.unknown()),
    result: z.record(z.string(), z.unknown()),
    createdAt: z.string().min(1),
    expiresAt: z.string().min(1),
  }),
  product: z.unknown(),
  pinnedRuleSet: z.unknown(),
  candidateRuleSet: z.unknown().optional(),
});

export interface ReplayCommandResult {
  ok: boolean;
  command: 'replay';
  replay?: SessionReplayResult;
  audit?: PricingAuditRecord;
  error?: {
    code?: string;
    message: string;
  };
}

export interface ReplayCommandOptions {
  cwd: string;
  inputPath?: string;
  candidatePath?: string;
  url?: string;
  token?: string;
  tenantId?: string;
  sessionId?: string;
  audit?: boolean;
  fetch?: typeof globalThis.fetch;
}

/** Runs deterministic in-process price-trace replay from a validated JSON bundle. */
export function runReplayInProcess(input: unknown): ReplayCommandResult {
  try {
    const parsed = ReplayInputSchema.parse(input);
    const product = validateProduct(parsed.product);
    // The version the customer was quoted under, as stored.
    const pinnedRuleSet = validateStoredRuleSet(parsed.pinnedRuleSet);
    const candidateRuleSet =
      parsed.candidateRuleSet !== undefined ? validateRuleSet(parsed.candidateRuleSet) : undefined;

    const replay = replaySessionPricing({
      session: parsed.session,
      quote: parsed.quote as unknown as StoredQuote,
      product,
      pinnedRuleSet,
      candidateRuleSet,
    });

    return {
      ok: true,
      command: 'replay',
      replay,
    };
  } catch (error) {
    return {
      ok: false,
      command: 'replay',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Replays a session's pricing either locally from `--input <file>` or remotely against
 * `POST /v1/admin/sessions/:sessionId/replay` (or `GET /v1/checkout/sessions/:sessionId/audit`).
 */
export async function runReplayCommand(
  options: ReplayCommandOptions,
): Promise<ReplayCommandResult> {
  const candidateDoc = options.candidatePath
    ? (JSON.parse(
        readFileSync(path.resolve(options.cwd, options.candidatePath), 'utf8'),
      ) as unknown)
    : undefined;

  if (options.inputPath) {
    try {
      const raw = JSON.parse(
        readFileSync(path.resolve(options.cwd, options.inputPath), 'utf8'),
      ) as Record<string, unknown>;
      return runReplayInProcess({
        ...raw,
        ...(candidateDoc !== undefined ? { candidateRuleSet: candidateDoc } : {}),
      });
    } catch (error) {
      return {
        ok: false,
        command: 'replay',
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  if (!options.url || !options.token || !options.sessionId) {
    return {
      ok: false,
      command: 'replay',
      error: {
        message: 'Provide either --input <file> or (--url <api> --token <token> --session <id>).',
      },
    };
  }

  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = normalizeUrl(options.url);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
  };
  if (options.tenantId) {
    headers['X-Kinetik-Tenant'] = options.tenantId;
  }

  try {
    if (options.audit) {
      const response = await fetchImpl(
        `${baseUrl}/v1/checkout/sessions/${encodeURIComponent(options.sessionId)}/audit`,
        { method: 'GET', headers },
      );
      const json = (await response.json()) as {
        ok?: boolean;
        data?: { audit?: PricingAuditRecord };
        error?: { code?: string; message?: string };
      };
      if (!response.ok || !json.ok || !json.data?.audit) {
        return {
          ok: false,
          command: 'replay',
          error: {
            code: json.error?.code,
            message: json.error?.message ?? `Audit request failed (${response.status})`,
          },
        };
      }
      return { ok: true, command: 'replay', audit: json.data.audit };
    }

    headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(
      `${baseUrl}/v1/admin/sessions/${encodeURIComponent(options.sessionId)}/replay`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(candidateDoc !== undefined ? { candidateRuleSet: candidateDoc } : {}),
      },
    );
    const json = (await response.json()) as {
      ok?: boolean;
      data?: { replay?: SessionReplayResult };
      error?: { code?: string; message?: string };
    };
    if (!response.ok || !json.ok || !json.data?.replay) {
      return {
        ok: false,
        command: 'replay',
        error: {
          code: json.error?.code,
          message: json.error?.message ?? `Replay request failed (${response.status})`,
        },
      };
    }
    return { ok: true, command: 'replay', replay: json.data.replay };
  } catch (error) {
    return {
      ok: false,
      command: 'replay',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
