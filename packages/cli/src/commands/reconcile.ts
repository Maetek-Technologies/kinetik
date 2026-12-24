import type { ReconciliationReport } from '@maetek/kinetik-core';

export interface ReconcileCommandOptions {
  url: string;
  token: string;
  tenantId?: string;
  dryRun?: boolean;
  maxAutoResumeAgeHours?: number;
  holdWarningHours?: number;
  limit?: number;
  fetch?: typeof globalThis.fetch;
}

export interface ReconcileCommandResult {
  ok: boolean;
  command: 'reconcile';
  report?: ReconciliationReport;
  status?: number;
  error?: {
    code?: string;
    message: string;
  };
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Calls the Kinetik admin reconciliation endpoints (`/v1/admin/reconciliation` or
 * `/v1/admin/reconciliation/run`) to inspect or safely resume stuck checkout transitions.
 */
export async function runReconcileCommand(
  options: ReconcileCommandOptions,
): Promise<ReconcileCommandResult> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = normalizeUrl(options.url);
  const dryRun = options.dryRun === true;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
  };
  if (options.tenantId) {
    headers['X-Kinetik-Tenant'] = options.tenantId;
  }

  let endpoint: string;
  let method: 'GET' | 'POST';
  let body: string | undefined;

  if (dryRun) {
    const query = new URLSearchParams();
    if (options.maxAutoResumeAgeHours !== undefined) {
      query.set('maxAutoResumeAgeHours', String(options.maxAutoResumeAgeHours));
    }
    if (options.holdWarningHours !== undefined) {
      query.set('holdWarningHours', String(options.holdWarningHours));
    }
    if (options.limit !== undefined) {
      query.set('limit', String(options.limit));
    }
    const qs = query.toString();
    endpoint = `${baseUrl}/v1/admin/reconciliation${qs ? `?${qs}` : ''}`;
    method = 'GET';
  } else {
    endpoint = `${baseUrl}/v1/admin/reconciliation/run`;
    method = 'POST';
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({
      dryRun: false,
      ...(options.maxAutoResumeAgeHours !== undefined
        ? { maxAutoResumeAgeHours: options.maxAutoResumeAgeHours }
        : {}),
      ...(options.holdWarningHours !== undefined
        ? { holdWarningHours: options.holdWarningHours }
        : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
  }

  try {
    const response = await fetchImpl(endpoint, { method, headers, body });
    const json = (await response.json()) as {
      ok?: boolean;
      data?: { report?: ReconciliationReport };
      error?: { code?: string; message?: string };
    };

    if (!response.ok || !json.ok || !json.data?.report) {
      return {
        ok: false,
        command: 'reconcile',
        status: response.status,
        error: {
          code: json.error?.code,
          message: json.error?.message ?? `Reconciliation request failed (${response.status})`,
        },
      };
    }

    return {
      ok: true,
      command: 'reconcile',
      status: response.status,
      report: json.data.report,
    };
  } catch (error) {
    return {
      ok: false,
      command: 'reconcile',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
