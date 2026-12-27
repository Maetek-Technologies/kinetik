import type { CheckoutSession, CheckoutWorkflow, KinetikStreamEvent } from '@maetek/kinetik-core';
import { isPlainRecord } from '../util';

export function getAssignedOperatorId(session: CheckoutSession): string | undefined {
  if (session.operatorId) {
    return session.operatorId;
  }
  return typeof session.context.operatorId === 'string' && session.context.operatorId.length > 0
    ? session.context.operatorId
    : undefined;
}

export function isStaleOperatorTelemetryEvent(
  event: KinetikStreamEvent,
  session: CheckoutSession,
  allowUnassignedOperator = false,
): boolean {
  if (event.type !== 'session.telemetry' || event.data.actorRole !== 'operator') {
    return false;
  }
  const actorId = event.data.actorId;
  const currentOperatorId = getAssignedOperatorId(session);
  if (typeof actorId !== 'string' || actorId.length === 0) {
    return true;
  }
  if (allowUnassignedOperator) {
    return currentOperatorId !== undefined && actorId !== currentOperatorId;
  }
  return !currentOperatorId || actorId !== currentOperatorId;
}

export function isStateClaimableByOperator(
  workflow: CheckoutWorkflow | null,
  stateId: string,
): boolean {
  if (!workflow) {
    return false;
  }
  const node = workflow.states[stateId];
  if (!node || node.terminal) {
    return false;
  }
  return node.transitions.some((transition) => {
    if (!transition.allowedActors.includes('operator')) {
      return false;
    }
    if (transition.effects?.some((effect) => effect.type === 'ASSIGN_OPERATOR')) {
      return true;
    }
    const targetNode = workflow.states[transition.target];
    return Boolean(targetNode?.onEnterEffects?.some((effect) => effect.type === 'ASSIGN_OPERATOR'));
  });
}

export function hasExecutedAssignOperator(data: Record<string, unknown>): boolean {
  if (!Array.isArray(data.effectsExecuted)) {
    return false;
  }
  return data.effectsExecuted.some(
    (entry) =>
      isPlainRecord(entry) && entry.type === 'ASSIGN_OPERATOR' && entry.status === 'executed',
  );
}

export function getPreviousOperatorId(data: Record<string, unknown>): string | undefined {
  if (!Array.isArray(data.effectsExecuted)) {
    return undefined;
  }
  const firstOperatorEffect = data.effectsExecuted.find(
    (entry) =>
      isPlainRecord(entry) &&
      (entry.type === 'ASSIGN_OPERATOR' || entry.type === 'UNASSIGN_OPERATOR') &&
      entry.status === 'executed',
  );
  if (!isPlainRecord(firstOperatorEffect) || !isPlainRecord(firstOperatorEffect.details)) {
    return undefined;
  }
  const previous = firstOperatorEffect.details.previousOperatorId;
  return typeof previous === 'string' && previous.length > 0 ? previous : undefined;
}
