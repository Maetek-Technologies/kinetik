import { type CheckoutSession, sanitizeSessionTelemetry } from '@maetek/kinetik-core';
import { isPlainRecord } from '../util';
import { withoutPending } from './transition-runner';

export function stripClientSecret(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripClientSecret(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'clientSecret') {
      continue;
    }
    sanitized[key] = stripClientSecret(entry);
  }
  return sanitized;
}

export function toCompactSessionSummary(
  rawSession: CheckoutSession,
  allowUnassignedOperator = false,
): Record<string, unknown> {
  const session = sanitizeSessionTelemetry(withoutPending(rawSession), {
    allowUnassignedOperator,
  });
  const compactContext = stripClientSecret(session.context) as Record<string, unknown>;
  if (isPlainRecord(compactContext.finalQuote)) {
    const { trace: _trace, ...compactFinalQuote } = compactContext.finalQuote;
    compactContext.finalQuote = compactFinalQuote;
  }
  return {
    id: session.id,
    tenantId: session.tenantId,
    workflowId: session.workflowId,
    workflowVersion: session.workflowVersion,
    productId: session.productId,
    ...(session.quoteId !== undefined ? { quoteId: session.quoteId } : {}),
    ...(session.quoteSummary !== undefined
      ? { quoteSummary: stripClientSecret(session.quoteSummary) }
      : {}),
    ...(session.customerId !== undefined ? { customerId: session.customerId } : {}),
    ...(session.operatorId !== undefined ? { operatorId: session.operatorId } : {}),
    ...(session.revision !== undefined ? { revision: session.revision } : {}),
    currentState: session.currentState,
    status: session.status,
    ...(session.stateEnteredAt !== undefined ? { stateEnteredAt: session.stateEnteredAt } : {}),
    ...(session.stateTimeoutAt !== undefined ? { stateTimeoutAt: session.stateTimeoutAt } : {}),
    ...(session.latestTelemetry !== undefined
      ? { latestTelemetry: stripClientSecret(session.latestTelemetry) }
      : {}),
    context: compactContext,
    historyCount: session.history.length,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}
