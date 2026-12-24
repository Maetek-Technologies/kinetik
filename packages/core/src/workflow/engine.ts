import { KinetikValidationError, KinetikWorkflowError, type WorkflowErrorCode } from '../errors';
import { evaluateConditionGroup } from '../pricing/engine';
import { validateAgainstJsonSchema } from '../primitives/json-schema';
import {
  type CheckoutSession,
  type CheckoutWorkflow,
  CheckoutWorkflowSchema,
  type TransitionHistoryEntry,
  type WorkflowActor,
  type WorkflowEffect,
  type WorkflowTransition,
  findReservedContextKeys,
} from './schema';

export interface CreateCheckoutSessionParams {
  id: string;
  productId: string;
  quoteId?: string;
  customerId?: string;
  initialContext?: Record<string, unknown>;
  timestamp: string;
}

export interface CreateCheckoutSessionResult {
  session: CheckoutSession;
  effectsToExecute: WorkflowEffect[];
}

export interface TransitionRequest {
  event: string;
  actor: WorkflowActor;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
  timestamp: string;
}

export interface TransitionResult {
  session: CheckoutSession;
  transition: WorkflowTransition;
  effectsToExecute: WorkflowEffect[];
  replayed: boolean;
}

export type CanTransitionResult =
  | { allowed: true; transition: WorkflowTransition }
  | { allowed: false; code: WorkflowErrorCode; reason: string };

function formatWorkflowValidationError(
  issues: { path: (string | number | symbol)[]; message: string; code: string }[],
): KinetikValidationError {
  return new KinetikValidationError(
    'Invalid checkout workflow definition',
    issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
      code: issue.code,
    })),
  );
}

export function safeValidateWorkflow(
  input: unknown,
): { success: true; data: CheckoutWorkflow } | { success: false; error: KinetikValidationError } {
  const parsed = CheckoutWorkflowSchema.safeParse(input);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }
  return {
    success: false,
    error: formatWorkflowValidationError(parsed.error.issues),
  };
}

export function validateWorkflow(input: unknown): CheckoutWorkflow {
  const result = safeValidateWorkflow(input);
  if (!result.success) {
    throw result.error;
  }
  return result.data;
}

export function createCheckoutSession(
  workflowInput: CheckoutWorkflow,
  params: CreateCheckoutSessionParams,
): CreateCheckoutSessionResult {
  const workflow = validateWorkflow(workflowInput);
  const initialNode = workflow.states[workflow.initialState];
  if (!initialNode) {
    throw new KinetikWorkflowError(
      'INVALID_WORKFLOW',
      `Initial state "${workflow.initialState}" not found in workflow "${workflow.id}"`,
      { fromState: workflow.initialState },
    );
  }

  const effectsToExecute: WorkflowEffect[] = initialNode.onEnterEffects
    ? [...initialNode.onEnterEffects]
    : [];

  const session: CheckoutSession = {
    id: params.id,
    tenantId: workflow.tenantId,
    workflowId: workflow.id,
    workflowVersion: workflow.version,
    productId: params.productId,
    quoteId: params.quoteId,
    customerId: params.customerId,
    currentState: workflow.initialState,
    status: initialNode.terminal ? 'completed' : 'active',
    context: params.initialContext ? { ...params.initialContext } : {},
    history: [],
    processedIdempotencyKeys: [],
    createdAt: params.timestamp,
    updatedAt: params.timestamp,
  };

  return { session, effectsToExecute };
}

function buildGuardContext(
  session: CheckoutSession,
  actor: WorkflowActor,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return {
    session: {
      id: session.id,
      currentState: session.currentState,
      status: session.status,
      productId: session.productId,
      quoteId: session.quoteId,
    },
    context: session.context,
    payload,
    actor,
  };
}

export function canTransition(
  workflow: CheckoutWorkflow,
  session: CheckoutSession,
  request: Pick<TransitionRequest, 'event' | 'actor' | 'payload'>,
): CanTransitionResult {
  const currentNode = workflow.states[session.currentState];
  if (!currentNode) {
    return {
      allowed: false,
      code: 'INVALID_WORKFLOW',
      reason: `Current session state "${session.currentState}" does not exist in workflow "${workflow.id}"`,
    };
  }

  if (currentNode.terminal || session.status === 'completed') {
    return {
      allowed: false,
      code: 'TRANSITION_FROM_TERMINAL_STATE',
      reason: `Cannot dispatch event "${request.event}" from terminal state "${session.currentState}"`,
    };
  }

  const matchingTransitions = currentNode.transitions.filter((t) => t.event === request.event);
  if (matchingTransitions.length === 0) {
    return {
      allowed: false,
      code: 'ILLEGAL_TRANSITION',
      reason: `Event "${request.event}" is not allowed from state "${session.currentState}"`,
    };
  }

  const payload = request.payload ?? {};
  const reservedKeys = findReservedContextKeys(payload);
  if (reservedKeys.length > 0) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION_PAYLOAD',
      reason: `Payload for event "${request.event}" contains server-managed fields: ${reservedKeys.join(', ')}`,
    };
  }
  const guardContext = buildGuardContext(session, request.actor, payload);

  let firstFailure: { code: WorkflowErrorCode; reason: string } | null = null;

  for (const candidate of matchingTransitions) {
    if (!candidate.allowedActors.includes(request.actor.role)) {
      if (!firstFailure) {
        firstFailure = {
          code: 'UNAUTHORIZED_ACTOR',
          reason: `Actor role "${request.actor.role}" is not permitted to trigger "${request.event}" from "${session.currentState}" (allowed: ${candidate.allowedActors.join(', ')})`,
        };
      }
      continue;
    }

    if (candidate.payloadSchema) {
      const validation = validateAgainstJsonSchema(candidate.payloadSchema, payload);
      if (!validation.valid) {
        if (!firstFailure) {
          const summary = validation.errors
            .map((e) => `${e.path || 'payload'}: ${e.message}`)
            .join('; ');
          firstFailure = {
            code: 'INVALID_TRANSITION_PAYLOAD',
            reason: `Invalid payload for event "${request.event}": ${summary}`,
          };
        }
        continue;
      }
    }

    if (candidate.guard) {
      const guardResult = evaluateConditionGroup(candidate.guard, guardContext);
      if (!guardResult.matched) {
        if (!firstFailure) {
          firstFailure = {
            code: 'GUARD_FAILED',
            reason: `Guard condition failed for event "${request.event}" from state "${session.currentState}"`,
          };
        }
        continue;
      }
    }

    return { allowed: true, transition: candidate };
  }

  return {
    allowed: false,
    code: firstFailure?.code ?? 'ILLEGAL_TRANSITION',
    reason:
      firstFailure?.reason ??
      `No transition matched event "${request.event}" from state "${session.currentState}"`,
  };
}

export function getAvailableTransitions(
  workflow: CheckoutWorkflow,
  session: CheckoutSession,
  actor: WorkflowActor,
  payload?: Record<string, unknown>,
): WorkflowTransition[] {
  const currentNode = workflow.states[session.currentState];
  if (!currentNode || currentNode.terminal || session.status === 'completed') {
    return [];
  }

  const guardContext = buildGuardContext(session, actor, payload ?? {});

  return currentNode.transitions.filter((transition) => {
    if (!transition.allowedActors.includes(actor.role)) {
      return false;
    }
    if (transition.payloadSchema && payload !== undefined) {
      const validPayload = validateAgainstJsonSchema(transition.payloadSchema, payload);
      if (!validPayload.valid) {
        return false;
      }
    }
    if (transition.guard) {
      return evaluateConditionGroup(transition.guard, guardContext).matched;
    }
    return true;
  });
}

export function transitionSession(
  workflow: CheckoutWorkflow,
  session: CheckoutSession,
  request: TransitionRequest,
): TransitionResult {
  // Idempotent replay: if this key was already processed, return the current session without re-emitting effects.
  if (request.idempotencyKey && session.processedIdempotencyKeys.includes(request.idempotencyKey)) {
    const previousEntry = session.history.find(
      (entry) => entry.idempotencyKey === request.idempotencyKey,
    );
    const prevNode = previousEntry ? workflow.states[previousEntry.fromState] : undefined;
    const matchedTransition = prevNode?.transitions.find(
      (t) => t.event === previousEntry?.event && t.target === previousEntry.toState,
    );

    if (matchedTransition) {
      return {
        session,
        transition: matchedTransition,
        effectsToExecute: [],
        replayed: true,
      };
    }

    const fallbackNode = workflow.states[session.currentState];
    const fallbackTransition = fallbackNode?.transitions[0] ?? {
      event: previousEntry?.event ?? request.event,
      target: session.currentState,
      allowedActors: [request.actor.role],
    };

    return {
      session,
      transition: fallbackTransition,
      effectsToExecute: [],
      replayed: true,
    };
  }

  const check = canTransition(workflow, session, request);
  if (!check.allowed) {
    throw new KinetikWorkflowError(check.code, check.reason, {
      fromState: session.currentState,
      event: request.event,
      actorRole: request.actor.role,
    });
  }

  const { transition } = check;
  const fromNode = workflow.states[session.currentState];
  const targetNode = workflow.states[transition.target];

  if (!fromNode || !targetNode) {
    throw new KinetikWorkflowError(
      'INVALID_WORKFLOW',
      `Transition target "${transition.target}" does not exist in workflow "${workflow.id}"`,
      { fromState: session.currentState, event: request.event, actorRole: request.actor.role },
    );
  }

  const effectsToExecute: WorkflowEffect[] = [
    ...(fromNode.onExitEffects ?? []),
    ...(transition.effects ?? []),
    ...(targetNode.onEnterEffects ?? []),
  ];

  const payload = request.payload ?? {};
  const nextContext: Record<string, unknown> = {
    ...session.context,
    ...payload,
  };

  const historyEntry: TransitionHistoryEntry = {
    event: request.event,
    fromState: session.currentState,
    toState: transition.target,
    actor: request.actor,
    timestamp: request.timestamp,
    idempotencyKey: request.idempotencyKey,
    payload: Object.keys(payload).length > 0 ? payload : undefined,
    effectsEmitted: effectsToExecute,
  };

  const nextIdempotencyKeys = request.idempotencyKey
    ? [...session.processedIdempotencyKeys, request.idempotencyKey]
    : [...session.processedIdempotencyKeys];

  const nextSession: CheckoutSession = {
    ...session,
    currentState: transition.target,
    status: targetNode.terminal ? 'completed' : 'active',
    context: nextContext,
    history: [...session.history, historyEntry],
    processedIdempotencyKeys: nextIdempotencyKeys,
    updatedAt: request.timestamp,
  };

  return {
    session: nextSession,
    transition,
    effectsToExecute,
    replayed: false,
  };
}

export const WorkflowEngine = {
  validateWorkflow,
  safeValidateWorkflow,
  createSession: createCheckoutSession,
  canTransition,
  getAvailableTransitions,
  transition: transitionSession,
} as const;
