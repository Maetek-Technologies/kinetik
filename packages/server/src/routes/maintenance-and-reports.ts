import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireAdmin, requireAdminRead } from '../http/guards';
import {
  parseSessionFilterQuery,
  parseSessionReportGroupBy,
  parseSessionReportTimeZone,
  readOptionalJsonBody,
  success,
} from '../http/request-parsing';
import { isBackOfficeRole } from '../types';
import { isPlainRecord } from '../util';

/** Reconciliation, sweep, and session reports. */
export function registerMaintenanceAndReportRoutes(
  app: KinetikApp,
  deps: ServerDependencies,
): void {
  // Reconciliation
  app.get('/v1/admin/reconciliation', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const parseOptionalNum = (name: string): number | undefined => {
      const raw = c.req.query(name);
      if (raw === undefined || raw === '') {
        return undefined;
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new HttpError(
          400,
          'INVALID_RECONCILIATION_OPTIONS',
          `Query parameter "${name}" must be a positive finite number`,
        );
      }
      return parsed;
    };
    const report = await deps.ops.reconcile(auth.tenantId, {
      dryRun: true,
      maxAutoResumeAgeHours: parseOptionalNum('maxAutoResumeAgeHours'),
      holdWarningHours: parseOptionalNum('holdWarningHours'),
      limit: parseOptionalNum('limit'),
    });
    return c.json(success({ report }));
  });

  app.post('/v1/admin/reconciliation/run', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    let body: Record<string, unknown> = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
      }
      if (!isPlainRecord(parsed)) {
        throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
      }
      body = parsed;
    }
    const report = await deps.ops.reconcile(auth.tenantId, {
      dryRun: body.dryRun === true,
      maxAutoResumeAgeHours:
        body.maxAutoResumeAgeHours !== undefined
          ? (body.maxAutoResumeAgeHours as number)
          : undefined,
      holdWarningHours:
        body.holdWarningHours !== undefined ? (body.holdWarningHours as number) : undefined,
      limit: body.limit !== undefined ? (body.limit as number) : undefined,
    });
    return c.json(success({ report }));
  });

  // Unified sweep: due state timeouts + interrupted payment reconciliation
  app.post('/v1/admin/sweep', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readOptionalJsonBody(c);
    const parseOptionalBool = (field: string): boolean | undefined => {
      if (body[field] === undefined) {
        return undefined;
      }
      if (typeof body[field] !== 'boolean') {
        throw new HttpError(400, 'INVALID_SWEEP_OPTIONS', `"${field}" must be a boolean`);
      }
      return body[field];
    };
    const report = await deps.ops.sweep(auth.tenantId, {
      dryRun: parseOptionalBool('dryRun') ?? false,
      skipTimeouts: parseOptionalBool('skipTimeouts'),
      skipReconciliation: parseOptionalBool('skipReconciliation'),
      ...(body.timeoutLimit !== undefined ? { timeoutLimit: body.timeoutLimit as number } : {}),
      ...(body.maxAutoResumeAgeHours !== undefined
        ? { maxAutoResumeAgeHours: body.maxAutoResumeAgeHours as number }
        : {}),
      ...(body.holdWarningHours !== undefined
        ? { holdWarningHours: body.holdWarningHours as number }
        : {}),
      ...(body.limit !== undefined ? { limit: body.limit as number } : {}),
    });
    return c.json(success({ report }));
  });

  // Reporting: server-side per-currency session totals & breakdowns
  app.get('/v1/admin/reports/sessions', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const { sortBy: _sortBy, ...filters } = parseSessionFilterQuery(c);
    const groupBy = parseSessionReportGroupBy(c);
    const timeZone = parseSessionReportTimeZone(c);
    const report = await deps.config.storage.summarizeSessions(auth.tenantId, {
      ...filters,
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(timeZone !== undefined ? { timeZone } : {}),
    });
    return c.json(success({ report }));
  });

  // Operator self-report: per-currency session totals & breakdowns scoped to the caller
  app.get('/v1/operator/reports/sessions', async (c) => {
    const auth = c.get('auth');
    if (auth.role !== 'operator' && !isBackOfficeRole(auth.role)) {
      throw new HttpError(
        403,
        'OPERATOR_REQUIRED',
        'This endpoint requires the operator, admin, or system role',
      );
    }
    const { sortBy: _sortBy, ...filters } = parseSessionFilterQuery(c);
    const groupBy = parseSessionReportGroupBy(c);
    const timeZone = parseSessionReportTimeZone(c);
    let scopedOperatorId = filters.operatorId;
    if (auth.role === 'operator') {
      if (filters.operatorId !== undefined && filters.operatorId !== auth.userId) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Operators cannot request reports for another operatorId',
        );
      }
      if (filters.customerId !== undefined) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Operators cannot filter session reports by customerId',
        );
      }
      scopedOperatorId = auth.userId;
    }
    const report = await deps.config.storage.summarizeSessions(auth.tenantId, {
      ...filters,
      ...(scopedOperatorId !== undefined ? { operatorId: scopedOperatorId } : {}),
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(timeZone !== undefined ? { timeZone } : {}),
    });
    return c.json(success({ report }));
  });
}
