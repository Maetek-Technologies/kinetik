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

/**
 * Strips operator-authored `latestTelemetry` when the session is unassigned or assigned to a
 * different operator. Non-operator telemetry (e.g. `admin` or `system`) is preserved.
 */
export function sanitizeSessionTelemetry(session: CheckoutSession): CheckoutSession {
  const telemetry = session.latestTelemetry;
  if (!telemetry || telemetry.data?.actorRole !== 'operator') {
    return session;
  }
  const currentOperatorId =
    session.operatorId ??
    (typeof session.context.operatorId === 'string' && session.context.operatorId.length > 0
      ? session.context.operatorId
      : undefined);
  if (!currentOperatorId || telemetry.data.actorId !== currentOperatorId) {
    const { latestTelemetry: _ignored, ...rest } = session;
    return rest;
  }
  return session;
}
