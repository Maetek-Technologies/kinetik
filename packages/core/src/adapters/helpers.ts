import type { SessionTelemetrySnapshot } from '../workflow/schema';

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
