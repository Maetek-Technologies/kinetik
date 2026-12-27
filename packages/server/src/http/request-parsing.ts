import {
  ClientTimestampSchema,
  FORBIDDEN_SESSION_METADATA_KEYS,
  type ListSessionsOptions,
  MAX_SESSION_METADATA_FILTER_ENTRIES,
  type PaymentIntentStatus,
  type SaveDefinitionOptions,
  type SessionMetadataValue,
  SessionMetadataValueSchema,
  SessionPaymentStatusSchema,
  type SessionSortBy,
  type SessionSummaryGroupBy,
  type ValidationIssue,
  isValidSessionMetadataKey,
  isValidTimeZone,
} from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import type { ApiSuccessEnvelope } from '../types';
import { isPlainRecord } from '../util';
import type { AppContext } from './app-types';

export function parseOptionalClientTimestamp(
  raw: unknown,
  nowIso: string,
  maxFutureSkewSeconds: number,
  policy: 'flag' | 'reject',
): { clientTimestamp?: string; clientTimestampSkewed?: boolean } {
  if (raw === undefined) {
    return {};
  }
  const parsed = ClientTimestampSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'clientTimestamp must be a valid ISO-8601 date-time string with timezone offset',
      {
        issues: parsed.error.issues.map((issue) => ({
          path: 'clientTimestamp',
          message: issue.message,
          code: issue.code,
        })),
      },
    );
  }
  const clientMs = Date.parse(parsed.data);
  const nowMs = Date.parse(nowIso);
  if (
    Number.isFinite(clientMs) &&
    Number.isFinite(nowMs) &&
    clientMs - nowMs > maxFutureSkewSeconds * 1000
  ) {
    if (policy === 'reject') {
      const message = `clientTimestamp exceeds maximum allowed future skew of ${maxFutureSkewSeconds} seconds`;
      throw new HttpError(400, 'VALIDATION_ERROR', message, {
        issues: [
          {
            path: 'clientTimestamp',
            message,
            code: 'custom',
          },
        ],
      });
    }
    return { clientTimestamp: parsed.data, clientTimestampSkewed: true };
  }
  return { clientTimestamp: parsed.data };
}

function parseOptionalIsoQueryBound(name: string, raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = ClientTimestampSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `Query parameter "${name}" must be a valid ISO-8601 date-time string with timezone offset`,
      {
        issues: parsed.error.issues.map((issue) => ({
          path: name,
          message: issue.message,
          code: issue.code,
        })),
      },
    );
  }
  return parsed.data;
}

export function parseSessionFilterQuery(
  c: AppContext,
): Omit<ListSessionsOptions, 'limit' | 'cursor' | 'dueTimeoutBefore'> {
  const state = c.req.query('state')?.trim() || undefined;
  const rawStates = (c.req.queries('states') ?? [])
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const states = rawStates.length > 0 ? Array.from(new Set(rawStates)) : undefined;

  const statusRaw = c.req.query('status')?.trim() || undefined;
  if (statusRaw !== undefined && statusRaw !== 'active' && statusRaw !== 'completed') {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      'Query parameter "status" must be "active" or "completed"',
    );
  }

  const paymentStatusRaw = c.req.query('paymentStatus')?.trim() || undefined;
  let paymentStatus: PaymentIntentStatus | undefined;
  if (paymentStatusRaw !== undefined) {
    const parsedPayment = SessionPaymentStatusSchema.safeParse(paymentStatusRaw);
    if (!parsedPayment.success) {
      throw new HttpError(
        400,
        'INVALID_QUERY',
        `Query parameter "paymentStatus" is invalid: "${paymentStatusRaw}"`,
      );
    }
    paymentStatus = parsedPayment.data;
  }

  const hasPendingRaw = c.req.query('hasPendingTransition')?.trim() || undefined;
  let hasPendingTransition: boolean | undefined;
  if (hasPendingRaw === 'true') {
    hasPendingTransition = true;
  } else if (hasPendingRaw === 'false') {
    hasPendingTransition = false;
  } else if (hasPendingRaw !== undefined) {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      'Query parameter "hasPendingTransition" must be "true" or "false"',
    );
  }

  const sortByRaw = c.req.query('sortBy')?.trim() || undefined;
  if (sortByRaw !== undefined && sortByRaw !== 'updatedAt' && sortByRaw !== 'createdAt') {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      'Query parameter "sortBy" must be "updatedAt" or "createdAt"',
    );
  }
  const sortBy: SessionSortBy | undefined = sortByRaw;

  const createdAfter = parseOptionalIsoQueryBound('createdAfter', c.req.query('createdAfter'));
  const createdBefore = parseOptionalIsoQueryBound('createdBefore', c.req.query('createdBefore'));
  const updatedAfter = parseOptionalIsoQueryBound('updatedAfter', c.req.query('updatedAfter'));
  const updatedBefore = parseOptionalIsoQueryBound('updatedBefore', c.req.query('updatedBefore'));

  const customerId = c.req.query('customerId')?.trim() || undefined;
  const operatorId = c.req.query('operatorId')?.trim() || undefined;
  const productId = c.req.query('productId')?.trim() || undefined;

  const metadata: Record<string, string> = {};
  const excludeMetadata: Record<string, string> = {};
  let metadataFilterCount = 0;
  const searchParams = new URL(c.req.url).searchParams;
  searchParams.forEach((paramValue, paramName) => {
    let target: Record<string, string>;
    let key: string;
    if (paramName.startsWith('metadata.')) {
      target = metadata;
      key = paramName.slice('metadata.'.length);
    } else if (paramName.startsWith('excludeMetadata.')) {
      target = excludeMetadata;
      key = paramName.slice('excludeMetadata.'.length);
    } else {
      return;
    }
    if (!isValidSessionMetadataKey(key)) {
      throw new HttpError(400, 'INVALID_QUERY', `Invalid metadata filter key "${key}"`);
    }
    if (!Object.hasOwn(target, key)) {
      metadataFilterCount += 1;
      if (metadataFilterCount > MAX_SESSION_METADATA_FILTER_ENTRIES) {
        throw new HttpError(
          400,
          'INVALID_QUERY',
          `At most ${MAX_SESSION_METADATA_FILTER_ENTRIES} metadata filter entries are allowed`,
        );
      }
    }
    target[key] = paramValue;
  });

  return {
    ...(state !== undefined ? { state } : {}),
    ...(states !== undefined ? { states } : {}),
    ...(statusRaw !== undefined ? { status: statusRaw } : {}),
    ...(customerId !== undefined ? { customerId } : {}),
    ...(operatorId !== undefined ? { operatorId } : {}),
    ...(productId !== undefined ? { productId } : {}),
    ...(hasPendingTransition !== undefined ? { hasPendingTransition } : {}),
    ...(paymentStatus !== undefined ? { paymentStatus } : {}),
    ...(createdAfter !== undefined ? { createdAfter } : {}),
    ...(createdBefore !== undefined ? { createdBefore } : {}),
    ...(updatedAfter !== undefined ? { updatedAfter } : {}),
    ...(updatedBefore !== undefined ? { updatedBefore } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(Object.keys(excludeMetadata).length > 0 ? { excludeMetadata } : {}),
    ...(sortBy !== undefined ? { sortBy } : {}),
  };
}

const VALID_SESSION_REPORT_GROUP_BY: ReadonlySet<SessionSummaryGroupBy> = new Set([
  'operatorId',
  'productId',
  'status',
  'state',
  'day',
]);

export function parseSessionReportGroupBy(c: AppContext): SessionSummaryGroupBy | undefined {
  const groupByRaw = c.req.query('groupBy')?.trim() || undefined;
  if (
    groupByRaw !== undefined &&
    !VALID_SESSION_REPORT_GROUP_BY.has(groupByRaw as SessionSummaryGroupBy)
  ) {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      'Query parameter "groupBy" must be "operatorId", "productId", "status", "state", or "day"',
    );
  }
  return groupByRaw as SessionSummaryGroupBy | undefined;
}

export function parseSessionReportTimeZone(c: AppContext): string | undefined {
  const timeZoneRaw = c.req.query('timeZone')?.trim() || undefined;
  if (timeZoneRaw !== undefined && !isValidTimeZone(timeZoneRaw)) {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      `Query parameter "timeZone" must be a valid IANA time zone (got "${timeZoneRaw}")`,
    );
  }
  return timeZoneRaw;
}

export function parseSessionMetadataPatch(body: Record<string, unknown>): {
  mode: 'merge' | 'replace';
  entries: Array<[string, SessionMetadataValue | null]>;
} {
  const rawMode = body.mode === undefined ? 'merge' : body.mode;
  if (rawMode !== 'merge' && rawMode !== 'replace') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'mode must be "merge" or "replace"', {
      issues: [
        {
          path: 'mode',
          message: 'mode must be "merge" or "replace"',
          code: 'custom',
        },
      ],
    });
  }

  const rawMetadata = body.metadata;
  const isPlainObj =
    typeof rawMetadata === 'object' &&
    rawMetadata !== null &&
    !Array.isArray(rawMetadata) &&
    (Object.getPrototypeOf(rawMetadata) === Object.prototype ||
      Object.getPrototypeOf(rawMetadata) === null);
  if (!isPlainObj) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid session metadata', {
      issues: [
        {
          path: 'metadata',
          message: 'metadata must be a plain object',
          code: 'custom',
        },
      ],
    });
  }

  const record = rawMetadata as Record<string, unknown>;
  const issues: ValidationIssue[] = [];
  const entries: Array<[string, SessionMetadataValue | null]> = [];

  for (const key of Object.keys(record)) {
    if (!isValidSessionMetadataKey(key)) {
      issues.push({
        path: `metadata.${key}`,
        message: FORBIDDEN_SESSION_METADATA_KEYS.has(key)
          ? `Metadata key "${key}" is forbidden`
          : `Metadata key "${key}" is invalid`,
        code: 'custom',
      });
    }
    const value = record[key];
    if (value === null) {
      if (rawMode === 'replace') {
        issues.push({
          path: `metadata.${key}`,
          message: 'null values are not allowed when mode is "replace"',
          code: 'custom',
        });
      } else {
        entries.push([key, null]);
      }
      continue;
    }
    const parsedVal = SessionMetadataValueSchema.safeParse(value);
    if (!parsedVal.success) {
      for (const issue of parsedVal.error.issues) {
        issues.push({
          path:
            issue.path.length > 0
              ? `metadata.${key}.${issue.path.map(String).join('.')}`
              : `metadata.${key}`,
          message: issue.message,
          code: issue.code,
        });
      }
      continue;
    }
    entries.push([key, parsedVal.data]);
  }

  if (issues.length > 0) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid session metadata', { issues });
  }

  return { mode: rawMode, entries };
}

export async function readJsonBody(c: AppContext): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  if (!isPlainRecord(body)) {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
  }
  return body;
}

export async function readOptionalJsonBody(c: AppContext): Promise<Record<string, unknown>> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  if (!isPlainRecord(parsed)) {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
  }
  return parsed;
}

export function success<T>(data: T): ApiSuccessEnvelope<T> {
  return { ok: true, data };
}

function parseIfMatchHeader(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const match = /^(?:W\/)?"(\d+)"$|^(\d+)$/.exec(trimmed);
  const digits = match?.[1] ?? match?.[2];
  if (digits === undefined) {
    throw new HttpError(
      400,
      'INVALID_HEADER',
      'If-Match header must be an integer version ETag such as "3", W/"3", or 3',
    );
  }
  const parsed = Number(digits);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new HttpError(
      400,
      'INVALID_HEADER',
      'If-Match header must be a non-negative integer version',
    );
  }
  return parsed;
}

function parseExpectedVersionValue(rawExpectedVersion: unknown): number | null | undefined {
  if (rawExpectedVersion === undefined) {
    return undefined;
  }
  if (rawExpectedVersion === null) {
    return null;
  }
  if (
    typeof rawExpectedVersion === 'number' &&
    Number.isSafeInteger(rawExpectedVersion) &&
    rawExpectedVersion >= 0
  ) {
    return rawExpectedVersion;
  }
  throw new HttpError(
    400,
    'VALIDATION_ERROR',
    'expectedVersion must be null or a non-negative integer',
  );
}

function parseAllowAutoIncrementValue(rawAllowAutoIncrement: unknown): boolean | undefined {
  if (rawAllowAutoIncrement === undefined) {
    return undefined;
  }
  if (typeof rawAllowAutoIncrement !== 'boolean') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'allowAutoIncrement must be a boolean');
  }
  return rawAllowAutoIncrement;
}

export function parseSaveDefinitionRequest(
  rawIfMatch: string | undefined,
  body: Record<string, unknown>,
): { definitionBody: Record<string, unknown>; options?: SaveDefinitionOptions } {
  const headerExpectedVersion = parseIfMatchHeader(rawIfMatch);
  const {
    expectedVersion: rawExpectedVersion,
    allowAutoIncrement: rawAllowAutoIncrement,
    createdAt: _clientCreatedAt,
    createdBy: _clientCreatedBy,
    updatedAt: _clientUpdatedAt,
    updatedBy: _clientUpdatedBy,
    ...rest
  } = body;

  const bodyExpectedVersion = parseExpectedVersionValue(rawExpectedVersion);

  if (headerExpectedVersion !== undefined && bodyExpectedVersion !== undefined) {
    const normalizedBody = bodyExpectedVersion === null ? 0 : bodyExpectedVersion;
    if (headerExpectedVersion !== normalizedBody) {
      throw new HttpError(
        400,
        'CONFLICTING_VERSION_EXPECTATION',
        'If-Match header and body.expectedVersion disagree',
        { details: { ifMatch: headerExpectedVersion, expectedVersion: bodyExpectedVersion } },
      );
    }
  }

  const allowAutoIncrement = parseAllowAutoIncrementValue(rawAllowAutoIncrement);

  const expectedVersion =
    bodyExpectedVersion !== undefined ? bodyExpectedVersion : headerExpectedVersion;
  const options: SaveDefinitionOptions | undefined =
    expectedVersion !== undefined || allowAutoIncrement !== undefined
      ? {
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          ...(allowAutoIncrement !== undefined ? { allowAutoIncrement } : {}),
        }
      : undefined;

  return { definitionBody: rest, options };
}

export function parseDefinitionOptionsObject(
  rawOptions: unknown,
  fieldPath: string,
): SaveDefinitionOptions | undefined {
  if (rawOptions === undefined) {
    return undefined;
  }
  if (!isPlainRecord(rawOptions)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${fieldPath} must be a JSON object`);
  }
  const expectedVersion = parseExpectedVersionValue(rawOptions.expectedVersion);
  const allowAutoIncrement = parseAllowAutoIncrementValue(rawOptions.allowAutoIncrement);
  if (expectedVersion === undefined && allowAutoIncrement === undefined) {
    return undefined;
  }
  return {
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    ...(allowAutoIncrement !== undefined ? { allowAutoIncrement } : {}),
  };
}

export function stripClientAuditMetadata(body: Record<string, unknown>): Record<string, unknown> {
  const {
    createdAt: _clientCreatedAt,
    createdBy: _clientCreatedBy,
    updatedAt: _clientUpdatedAt,
    updatedBy: _clientUpdatedBy,
    ...rest
  } = body;
  return rest;
}

export function parsePositiveVersionParam(raw: string): number {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new HttpError(400, 'INVALID_VERSION', 'Version must be a positive integer');
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new HttpError(400, 'INVALID_VERSION', 'Version must be a positive integer');
  }
  return parsed;
}

export const MAX_STOCK = 2_147_483_647;

export function requireStockInteger(
  body: Record<string, unknown>,
  field: string,
  min: number,
): number {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_STOCK) {
    throw new HttpError(
      422,
      'VALIDATION_ERROR',
      `"${field}" must be an integer from ${min} to ${MAX_STOCK}`,
    );
  }
  return value;
}

export function requireSameRequest(storedHash: string | undefined, requestHash: string): void {
  if (storedHash !== undefined && storedHash !== requestHash) {
    throw new HttpError(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
}

export function parseEventTypesQuery(raw: string | undefined): Set<string> | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  const values = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return values.length > 0 ? new Set(values) : null;
}
