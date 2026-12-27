import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikWorkflowError,
  type PendingTransition,
  type WorkflowActor,
  type WorkflowActorRole,
  canTransition,
  canonicalJson,
  getAvailableTransitions,
  sanitizeSessionTelemetry,
  transitionSession,
} from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HttpError } from '../errors';
import { requireSameRequest, success } from '../http/request-parsing';
import type { ExecutedEffectRecord, KinetikAuthContext } from '../types';
import { assertRefundPayload } from './effect-executor';
import { hashRequest } from './request-hash';
import type { SessionAccess } from './session-access';
import type { SessionService } from './session-service';
import { isClaimTimeSessionConflict } from './transition-runner';
import { RESERVED_CONTEXT_KEY_SET, toOutcome } from './transition-support';
import type { WorkflowLookup } from './workflow-lookup';

/** How often a transition whose claim lost to a harmless write (a tag, a position) is re-claimed. */
const MAX_CLAIM_RETRIES = 2;

/**
 * A session without the fields that a tag or a position ping may change. Two reads with the same
 * fingerprint describe the same workflow, payment and assignment state.
 */
function transitionRelevantFingerprint(session: CheckoutSession): string {
  const {
    revision: _revision,
    updatedAt: _updatedAt,
    metadata: _metadata,
    latestTelemetry: _latestTelemetry,
    pendingTransition: _pendingTransition,
    ...rest
  } = session;
  return canonicalJson(rest);
}

export type TransitionDispatchDependencies = Pick<
  ServerBase,
  'config' | 'generateId' | 'now' | 'runner' | 'settings'
> & {
  access: Pick<SessionAccess, 'canAccessSession'>;
  sessions: Pick<SessionService, 'completeSessionCreation' | 'requireUnlocked'>;
  workflows: Pick<WorkflowLookup, 'loadSessionWorkflow'>;
};

/** Dispatches workflow events and resumes interrupted ones. Read `transition-runner.ts` first. */
export class TransitionDispatch {
  constructor(private readonly deps: TransitionDispatchDependencies) {}

  private async publishTransition(
    session: CheckoutSession,
    event: string | undefined,
    fromState: string,
    actor: WorkflowActor,
    effectsExecuted: ExecutedEffectRecord[],
    timestamp: string,
  ): Promise<void> {
    await this.deps.config.eventBus.publish({
      id: this.deps.generateId('evt'),
      type: 'session.transitioned',
      tenantId: session.tenantId,
      sessionId: session.id,
      timestamp,
      data: {
        event,
        fromState,
        toState: session.currentState,
        status: session.status,
        actor,
        effectsExecuted,
      },
    });
  }

  /** Continues an unfinished transition on behalf of the actor who started it. */
  async finishPending(
    session: CheckoutSession,
    pending: PendingTransition,
  ): Promise<CheckoutSession> {
    const { tenantId } = session;
    const { actor } = pending;
    this.deps.sessions.requireUnlocked(session);
    const workflow = await this.deps.workflows.loadSessionWorkflow(session);
    const result = await this.deps.runner.resume(tenantId, session, pending);

    if (pending.kind === 'create') {
      const idempotency =
        pending.idempotencyKey && pending.requestHash
          ? {
              key: pending.idempotencyKey,
              scope: `create_session:${actor.id}`,
              requestHash: pending.requestHash,
            }
          : undefined;
      await this.deps.sessions.completeSessionCreation(
        { tenantId, userId: actor.id, role: actor.role },
        result.session,
        workflow,
        result.effectsExecuted,
        idempotency,
      );
    } else {
      const timestamp = this.deps.now();
      await this.publishTransition(
        result.session,
        pending.event,
        session.currentState,
        actor,
        result.effectsExecuted,
        timestamp,
      );
      if (pending.idempotencyKey && pending.requestHash) {
        const prefix = `${actor.id}:`;
        const rawKey = pending.idempotencyKey.startsWith(prefix)
          ? pending.idempotencyKey.slice(prefix.length)
          : pending.idempotencyKey;
        const responseBody = success({
          session: result.session,
          fromState: session.currentState,
          toState: result.session.currentState,
          event: pending.event,
          currentStep: workflow.states[result.session.currentState]?.uiStepSchema ?? null,
          availableTransitions: getAvailableTransitions(
            workflow,
            result.session,
            actor,
            undefined,
            timestamp,
          ),
          effectsExecuted: result.effectsExecuted,
          replayed: false,
        });
        await this.deps.config.storage.saveIdempotencyRecord(tenantId, {
          key: rawKey,
          tenantId,
          scope: `session_event:${session.id}:${actor.id}`,
          requestHash: pending.requestHash,
          statusCode: 200,
          responseBody,
          createdAt: timestamp,
        });
      }
    }
    return result.session;
  }

  /** Continues an interrupted event transition when the caller retries the same event. */
  private async resumeEvent(
    auth: KinetikAuthContext & { role: WorkflowActorRole },
    workflow: CheckoutWorkflow,
    session: CheckoutSession,
    pending: PendingTransition,
    request: {
      event: string;
      payload: Record<string, unknown>;
      idempotencyKey?: string;
      requestHash: string;
    },
  ) {
    if (pending.kind !== 'event' || pending.event !== request.event) {
      throw new HttpError(
        409,
        'TRANSITION_PENDING',
        `Checkout session "${session.id}" has an unfinished "${pending.event ?? 'create'}" transition; retry it first`,
        { details: { event: pending.event } },
      );
    }
    if (request.idempotencyKey && request.idempotencyKey === pending.idempotencyKey) {
      requireSameRequest(pending.requestHash, request.requestHash);
    }

    // After an unknown outcome the original request must be repeated exactly, because the provider
    // may already have carried it out. After a certain failure the caller may correct the payload.
    const isDefinitive = pending.lastFailure === 'definitive';
    const payload = isDefinitive ? request.payload : pending.payload;
    const actor: WorkflowActor = isDefinitive
      ? { id: auth.userId, role: auth.role }
      : pending.actor;
    const check = canTransition(workflow, session, {
      event: request.event,
      actor: { id: auth.userId, role: auth.role },
      payload,
      timestamp: pending.startedAt,
    });
    if (!check.allowed) {
      throw new KinetikWorkflowError(check.code, check.reason, {
        fromState: session.currentState,
        event: request.event,
        actorRole: auth.role,
      });
    }
    if (check.transition.target !== pending.outcome.currentState) {
      throw new HttpError(
        409,
        'TRANSITION_PENDING',
        `The unfinished "${request.event}" transition leads to a different state than this request`,
        { details: { event: pending.event } },
      );
    }

    if (isDefinitive) {
      assertRefundPayload(
        pending.effects.slice(pending.nextEffectIndex),
        payload,
        actor,
        session.currentState,
      );
    }

    const keys = pending.outcome.processedIdempotencyKeys;
    const allowedPayloadKeys = check.transition.payloadSchema?.properties
      ? Object.keys(check.transition.payloadSchema.properties)
      : Object.keys(payload);
    const mergedPayload: Record<string, unknown> = {};
    if (isDefinitive) {
      for (const key of allowedPayloadKeys) {
        if (!RESERVED_CONTEXT_KEY_SET.has(key) && Object.hasOwn(payload, key)) {
          mergedPayload[key] = payload[key];
        }
      }
    }
    return this.deps.runner.resume(auth.tenantId, session, {
      ...pending,
      actor,
      payload,
      outcome: {
        ...pending.outcome,
        context: isDefinitive
          ? { ...pending.outcome.context, ...mergedPayload }
          : pending.outcome.context,
        processedIdempotencyKeys:
          request.idempotencyKey && !keys.includes(request.idempotencyKey)
            ? [...keys, request.idempotencyKey]
            : keys,
      },
    });
  }

  /**
   * After a transition lost its claim before anything was journaled or executed: returns the
   * stored session to claim again when the only difference is a tag (`metadata`) or a position
   * (`latestTelemetry`), which also move `revision` and `updatedAt`. Returns null when another
   * transition is pending or changed the session, or when the caller may no longer send the event;
   * the caller then reports the original conflict. The transition is evaluated again on the
   * returned session, so guards see the new tags.
   */
  private async rebaseAfterClaimConflict(
    auth: KinetikAuthContext,
    base: CheckoutSession,
    eventName: string,
    payload: Record<string, unknown>,
  ): Promise<CheckoutSession | null> {
    const latest = await this.deps.config.storage.getSessionById(auth.tenantId, base.id);
    if (
      !latest ||
      latest.pendingTransition ||
      transitionRelevantFingerprint(latest) !== transitionRelevantFingerprint(base)
    ) {
      return null;
    }
    if (
      !(await this.deps.access.canAccessSession(auth, latest, 'event', undefined, {
        event: eventName,
        payload,
      }))
    ) {
      return null;
    }
    return sanitizeSessionTelemetry(latest, {
      allowUnassignedOperator: this.deps.settings.allowUnassignedOperatorTelemetry,
    });
  }

  /** Shared CAS-safe event transition pipeline used by HTTP event dispatch and system timeouts. */
  async dispatchEventInternal(params: {
    auth: KinetikAuthContext & { role: WorkflowActorRole };
    session: CheckoutSession;
    workflow: CheckoutWorkflow;
    eventName: string;
    payload: Record<string, unknown>;
    clientTimestamp?: string;
    clientTimestampSkewed?: boolean;
    scopedEventKey?: string;
    requestHash: string;
  }): Promise<{
    session: CheckoutSession;
    fromState: string;
    effectsExecuted: ExecutedEffectRecord[];
    replayed: boolean;
    timestamp: string;
  }> {
    const {
      auth,
      workflow,
      eventName,
      payload,
      clientTimestamp,
      clientTimestampSkewed,
      scopedEventKey,
      requestHash,
    } = params;
    let session = params.session;
    const nowIso = this.deps.now();
    const actor: WorkflowActor = { id: auth.userId, role: auth.role };
    const fromState = session.currentState;

    this.deps.sessions.requireUnlocked(session);

    let finalSession: CheckoutSession;
    let effectsExecuted: ExecutedEffectRecord[] = [];
    let replayed = false;

    const waiting = session.pendingTransition;
    if (waiting?.awaitingPayment && waiting.kind === 'event') {
      const isRetry =
        waiting.event === eventName &&
        (await hashRequest('', waiting.payload)) === (await hashRequest('', payload));
      if (!isRetry) {
        // The caller changed direction (e.g. another card or timeout). Check that the new event is
        // valid before canceling the payment they were asked to authenticate.
        const redirected = transitionSession(workflow, session, {
          event: eventName,
          actor,
          payload,
          ...(clientTimestamp !== undefined ? { clientTimestamp } : {}),
          ...(clientTimestamp !== undefined && clientTimestampSkewed
            ? { clientTimestampSkewed: true }
            : {}),
          timestamp: nowIso,
        });
        assertRefundPayload(redirected.effectsToExecute, payload, actor, fromState);
        session = await this.deps.runner.abandon(
          auth.tenantId,
          session,
          waiting,
          waiting.awaitingPayment.paymentIntentId,
        );
      }
    }

    if (session.pendingTransition) {
      const result = await this.resumeEvent(auth, workflow, session, session.pendingTransition, {
        event: eventName,
        payload,
        idempotencyKey: scopedEventKey,
        requestHash,
      });
      finalSession = result.session;
      effectsExecuted = result.effectsExecuted;
    } else {
      for (let claimAttempt = 0; ; claimAttempt += 1) {
        const transitioned = transitionSession(workflow, session, {
          event: eventName,
          actor,
          payload,
          ...(clientTimestamp !== undefined ? { clientTimestamp } : {}),
          ...(clientTimestamp !== undefined && clientTimestampSkewed
            ? { clientTimestampSkewed: true }
            : {}),
          idempotencyKey: scopedEventKey,
          timestamp: nowIso,
        });
        replayed = transitioned.replayed;
        finalSession = transitioned.session;
        if (replayed) {
          break;
        }
        assertRefundPayload(transitioned.effectsToExecute, payload, actor, fromState);
        try {
          const result = await this.deps.runner.start(auth.tenantId, session, {
            kind: 'event',
            event: eventName,
            payload,
            actor,
            idempotencyKey: scopedEventKey,
            requestHash,
            startedAt: nowIso,
            effects: transitioned.effectsToExecute,
            outcome: toOutcome(transitioned.session),
          });
          finalSession = result.session;
          effectsExecuted = result.effectsExecuted;
          break;
        } catch (error) {
          if (!isClaimTimeSessionConflict(error) || claimAttempt >= MAX_CLAIM_RETRIES) {
            throw error;
          }
          const rebased = await this.rebaseAfterClaimConflict(auth, session, eventName, payload);
          if (!rebased) {
            throw error;
          }
          session = rebased;
        }
      }
    }

    if (!replayed) {
      await this.publishTransition(
        finalSession,
        eventName,
        fromState,
        actor,
        effectsExecuted,
        nowIso,
      );
    }

    return {
      session: finalSession,
      fromState,
      effectsExecuted,
      replayed,
      timestamp: nowIso,
    };
  }
}
