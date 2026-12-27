import {
  type CheckoutSession,
  type PendingTransition,
  RESERVED_CONTEXT_KEYS,
} from '@maetek/kinetik-core';

export const RESERVED_CONTEXT_KEY_SET: ReadonlySet<string> = new Set(RESERVED_CONTEXT_KEYS);

/** The session fields a transition changes. */
export function toOutcome(session: CheckoutSession): PendingTransition['outcome'] {
  const {
    currentState,
    status,
    operatorId,
    stateEnteredAt,
    stateTimeoutAt,
    latestTelemetry,
    context,
    history,
    processedIdempotencyKeys,
    updatedAt,
  } = session;
  return {
    currentState,
    status,
    ...(operatorId !== undefined ? { operatorId } : {}),
    ...(stateEnteredAt !== undefined ? { stateEnteredAt } : {}),
    ...(stateTimeoutAt !== undefined ? { stateTimeoutAt } : {}),
    ...(latestTelemetry !== undefined ? { latestTelemetry } : {}),
    context,
    history,
    processedIdempotencyKeys,
    updatedAt,
  };
}
