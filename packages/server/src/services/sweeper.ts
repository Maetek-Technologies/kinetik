import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  type PendingTransition,
  type ReconciliationOptions,
  type ReconciliationReport,
  type StorageAdapter,
  type SweepOptions,
  type SweepReport,
  type SweepTimeoutItem,
  type WorkflowActor,
} from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import { hasExternalProgress } from './transition-runner';

export const DEFAULT_SWEEP_TIMEOUT_LIMIT = 200;

export const SYSTEM_TIMEOUT_ACTOR: WorkflowActor = {
  id: 'system:timeout',
  role: 'system',
};

const RACE_ERROR_CODES: ReadonlySet<string> = new Set([
  'SESSION_CONFLICT',
  'TRANSITION_IN_PROGRESS',
  'ILLEGAL_TRANSITION',
  'TRANSITION_FROM_TERMINAL_STATE',
]);

export interface SweeperDependencies {
  storage: StorageAdapter;
  now: () => string;
  isLeased?: (pending: PendingTransition) => boolean;
  loadSessionWorkflow: (session: CheckoutSession) => Promise<CheckoutWorkflow>;
  dispatchSystemEvent: (params: {
    tenantId: string;
    session: CheckoutSession;
    workflow: CheckoutWorkflow;
    event: string;
    payload: Record<string, unknown>;
    actor: WorkflowActor;
    idempotencyKey: string;
  }) => Promise<{ session: CheckoutSession; replayed: boolean }>;
  reconcile: (tenantId: string, options?: ReconciliationOptions) => Promise<ReconciliationReport>;
}

function validatePositiveFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(
      400,
      'INVALID_SWEEP_OPTIONS',
      `Sweep option "${field}" must be a positive finite number`,
    );
  }
  return value;
}

function getErrorCode(error: unknown): string | undefined {
  if (error instanceof HttpError || error instanceof KinetikError) {
    return error.code;
  }
  return undefined;
}

/**
 * Runs a unified tenant maintenance sweep:
 * 1. Finds checkout sessions whose declarative state timeout is due and dispatches their
 *    configured timeout event as `system:timeout` through the CAS-safe transition pipeline.
 * 2. Invokes `reconcileTenantSessions` to resume interrupted transitions and report
 *    expiring holds and payment shortfalls.
 */
export async function sweepTenant(
  deps: SweeperDependencies,
  tenantId: string,
  options: SweepOptions = {},
): Promise<SweepReport> {
  const dryRun = options.dryRun ?? false;
  const skipTimeouts = options.skipTimeouts ?? false;
  const skipReconciliation = options.skipReconciliation ?? false;
  const rawTimeoutLimit =
    options.timeoutLimit !== undefined
      ? validatePositiveFiniteNumber(options.timeoutLimit, 'timeoutLimit')
      : options.limit !== undefined
        ? validatePositiveFiniteNumber(options.limit, 'limit')
        : DEFAULT_SWEEP_TIMEOUT_LIMIT;
  const timeoutLimit = Math.max(1, Math.min(Math.floor(rawTimeoutLimit), 500));

  if (!skipReconciliation) {
    if (options.maxAutoResumeAgeHours !== undefined) {
      validatePositiveFiniteNumber(options.maxAutoResumeAgeHours, 'maxAutoResumeAgeHours');
    }
    if (options.holdWarningHours !== undefined) {
      validatePositiveFiniteNumber(options.holdWarningHours, 'holdWarningHours');
    }
    if (options.limit !== undefined) {
      validatePositiveFiniteNumber(options.limit, 'limit');
    }
  }

  const sweptAt = deps.now();
  const nowMs = Date.parse(sweptAt);

  const timeouts: SweepTimeoutItem[] = [];
  let firedTimeoutCount = 0;
  let skippedTimeoutCount = 0;
  let failedTimeoutCount = 0;

  if (!skipTimeouts) {
    const dueSessions = await deps.storage.listSessions(tenantId, {
      dueTimeoutBefore: sweptAt,
      limit: timeoutLimit,
    });

    for (const candidate of dueSessions) {
      const fresh = await deps.storage.getSessionById(tenantId, candidate.id);
      if (!fresh) {
        skippedTimeoutCount += 1;
        timeouts.push({
          sessionId: candidate.id,
          fromState: candidate.currentState,
          stateTimeoutAt: candidate.stateTimeoutAt ?? sweptAt,
          outcome: 'skipped_raced',
          reason: 'SESSION_NOT_FOUND',
        });
        continue;
      }

      const timeoutAt = fresh.stateTimeoutAt;
      if (!timeoutAt || Date.parse(timeoutAt) > nowMs) {
        skippedTimeoutCount += 1;
        timeouts.push({
          sessionId: fresh.id,
          fromState: fresh.currentState,
          stateTimeoutAt: candidate.stateTimeoutAt ?? sweptAt,
          outcome: 'skipped_raced',
          reason: 'TIMEOUT_CLEARED_OR_NOT_DUE',
        });
        continue;
      }

      let workflow: CheckoutWorkflow;
      try {
        workflow = await deps.loadSessionWorkflow(fresh);
      } catch (error) {
        failedTimeoutCount += 1;
        timeouts.push({
          sessionId: fresh.id,
          fromState: fresh.currentState,
          stateTimeoutAt: timeoutAt,
          outcome: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      const node = workflow.states[fresh.currentState];
      if (!node?.timeout) {
        skippedTimeoutCount += 1;
        timeouts.push({
          sessionId: fresh.id,
          fromState: fresh.currentState,
          stateTimeoutAt: timeoutAt,
          outcome: 'skipped_no_timeout',
        });
        continue;
      }

      const timeoutSpec = node.timeout;
      if (fresh.pendingTransition) {
        const hasAwaitingPayment = fresh.pendingTransition.awaitingPayment !== undefined;
        const canAttemptAbandon =
          hasAwaitingPayment &&
          fresh.pendingTransition.kind === 'event' &&
          !fresh.pendingTransition.awaitingPayment?.fallbackToShortfall &&
          !fresh.pendingTransition.awaitingPayment?.expiresAt &&
          !hasExternalProgress(fresh.pendingTransition);
        if (!canAttemptAbandon) {
          const leased = deps.isLeased
            ? deps.isLeased(fresh.pendingTransition)
            : Date.parse(fresh.pendingTransition.leaseExpiresAt) > nowMs;
          skippedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: leased ? 'skipped_raced' : 'skipped_pending',
            reason: leased
              ? 'TRANSITION_IN_PROGRESS'
              : hasAwaitingPayment
                ? 'AWAITING_PAYMENT_DEFERRED_TO_RECONCILER'
                : 'PENDING_TRANSITION_DEFERRED_TO_RECONCILER',
          });
          continue;
        }
      }

      if (dryRun) {
        timeouts.push({
          sessionId: fresh.id,
          fromState: fresh.currentState,
          event: timeoutSpec.event,
          stateTimeoutAt: timeoutAt,
          outcome: 'dry_run_would_fire',
        });
        continue;
      }

      const idempotencyKey = `timeout:${fresh.id}:${fresh.currentState}:${fresh.stateEnteredAt ?? fresh.updatedAt}`;
      try {
        const result = await deps.dispatchSystemEvent({
          tenantId,
          session: fresh,
          workflow,
          event: timeoutSpec.event,
          payload: timeoutSpec.payload ? { ...timeoutSpec.payload } : {},
          actor: SYSTEM_TIMEOUT_ACTOR,
          idempotencyKey,
        });
        if (result.replayed) {
          skippedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: 'skipped_raced',
            toState: result.session.currentState,
            reason: 'IDEMPOTENCY_REPLAYED',
          });
        } else {
          firedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: 'fired',
            toState: result.session.currentState,
          });
        }
      } catch (error) {
        const code = getErrorCode(error);
        if (code && RACE_ERROR_CODES.has(code)) {
          skippedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: 'skipped_raced',
            reason: code,
          });
        } else if (code === 'TRANSITION_PENDING') {
          skippedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: 'skipped_pending',
            reason: error instanceof Error ? error.message : code,
          });
        } else {
          failedTimeoutCount += 1;
          timeouts.push({
            sessionId: fresh.id,
            fromState: fresh.currentState,
            event: timeoutSpec.event,
            stateTimeoutAt: timeoutAt,
            outcome: 'failed',
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  const reconciliation = skipReconciliation
    ? null
    : await deps.reconcile(tenantId, {
        dryRun,
        ...(options.maxAutoResumeAgeHours !== undefined
          ? { maxAutoResumeAgeHours: options.maxAutoResumeAgeHours }
          : {}),
        ...(options.holdWarningHours !== undefined
          ? { holdWarningHours: options.holdWarningHours }
          : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
      });

  return {
    tenantId,
    sweptAt,
    dryRun,
    timeouts,
    reconciliation,
    summary: {
      scannedTimeoutCount: timeouts.length,
      firedTimeoutCount,
      skippedTimeoutCount,
      failedTimeoutCount,
      reconciledResumedCount: reconciliation?.summary.resumedCount ?? 0,
      reconciledFailedCount: reconciliation?.summary.resumeFailedCount ?? 0,
      expiringHoldCount: reconciliation?.summary.expiringHoldCount ?? 0,
      shortfallCount: reconciliation?.summary.shortfallCount ?? 0,
    },
  };
}
