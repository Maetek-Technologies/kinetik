import type { StoredQuote } from '../adapters/contracts';
import { canonicalJson } from '../primitives/canonical-json';
import type { CurrencyCode } from '../primitives/money';
import type { Product } from '../products/schema';
import type { CheckoutSession } from '../workflow/schema';
import { type QuoteLineItem, type QuoteResult, evaluatePricing } from './engine';
import type { RuleSet } from './schema';

export interface PricingAuditSignature {
  algorithm: 'HMAC-SHA256';
  keyId?: string;
  value: string;
}

export interface PricingAuditRecord {
  version: '1';
  generatedAt: string;
  tenantId: string;
  sessionId: string;
  productId: string;
  workflowId: string;
  workflowVersion: number;
  quote: {
    id: string;
    ruleSetId: string;
    ruleSetVersion: number;
    createdAt: string;
    expiresAt: string;
    currency: CurrencyCode;
    subtotalMinor: number;
    totalMinor: number;
    eligible: boolean;
    cartContext: StoredQuote['cartContext'];
    environmentContext: StoredQuote['environmentContext'];
    lineItems: QuoteLineItem[];
    trace: QuoteResult['trace'];
  };
  finalPricing?: {
    ruleSetId: string;
    ruleSetVersion: number;
    recalculatedAt?: string;
    metrics?: Record<string, unknown>;
    subtotalMinor: number;
    totalMinor: number;
    tipMinor: number;
    finalChargeMinor: number;
    lineItems: QuoteLineItem[];
    trace: QuoteResult['trace'];
  };
  settlement: {
    paymentIntentId?: string;
    paymentStatus?: string;
    authorizedAmountMinor?: number;
    capturedAmountMinor?: number;
    refundedAmountMinor?: number;
    shortfallMinor: number;
    varianceFromQuoteMinor?: number;
    varianceFromFinalMinor?: number;
  };
  integrity: {
    digestAlgorithm: 'SHA-256';
    canonicalDigest: string;
    signature?: PricingAuditSignature;
  };
}

export interface BuildPricingAuditInput {
  session: CheckoutSession;
  quote: StoredQuote;
  signingSecret?: string;
  signingKeyId?: string;
  generatedAt?: string;
}

export interface LineItemDiff {
  code: string;
  label: string;
  baselineAmountMinor: number;
  replayedAmountMinor: number;
  deltaMinor: number;
}

export interface PricingReplayDelta {
  baselineRuleSetId: string;
  baselineRuleSetVersion: number;
  replayedRuleSetId: string;
  replayedRuleSetVersion: number;
  baselineEligible: boolean;
  replayedEligible: boolean;
  baselineSubtotalMinor: number;
  replayedSubtotalMinor: number;
  baselineTotalMinor: number;
  replayedTotalMinor: number;
  deltaMinor: number;
  deterministicMatch: boolean;
  lineItemDiffs: LineItemDiff[];
  traceChangedRuleIds: string[];
  replayedResult: QuoteResult;
}

export interface SessionReplayResult {
  sessionId: string;
  quoteId: string;
  pinnedRuleSet: {
    id: string;
    version: number;
  };
  initialQuote: PricingReplayDelta;
  finalMetered?: PricingReplayDelta;
  candidateComparison?: {
    ruleSet: {
      id: string;
      version: number;
    };
    initialQuote: PricingReplayDelta;
    finalMetered?: PricingReplayDelta;
  };
}

export interface ReplaySessionPricingInput {
  session: CheckoutSession;
  quote: StoredQuote;
  product: Product;
  pinnedRuleSet: RuleSet;
  candidateRuleSet?: RuleSet;
}

interface TextEncoderLike {
  encode(input: string): Uint8Array;
}

interface CryptoKeyLike {
  readonly type: string;
}

interface SubtleCryptoLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: string; hash: string },
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<CryptoKeyLike>;
  sign(algorithm: string, key: CryptoKeyLike, data: Uint8Array): Promise<ArrayBuffer>;
}

const runtimeGlobals = globalThis as unknown as {
  TextEncoder?: new () => TextEncoderLike;
  crypto?: { subtle?: SubtleCryptoLike };
};

function encodeUtf8(input: string): Uint8Array {
  const Encoder = runtimeGlobals.TextEncoder;
  if (!Encoder) {
    throw new Error('TextEncoder is required for pricing audit digests');
  }
  return new Encoder().encode(input);
}

function toHex(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function getSubtleCrypto(): SubtleCryptoLike {
  const subtle = runtimeGlobals.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is required for pricing audit digests');
  }
  return subtle;
}

async function sha256Hex(content: string): Promise<string> {
  const digest = await getSubtleCrypto().digest('SHA-256', encodeUtf8(content));
  return toHex(digest);
}

async function hmacSha256Hex(secret: string, content: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const key = await subtle.importKey(
    'raw',
    encodeUtf8(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await subtle.sign('HMAC', key, encodeUtf8(content));
  return toHex(sig);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractFinalQuote(value: unknown): QuoteResult | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  if (
    typeof value.totalMinor === 'number' &&
    typeof value.subtotalMinor === 'number' &&
    Array.isArray(value.lineItems) &&
    Array.isArray(value.trace)
  ) {
    return value as unknown as QuoteResult;
  }
  return null;
}

function computeCanonicalBody(record: Omit<PricingAuditRecord, 'integrity'>): string {
  return canonicalJson(record);
}

/**
 * Produces a canonical, tamper-evident quote-vs-charge audit record for a checkout session.
 * Uses Web Crypto (`crypto.subtle`) so it works identically in Node, Bun, Cloudflare Workers, and browsers.
 */
export async function buildPricingAuditRecord(
  input: BuildPricingAuditInput,
): Promise<PricingAuditRecord> {
  const { session, quote } = input;
  const generatedAt = input.generatedAt ?? session.updatedAt;
  const ctx = session.context;

  const finalQuote = extractFinalQuote(ctx.finalQuote);
  const tipMinor = asNumber(ctx.tipMinor) ?? 0;
  const finalChargeMinor =
    finalQuote !== null
      ? (asNumber(ctx.finalChargeMinor) ?? finalQuote.totalMinor + tipMinor)
      : undefined;

  const paymentIntentId = asString(ctx.paymentIntentId);
  const paymentStatus = asString(ctx.paymentStatus);
  const authorizedAmountMinor = asNumber(ctx.authorizedAmountMinor);
  const capturedAmountMinor = asNumber(ctx.capturedAmountMinor);
  const refundedAmountMinor = asNumber(ctx.refundedAmountMinor);
  const shortfallMinor = asNumber(ctx.paymentShortfallMinor) ?? 0;

  const body: Omit<PricingAuditRecord, 'integrity'> = {
    version: '1',
    generatedAt,
    tenantId: session.tenantId,
    sessionId: session.id,
    productId: session.productId,
    workflowId: session.workflowId,
    workflowVersion: session.workflowVersion,
    quote: {
      id: quote.id,
      ruleSetId: quote.ruleSetId,
      ruleSetVersion: quote.ruleSetVersion,
      createdAt: quote.createdAt,
      expiresAt: quote.expiresAt,
      currency: quote.result.currency,
      subtotalMinor: quote.result.subtotalMinor,
      totalMinor: quote.result.totalMinor,
      eligible: quote.result.eligible,
      cartContext: quote.cartContext,
      environmentContext: quote.environmentContext,
      lineItems: quote.result.lineItems,
      trace: quote.result.trace,
    },
    ...(finalQuote !== null && finalChargeMinor !== undefined
      ? {
          finalPricing: {
            ruleSetId: quote.ruleSetId,
            ruleSetVersion: quote.ruleSetVersion,
            ...(asString(ctx.finalRecalculatedAt)
              ? { recalculatedAt: asString(ctx.finalRecalculatedAt) }
              : {}),
            ...(isPlainRecord(ctx.finalMetrics) ? { metrics: ctx.finalMetrics } : {}),
            subtotalMinor: finalQuote.subtotalMinor,
            totalMinor: finalQuote.totalMinor,
            tipMinor,
            finalChargeMinor,
            lineItems: finalQuote.lineItems,
            trace: finalQuote.trace,
          },
        }
      : {}),
    settlement: {
      ...(paymentIntentId ? { paymentIntentId } : {}),
      ...(paymentStatus ? { paymentStatus } : {}),
      ...(authorizedAmountMinor !== undefined ? { authorizedAmountMinor } : {}),
      ...(capturedAmountMinor !== undefined ? { capturedAmountMinor } : {}),
      ...(refundedAmountMinor !== undefined ? { refundedAmountMinor } : {}),
      shortfallMinor,
      ...(capturedAmountMinor !== undefined
        ? { varianceFromQuoteMinor: capturedAmountMinor - quote.result.totalMinor }
        : {}),
      ...(capturedAmountMinor !== undefined && finalChargeMinor !== undefined
        ? { varianceFromFinalMinor: capturedAmountMinor - finalChargeMinor }
        : {}),
    },
  };

  const canonicalDigest = await sha256Hex(computeCanonicalBody(body));
  const signature = input.signingSecret
    ? {
        algorithm: 'HMAC-SHA256' as const,
        ...(input.signingKeyId ? { keyId: input.signingKeyId } : {}),
        value: await hmacSha256Hex(input.signingSecret, canonicalDigest),
      }
    : undefined;

  return {
    ...body,
    integrity: {
      digestAlgorithm: 'SHA-256',
      canonicalDigest,
      ...(signature ? { signature } : {}),
    },
  };
}

/** Verifies the canonical SHA-256 digest and optional HMAC-SHA256 signature of an audit record. */
export async function verifyPricingAuditRecord(
  record: PricingAuditRecord,
  signingSecret?: string,
): Promise<{ digestValid: boolean; signatureValid?: boolean }> {
  const { integrity, ...body } = record;
  const expectedDigest = await sha256Hex(computeCanonicalBody(body));
  const digestValid = expectedDigest === integrity.canonicalDigest;

  if (!signingSecret || !integrity.signature) {
    return { digestValid };
  }
  const expectedSig = await hmacSha256Hex(signingSecret, integrity.canonicalDigest);
  return {
    digestValid,
    signatureValid: expectedSig === integrity.signature.value,
  };
}

function diffLineItems(baseline: QuoteLineItem[], replayed: QuoteLineItem[]): LineItemDiff[] {
  const baselineByKey = new Map<string, { label: string; amount: number }>();
  const replayedByKey = new Map<string, { label: string; amount: number }>();

  for (const item of baseline) {
    const prev = baselineByKey.get(item.code);
    baselineByKey.set(item.code, {
      label: item.label,
      amount: (prev?.amount ?? 0) + item.amountMinor,
    });
  }
  for (const item of replayed) {
    const prev = replayedByKey.get(item.code);
    replayedByKey.set(item.code, {
      label: item.label,
      amount: (prev?.amount ?? 0) + item.amountMinor,
    });
  }

  const allCodes = new Set([...baselineByKey.keys(), ...replayedByKey.keys()]);
  const diffs: LineItemDiff[] = [];
  for (const code of allCodes) {
    const baseEntry = baselineByKey.get(code);
    const replayEntry = replayedByKey.get(code);
    const baselineAmountMinor = baseEntry?.amount ?? 0;
    const replayedAmountMinor = replayEntry?.amount ?? 0;
    if (baselineAmountMinor !== replayedAmountMinor) {
      diffs.push({
        code,
        label: replayEntry?.label ?? baseEntry?.label ?? code,
        baselineAmountMinor,
        replayedAmountMinor,
        deltaMinor: replayedAmountMinor - baselineAmountMinor,
      });
    }
  }
  return diffs;
}

function traceSignature(entry: QuoteResult['trace'][number]): string {
  return `${entry.matched}:${entry.subtotalBeforeMinor}->${entry.subtotalAfterMinor}:${entry.lineItemsAdded.length}:${entry.rejections.length}`;
}

function diffTraceRules(baseline: QuoteResult['trace'], replayed: QuoteResult['trace']): string[] {
  const baseById = new Map(baseline.map((t) => [t.ruleId, traceSignature(t)]));
  const replayById = new Map(replayed.map((t) => [t.ruleId, traceSignature(t)]));
  const allIds = new Set([...baseById.keys(), ...replayById.keys()]);
  const changed: string[] = [];
  for (const ruleId of allIds) {
    if (baseById.get(ruleId) !== replayById.get(ruleId)) {
      changed.push(ruleId);
    }
  }
  return changed;
}

function buildReplayDelta(
  baseline: QuoteResult,
  baselineRuleSet: { id: string; version: number },
  replayed: QuoteResult,
  replayedRuleSet: { id: string; version: number },
): PricingReplayDelta {
  const lineItemDiffs = diffLineItems(baseline.lineItems, replayed.lineItems);
  const traceChangedRuleIds = diffTraceRules(baseline.trace, replayed.trace);
  const deltaMinor = replayed.totalMinor - baseline.totalMinor;
  const deterministicMatch =
    baseline.eligible === replayed.eligible &&
    baseline.subtotalMinor === replayed.subtotalMinor &&
    baseline.totalMinor === replayed.totalMinor &&
    lineItemDiffs.length === 0 &&
    traceChangedRuleIds.length === 0;

  return {
    baselineRuleSetId: baselineRuleSet.id,
    baselineRuleSetVersion: baselineRuleSet.version,
    replayedRuleSetId: replayedRuleSet.id,
    replayedRuleSetVersion: replayedRuleSet.version,
    baselineEligible: baseline.eligible,
    replayedEligible: replayed.eligible,
    baselineSubtotalMinor: baseline.subtotalMinor,
    replayedSubtotalMinor: replayed.subtotalMinor,
    baselineTotalMinor: baseline.totalMinor,
    replayedTotalMinor: replayed.totalMinor,
    deltaMinor,
    deterministicMatch,
    lineItemDiffs,
    traceChangedRuleIds,
    replayedResult: replayed,
  };
}

function resolveMeteredReplayInputs(
  session: CheckoutSession,
  quote: StoredQuote,
): { metrics: Record<string, unknown>; timestamp: string } {
  let timestamp = asString(session.context.finalRecalculatedAt);
  let metrics: Record<string, unknown> | undefined = isPlainRecord(session.context.finalMetrics)
    ? { ...session.context.finalMetrics }
    : undefined;

  if (!metrics || !timestamp) {
    for (let i = session.history.length - 1; i >= 0; i -= 1) {
      const entry = session.history[i];
      if (!entry) {
        continue;
      }
      if (entry.effectsEmitted.some((effect) => effect.type === 'RECALCULATE_FINAL_QUOTE')) {
        timestamp ??= entry.timestamp;
        if (!metrics) {
          const merged: Record<string, unknown> = { ...(quote.cartContext.metrics ?? {}) };
          const payload = entry.payload ?? {};
          if (typeof payload.actualDistanceMiles === 'number') {
            merged.distanceMiles = payload.actualDistanceMiles;
          }
          if (typeof payload.actualDurationMinutes === 'number') {
            merged.durationMinutes = payload.actualDurationMinutes;
          }
          if (isPlainRecord(payload.actualMetrics)) {
            Object.assign(merged, payload.actualMetrics);
          }
          metrics = merged;
        }
        break;
      }
    }
  }

  return {
    metrics: metrics ?? { ...(quote.cartContext.metrics ?? {}) },
    timestamp: timestamp ?? session.updatedAt,
  };
}

function didFinalQuoteSkipEligibility(
  session: CheckoutSession,
  baselineFinal: QuoteResult,
  pinnedRuleSet: RuleSet,
): boolean {
  if (pinnedRuleSet.rules.some((rule) => rule.enabled && rule.phase === 'eligibility')) {
    return !baselineFinal.trace.some((entry) => entry.phase === 'eligibility');
  }
  for (let i = session.history.length - 1; i >= 0; i -= 1) {
    const entry = session.history[i];
    if (!entry) {
      continue;
    }
    const recalc = entry.effectsEmitted.find((effect) => effect.type === 'RECALCULATE_FINAL_QUOTE');
    if (recalc) {
      return recalc.params?.enforceEligibility !== true;
    }
  }
  return false;
}

/**
 * Re-evaluates a session's stored quote (and optional metered final quote) against its pinned
 * ruleset version to prove zero drift, and optionally diffs the same inputs against a candidate ruleset.
 */
export function replaySessionPricing(input: ReplaySessionPricingInput): SessionReplayResult {
  const { session, quote, product, pinnedRuleSet, candidateRuleSet } = input;
  const pinnedRef = { id: quote.ruleSetId, version: quote.ruleSetVersion };

  const replayedInitial = evaluatePricing(
    product,
    quote.cartContext,
    quote.environmentContext,
    pinnedRuleSet,
  );
  const initialQuote = buildReplayDelta(quote.result, pinnedRef, replayedInitial, {
    id: pinnedRuleSet.id,
    version: pinnedRuleSet.version,
  });

  const baselineFinal = extractFinalQuote(session.context.finalQuote);
  const meteredInputs = baselineFinal ? resolveMeteredReplayInputs(session, quote) : null;
  const finalOptions = baselineFinal
    ? { skipEligibility: didFinalQuoteSkipEligibility(session, baselineFinal, pinnedRuleSet) }
    : undefined;

  const finalMetered =
    baselineFinal && meteredInputs
      ? buildReplayDelta(
          baselineFinal,
          pinnedRef,
          evaluatePricing(
            product,
            { ...quote.cartContext, metrics: meteredInputs.metrics },
            { ...quote.environmentContext, timestamp: meteredInputs.timestamp },
            pinnedRuleSet,
            finalOptions,
          ),
          { id: pinnedRuleSet.id, version: pinnedRuleSet.version },
        )
      : undefined;

  let candidateComparison: SessionReplayResult['candidateComparison'];
  if (candidateRuleSet) {
    const candidateRef = { id: candidateRuleSet.id, version: candidateRuleSet.version };
    const candidateInitial = evaluatePricing(
      product,
      quote.cartContext,
      quote.environmentContext,
      candidateRuleSet,
    );
    const candidateFinal =
      baselineFinal && meteredInputs
        ? buildReplayDelta(
            baselineFinal,
            pinnedRef,
            evaluatePricing(
              product,
              { ...quote.cartContext, metrics: meteredInputs.metrics },
              { ...quote.environmentContext, timestamp: meteredInputs.timestamp },
              candidateRuleSet,
              finalOptions,
            ),
            candidateRef,
          )
        : undefined;
    candidateComparison = {
      ruleSet: candidateRef,
      initialQuote: buildReplayDelta(quote.result, pinnedRef, candidateInitial, candidateRef),
      ...(candidateFinal ? { finalMetered: candidateFinal } : {}),
    };
  }

  return {
    sessionId: session.id,
    quoteId: quote.id,
    pinnedRuleSet: { id: pinnedRuleSet.id, version: pinnedRuleSet.version },
    initialQuote,
    ...(finalMetered ? { finalMetered } : {}),
    ...(candidateComparison ? { candidateComparison } : {}),
  };
}
