import type { CheckoutSession, SessionTelemetrySnapshot } from '../workflow/schema';

/**
 * Picks the newer of two telemetry snapshots by parsed timestamp.
 * Equal timestamps favor `isolated` (the newer write); a finite timestamp
 * always beats an unparseable one.
 */
export function mergeLatestTelemetry(
  legacy: SessionTelemetrySnapshot | undefined,
  isolated: SessionTelemetrySnapshot | null | undefined,
): SessionTelemetrySnapshot | undefined {
  if (!isolated) {
    return legacy;
  }
  if (!legacy) {
    return isolated;
  }
  const legacyMs = Date.parse(legacy.timestamp);
  const isolatedMs = Date.parse(isolated.timestamp);
  if (Number.isFinite(legacyMs) && Number.isFinite(isolatedMs)) {
    return legacyMs > isolatedMs ? legacy : isolated;
  }
  if (Number.isFinite(legacyMs) && !Number.isFinite(isolatedMs)) {
    return legacy;
  }
  return isolated;
}

export interface SanitizeSessionTelemetryOptions {
  /**
   * When `true`, preserves operator-authored telemetry on unassigned sessions while still
   * stripping telemetry whose `actorId` differs from a currently assigned operator.
   * Defaults to `false` (strictly requires an assigned matching operator).
   */
  allowUnassignedOperator?: boolean;
}

/**
 * Strips operator-authored `latestTelemetry` when the session is unassigned (unless
 * `allowUnassignedOperator` is `true`) or assigned to a different operator. Non-operator
 * telemetry (e.g. `admin` or `system`) is preserved.
 */
export function sanitizeSessionTelemetry(
  session: CheckoutSession,
  options?: SanitizeSessionTelemetryOptions,
): CheckoutSession {
  const telemetry = session.latestTelemetry;
  if (!telemetry || telemetry.data?.actorRole !== 'operator') {
    return session;
  }
  const currentOperatorId =
    session.operatorId ??
    (typeof session.context.operatorId === 'string' && session.context.operatorId.length > 0
      ? session.context.operatorId
      : undefined);
  const allowUnassignedOperator = options?.allowUnassignedOperator ?? false;
  if (allowUnassignedOperator) {
    if (currentOperatorId !== undefined && telemetry.data.actorId !== currentOperatorId) {
      const { latestTelemetry: _ignored, ...rest } = session;
      return rest;
    }
    return session;
  }
  if (!currentOperatorId || telemetry.data.actorId !== currentOperatorId) {
    const { latestTelemetry: _ignored, ...rest } = session;
    return rest;
  }
  return session;
}

/**
 * Checks whether `value` is a valid IANA time zone identifier accepted by `Intl.DateTimeFormat`.
 * Performs zero IO and never reads the current clock.
 */
export function isValidTimeZone(value: string): boolean {
  if (value.length === 0 || value.length > 100 || !/^[A-Za-z]/.test(value)) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
  }
  if (/\s/.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch (err) {
    if (err instanceof RangeError) {
      return false;
    }
    throw err;
  }
}
