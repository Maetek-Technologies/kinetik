import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  KinetikWorkflowError,
  type PendingTransition,
  type ReconciliationOptions,
  type ReconciliationReport,
  type StorageHealthResult,
  type SweepOptions,
  type SweepReport,
  type WorkflowActor,
  type WorkflowActorRole,
  auditWorkflowPublishRules,
  canTransition,
  canonicalJson,
  getAvailableTransitions,
  sanitizeSessionTelemetry,
  transitionSession,
} from '@maetek/kinetik-core';
import { Hono } from 'hono';
import { type ServerDependencies, createServerDependencies } from './dependencies';
import { HttpError } from './errors';
import type { AppVariables } from './http/app-types';
import { requireSameRequest, success } from './http/request-parsing';
import { registerRoutes } from './routes/index';
import { assertRefundPayload } from './services/effect-executor';
import { reconcileTenantSessions } from './services/reconciler';
import { hashRequest } from './services/request-hash';
import { sweepTenant } from './services/sweeper';
import { type TransitionRunner, isClaimTimeSessionConflict } from './services/transition-runner';
import { RESERVED_CONTEXT_KEY_SET, toOutcome } from './services/transition-support';
import type {
  ExecutedEffectRecord,
  KinetikAuthContext,
  KinetikServerConfig,
  KinetikSweeperConfig,
} from './types';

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

const HEALTH_TIMED_OUT = Symbol('HEALTH_TIMED_OUT');
export class Kinetik {
  public readonly app: Hono<{ Variables: AppVariables }>;
  public readonly fetch: (request: Request) => Response | Promise<Response>;

  private readonly deps: ServerDependencies;
  private readonly config: KinetikServerConfig;
  private readonly now: () => string;
  private readonly generateId: (prefix: string) => string;
  private readonly defaultQuoteTtlSeconds: number;
  private readonly maxClientTimestampFutureSkewSeconds: number;
  private readonly clientTimestampFuturePolicy: 'flag' | 'reject';
  private readonly runner: TransitionRunner;
  private readonly healthCheckTimeoutMs: number;
  private sweeperTimer: ReturnType<typeof setInterval> | null = null;
  private sweeperInFlight = false;

  constructor(config: KinetikServerConfig) {
    this.deps = createServerDependencies(config, {
      transitions: {
        finishPending: (session, pending) => this.finishPending(session, pending),
        dispatchEventInternal: (params) => this.dispatchEventInternal(params),
      },
      ops: {
        reconcile: (tenantId, options) => this.reconcile(tenantId, options),
        sweep: (tenantId, options) => this.sweep(tenantId, options),
        runHealthCheckWithCause: () => this.runHealthCheckWithCause(),
      },
    });
    this.config = this.deps.config;
    this.now = this.deps.now;
    this.generateId = this.deps.generateId;
    this.runner = this.deps.runner;
    this.healthCheckTimeoutMs = this.deps.settings.healthCheckTimeoutMs;
    this.defaultQuoteTtlSeconds = this.deps.settings.defaultQuoteTtlSeconds;
    this.maxClientTimestampFutureSkewSeconds =
      this.deps.settings.maxClientTimestampFutureSkewSeconds;
    this.clientTimestampFuturePolicy = this.deps.settings.clientTimestampFuturePolicy;

    this.app = new Hono<{ Variables: AppVariables }>();
    registerRoutes(this.app, this.deps);
    this.fetch = (request: Request) => this.app.fetch(request);
  }

  /**
   * Scans a tenant for stuck pending transitions, expiring payment holds, and captured shortfalls.
   * By default runs in dry-run mode; pass `{ dryRun: false }` to safely resume eligible transitions.
   */
  async reconcile(
    tenantId: string,
    options?: ReconciliationOptions,
  ): Promise<ReconciliationReport> {
    return reconcileTenantSessions(
      {
        storage: this.config.storage,
        payments: this.config.payments,
        now: this.now,
        isLeased: (pending) => this.runner.isLeased(pending),
        finishPending: (session, pending) => this.finishPending(session, pending),
      },
      tenantId,
      options,
    );
  }

  /**
   * Lists stored workflow versions that would fail today's publish-time rules. Such versions keep
   * working for sessions (they are only checked structurally), so this never blocks traffic; run it
   * after an upgrade to find definitions worth republishing.
   */
  async auditStoredDefinitions(tenantId: string): Promise<StoredDefinitionAuditEntry[]> {
    const entries: StoredDefinitionAuditEntry[] = [];
    const latest = await this.config.storage.listWorkflows(tenantId);
    for (const head of latest) {
      const versions = await this.config.storage.listWorkflowVersions(tenantId, head.id);
      for (const workflow of versions.length > 0 ? versions : [head]) {
        const issues = auditWorkflowPublishRules(workflow);
        if (issues.length > 0) {
          entries.push({
            kind: 'workflow',
            id: workflow.id,
            version: workflow.version,
            issues: issues.map((issue) => ({
              code: issue.code,
              path: issue.path,
              message: issue.message,
            })),
          });
        }
      }
    }
    return entries;
  }
  /**
   * Executes a unified tenant sweep: fires due declarative state timeouts as `system:timeout`
   * through the CAS-safe transition pipeline, then runs `reconcile()`.
   */
  async sweep(tenantId: string, options?: SweepOptions): Promise<SweepReport> {
    return sweepTenant(
      {
        storage: this.config.storage,
        now: this.now,
        isLeased: (pending) => this.runner.isLeased(pending),
        loadSessionWorkflow: (session) => this.deps.workflows.loadSessionWorkflow(session),
        dispatchSystemEvent: async ({
          tenantId: targetTenantId,
          session,
          workflow,
          event,
          payload,
          actor,
          idempotencyKey,
        }) => {
          const auth: KinetikAuthContext & { role: WorkflowActorRole } = {
            userId: actor.id,
            role: actor.role,
            tenantId: targetTenantId,
          };
          const requestHash = await hashRequest(actor.id, { event, payload });
          const result = await this.dispatchEventInternal({
            auth,
            session,
            workflow,
            eventName: event,
            payload,
            scopedEventKey: idempotencyKey,
            requestHash,
          });
          return { session: result.session, replayed: result.replayed };
        },
        reconcile: (targetTenantId, reconcileOptions) =>
          this.reconcile(targetTenantId, reconcileOptions),
      },
      tenantId,
      options,
    );
  }

  /**
   * Starts the periodic background sweeper configured in `config.sweeper` (or the given override).
   * Calls `.unref?.()` on the timer so Node processes and test runners do not hang on exit.
   */
  startSweeper(overrideConfig?: KinetikSweeperConfig): void {
    const sweeperConfig = overrideConfig ?? this.config.sweeper;
    if (!sweeperConfig) {
      throw new KinetikError(
        'INVALID_SWEEPER_CONFIG',
        'Sweeper configuration with intervalMs and tenantIds is required to start the sweeper',
      );
    }
    if (!Number.isFinite(sweeperConfig.intervalMs) || sweeperConfig.intervalMs <= 0) {
      throw new KinetikError(
        'INVALID_SWEEPER_CONFIG',
        'Sweeper intervalMs must be a positive finite number',
      );
    }

    this.stopSweeper();

    const runTick = async () => {
      if (this.sweeperInFlight) {
        return;
      }
      this.sweeperInFlight = true;
      try {
        for (const tenantId of sweeperConfig.tenantIds) {
          try {
            const report = await this.sweep(tenantId, sweeperConfig.options);
            sweeperConfig.onSweepComplete?.(report);
          } catch (error) {
            if (sweeperConfig.onSweepError) {
              sweeperConfig.onSweepError(error, tenantId);
            } else {
              this.deps.notifyOnError(error, { method: 'SWEEP', path: 'sweeper', tenantId });
            }
          }
        }
      } finally {
        this.sweeperInFlight = false;
      }
    };

    const timer = setInterval(() => {
      void runTick();
    }, sweeperConfig.intervalMs);
    (timer as { unref?: () => void }).unref?.();
    this.sweeperTimer = timer;
  }

  private async runHealthCheckWithCause(): Promise<{
    health: StorageHealthResult;
    rawError?: unknown;
    timedOut?: boolean;
  }> {
    if (!this.config.storage.checkHealth) {
      return { health: { ok: true } };
    }
    const timeoutMs = this.healthCheckTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const check = Promise.resolve().then(() => this.config.storage.checkHealth?.());
      let outcome: StorageHealthResult | undefined | typeof HEALTH_TIMED_OUT;
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        // A hung database must not hang the probe: platforms would restart every instance at once.
        check.catch(() => {});
        outcome = await Promise.race([
          check,
          new Promise<typeof HEALTH_TIMED_OUT>((resolve) => {
            timer = setTimeout(() => resolve(HEALTH_TIMED_OUT), timeoutMs);
          }),
        ]);
      } else {
        outcome = await check;
      }
      if (outcome === HEALTH_TIMED_OUT) {
        const message = `Storage health check timed out after ${timeoutMs} ms`;
        return { health: { ok: false, message }, rawError: new Error(message), timedOut: true };
      }
      const health = outcome ?? { ok: true };
      const cause =
        typeof health === 'object' && health !== null && 'cause' in health
          ? (health as { cause?: unknown }).cause
          : undefined;
      return { health, rawError: cause };
    } catch (error) {
      const health: StorageHealthResult = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
      Object.defineProperty(health, 'cause', {
        value: error,
        enumerable: false,
        configurable: true,
      });
      return { health, rawError: error };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Checks storage health when the configured adapter implements `checkHealth()`.
   * Returns `{ ok: true }` if the adapter does not expose a health check hook.
   */
  async checkHealth(): Promise<StorageHealthResult> {
    const { health } = await this.runHealthCheckWithCause();
    return health;
  }

  /** Stops the periodic background sweeper if it is running. */
  stopSweeper(): void {
    if (this.sweeperTimer !== null) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
  }

  private async publishTransition(
    session: CheckoutSession,
    event: string | undefined,
    fromState: string,
    actor: WorkflowActor,
    effectsExecuted: ExecutedEffectRecord[],
    timestamp: string,
  ): Promise<void> {
    await this.config.eventBus.publish({
      id: this.generateId('evt'),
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
  private async finishPending(
    session: CheckoutSession,
    pending: PendingTransition,
  ): Promise<CheckoutSession> {
    const { tenantId } = session;
    const { actor } = pending;
    this.deps.sessions.requireUnlocked(session);
    const workflow = await this.deps.workflows.loadSessionWorkflow(session);
    const result = await this.runner.resume(tenantId, session, pending);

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
      const timestamp = this.now();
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
        await this.config.storage.saveIdempotencyRecord(tenantId, {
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
    return this.runner.resume(auth.tenantId, session, {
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
    const latest = await this.config.storage.getSessionById(auth.tenantId, base.id);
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
  private async dispatchEventInternal(params: {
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
    const nowIso = this.now();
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
        session = await this.runner.abandon(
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
          const result = await this.runner.start(auth.tenantId, session, {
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

export interface StoredDefinitionAuditEntry {
  kind: 'workflow';
  id: string;
  version: number;
  issues: Array<{ code: string; path: string; message: string }>;
}

export function createKinetikServer(config: KinetikServerConfig): Kinetik {
  return new Kinetik(config);
}
