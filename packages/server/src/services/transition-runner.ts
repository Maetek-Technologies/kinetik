import {
  type CheckoutSession,
  KinetixError,
  type PendingTransition,
  type WorkflowEffect,
} from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import type { ExecutedEffectRecord, KinetixServerConfig } from '../types';
import { executeEffects } from './effect-executor';

/** Effects that change something outside the session and so cannot be undone by discarding it. */
const EXTERNAL_EFFECTS: ReadonlySet<WorkflowEffect['type']> = new Set([
  'CREATE_PAYMENT_HOLD',
  'CAPTURE_PAYMENT',
  'RELEASE_PAYMENT_HOLD',
  'REFUND_PAYMENT',
  'CUSTOM',
]);

export type NewPendingTransition = Pick<
  PendingTransition,
  | 'kind'
  | 'event'
  | 'payload'
  | 'actor'
  | 'idempotencyKey'
  | 'requestHash'
  | 'startedAt'
  | 'effects'
  | 'outcome'
>;

export interface TransitionRunnerConfig
  extends Pick<KinetixServerConfig, 'storage' | 'payments' | 'eventBus' | 'customEffectHandlers'> {
  now: () => string;
  generateId: (prefix: string) => string;
  leaseSeconds: number;
  allowClientPricingContext: boolean;
}

export interface TransitionRunResult {
  session: CheckoutSession;
  effectsExecuted: ExecutedEffectRecord[];
}

/** Another request changed the session, so this one no longer holds the claim. */
class SessionConflictError extends HttpError {
  constructor(sessionId: string) {
    super(
      409,
      'SESSION_CONFLICT',
      `Checkout session "${sessionId}" was changed by another request; reload it and try again`,
    );
  }
}

/** The session as clients and effect handlers may see it, without the internal journal. */
export function withoutPending(session: CheckoutSession): CheckoutSession {
  const { pendingTransition: _pending, ...rest } = session;
  return rest;
}

function hasExternalProgress(pending: PendingTransition): boolean {
  return pending.effectsExecuted.some(
    (record) => record.status === 'executed' && EXTERNAL_EFFECTS.has(record.type),
  );
}

function isDefinitiveFailure(error: unknown): boolean {
  return error instanceof KinetixError && error.code !== 'PAYMENT_INDETERMINATE';
}

/**
 * Applies a transition so that its side effects happen at most once:
 * 1. claim the session with a compare-and-swap write that journals the transition;
 * 2. run the effects, using idempotency keys derived from the journal;
 * 3. commit the outcome with another compare-and-swap.
 * Interrupted transitions stay journaled and are resumed with the same keys.
 */
export class TransitionRunner {
  constructor(private readonly config: TransitionRunnerConfig) {}

  isLeased(pending: PendingTransition): boolean {
    return Date.parse(pending.leaseExpiresAt) > Date.parse(this.config.now());
  }

  /** Starts a transition. `isNew` inserts the session instead of updating it. */
  async start(
    tenantId: string,
    base: CheckoutSession,
    transition: NewPendingTransition,
    isNew = false,
  ): Promise<TransitionRunResult> {
    const expectedRevision = isNew ? null : (base.revision ?? 0);
    const revision = isNew ? 0 : (base.revision ?? 0) + 1;

    if (transition.effects.length === 0) {
      const session = { ...withoutPending(base), ...transition.outcome, revision };
      await this.write(tenantId, session, expectedRevision);
      return { session, effectsExecuted: [] };
    }

    const claimed: CheckoutSession = {
      ...base,
      revision,
      pendingTransition: {
        ...transition,
        // The revision never repeats, so a later attempt can never reuse this attempt's keys.
        id: `${base.id}:${revision}`,
        leaseExpiresAt: this.leaseExpiry(),
        nextEffectIndex: 0,
        attempt: 1,
        effectsExecuted: [],
      },
    };
    await this.write(tenantId, claimed, expectedRevision);
    return this.run(tenantId, claimed);
  }

  /** Continues an interrupted transition from its first unfinished effect. */
  async resume(
    tenantId: string,
    session: CheckoutSession,
    pending: PendingTransition,
  ): Promise<TransitionRunResult> {
    const { lastFailure: _lastFailure, ...rest } = pending;
    const claimed: CheckoutSession = {
      ...session,
      revision: (session.revision ?? 0) + 1,
      pendingTransition: { ...rest, leaseExpiresAt: this.leaseExpiry() },
    };
    await this.write(tenantId, claimed, session.revision ?? 0);
    return this.run(tenantId, claimed);
  }

  private async run(tenantId: string, claimed: CheckoutSession): Promise<TransitionRunResult> {
    let current = claimed;
    let pending = claimed.pendingTransition as PendingTransition;

    try {
      while (pending.nextEffectIndex < pending.effects.length) {
        const index = pending.nextEffectIndex;
        const effect = pending.effects[index] as WorkflowEffect;
        const result = await executeEffects({
          tenantId,
          session: { ...withoutPending(current), ...pending.outcome },
          effects: [effect],
          firstEffectIndex: index,
          payload: pending.payload,
          actor: pending.actor,
          idempotencyKey: `${pending.id}:a${pending.attempt}`,
          timestamp: pending.startedAt,
          storage: this.config.storage,
          payments: this.config.payments,
          eventBus: this.config.eventBus,
          generateId: this.config.generateId,
          customEffectHandlers: this.config.customEffectHandlers,
          allowClientPricingContext: this.config.allowClientPricingContext,
        });

        pending = {
          ...pending,
          nextEffectIndex: index + 1,
          leaseExpiresAt: this.leaseExpiry(),
          outcome: { ...pending.outcome, context: result.session.context },
          effectsExecuted: [...pending.effectsExecuted, ...result.effectsExecuted],
        };

        // The commit below records the last effect.
        if (EXTERNAL_EFFECTS.has(effect.type) && index + 1 < pending.effects.length) {
          const next = {
            ...current,
            revision: (current.revision ?? 0) + 1,
            pendingTransition: pending,
          };
          await this.write(tenantId, next, current.revision ?? 0);
          current = next;
        }
      }

      const committed: CheckoutSession = {
        ...withoutPending(current),
        ...pending.outcome,
        revision: (current.revision ?? 0) + 1,
      };
      await this.write(tenantId, committed, current.revision ?? 0);
      return { session: committed, effectsExecuted: pending.effectsExecuted };
    } catch (error) {
      if (!(error instanceof SessionConflictError)) {
        await this.recordFailure(tenantId, current, pending, isDefinitiveFailure(error));
      }
      throw error;
    }
  }

  private async recordFailure(
    tenantId: string,
    current: CheckoutSession,
    pending: PendingTransition,
    definitive: boolean,
  ): Promise<void> {
    const revision = (current.revision ?? 0) + 1;
    // Nothing happened outside the session: forget the transition so any event can follow.
    const canRollBack = definitive && pending.kind === 'event' && !hasExternalProgress(pending);
    const next: CheckoutSession = canRollBack
      ? { ...withoutPending(current), revision }
      : {
          ...current,
          revision,
          pendingTransition: {
            ...pending,
            leaseExpiresAt: this.config.now(),
            lastFailure: definitive ? 'definitive' : 'indeterminate',
            // Providers replay the stored failure for a used key, so a new attempt needs a new one.
            attempt: definitive ? pending.attempt + 1 : pending.attempt,
          },
        };
    try {
      await this.config.storage.compareAndSaveSession(tenantId, next, current.revision ?? 0);
    } catch {
      // The journal is still stored. It becomes resumable when the lease expires.
    }
  }

  private async write(
    tenantId: string,
    session: CheckoutSession,
    expectedRevision: number | null,
  ): Promise<void> {
    const saved = await this.config.storage.compareAndSaveSession(
      tenantId,
      session,
      expectedRevision,
    );
    if (!saved) {
      throw new SessionConflictError(session.id);
    }
  }

  private leaseExpiry(): string {
    return new Date(Date.parse(this.config.now()) + this.config.leaseSeconds * 1000).toISOString();
  }
}
