import type {
  CheckoutSession,
  ExpiringHoldItem,
  PaymentAdapter,
  PendingTransition,
  ReconciledTransitionItem,
  ReconciliationOptions,
  ReconciliationReport,
  ShortfallItem,
  StorageAdapter,
} from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import { CustomerActionRequiredError, cancelWaitingPayment } from './effect-executor';

export const DEFAULT_MAX_AUTO_RESUME_AGE_HOURS = 20;
export const DEFAULT_HOLD_WARNING_HOURS = 120;
export const DEFAULT_RECONCILE_LIMIT = 200;

export interface ReconcilerDependencies {
  storage: StorageAdapter;
  payments: PaymentAdapter;
  now: () => string;
  isLeased: (pending: PendingTransition) => boolean;
  finishPending: (session: CheckoutSession, pending: PendingTransition) => Promise<CheckoutSession>;
}

function validatePositiveFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(
      400,
      'INVALID_RECONCILIATION_OPTIONS',
      `Reconciliation option "${field}" must be a positive finite number`,
    );
  }
  return value;
}

function computeAgeHours(nowMs: number, isoTimestamp: string): number {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.max(0, Number(((nowMs - parsed) / 3_600_000).toFixed(3)));
}

function findHoldTimestamp(session: CheckoutSession): string {
  for (let i = session.history.length - 1; i >= 0; i -= 1) {
    const entry = session.history[i];
    if (entry?.effectsEmitted.some((effect) => effect.type === 'CREATE_PAYMENT_HOLD')) {
      return entry.timestamp;
    }
  }
  return session.createdAt;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Scans a tenant's checkout sessions for:
 * 1. Stuck pending transitions (resuming only safe, unleased ones inside the idempotency window),
 * 2. Active payment holds approaching expiry, and
 * 3. Captured sessions with an uncollected `paymentShortfallMinor`.
 */
export async function reconcileTenantSessions(
  deps: ReconcilerDependencies,
  tenantId: string,
  options: ReconciliationOptions = {},
): Promise<ReconciliationReport> {
  const dryRun = options.dryRun ?? true;
  const maxAutoResumeAgeHours =
    options.maxAutoResumeAgeHours !== undefined
      ? validatePositiveFiniteNumber(options.maxAutoResumeAgeHours, 'maxAutoResumeAgeHours')
      : DEFAULT_MAX_AUTO_RESUME_AGE_HOURS;
  const holdWarningHours =
    options.holdWarningHours !== undefined
      ? validatePositiveFiniteNumber(options.holdWarningHours, 'holdWarningHours')
      : DEFAULT_HOLD_WARNING_HOURS;
  const rawLimit =
    options.limit !== undefined
      ? validatePositiveFiniteNumber(options.limit, 'limit')
      : DEFAULT_RECONCILE_LIMIT;
  const limit = Math.max(1, Math.min(Math.floor(rawLimit), 500));

  const generatedAt = deps.now();
  const nowMs = Date.parse(generatedAt);

  const pendingSessions = await deps.storage.listSessions(tenantId, {
    hasPendingTransition: true,
    limit,
  });

  const pendingTransitions: ReconciledTransitionItem[] = [];
  const resumedSessionIds = new Set<string>();
  let resumedCount = 0;
  let awaitingCustomerActionCount = 0;
  let skippedLeasedCount = 0;
  let skippedDefinitiveCount = 0;
  let manualInterventionCount = 0;
  let resumeFailedCount = 0;

  for (const session of pendingSessions) {
    const pending = session.pendingTransition;
    if (!pending) {
      continue;
    }

    const ageHours = computeAgeHours(nowMs, pending.startedAt);
    const baseItem = {
      sessionId: session.id,
      currentState: session.currentState,
      pendingKind: pending.kind,
      ...(pending.event ? { pendingEvent: pending.event } : {}),
      startedAt: pending.startedAt,
      ageHours,
      attempt: pending.attempt,
    };

    if (deps.isLeased(pending)) {
      skippedLeasedCount += 1;
      pendingTransitions.push({ ...baseItem, outcome: 'skipped_leased' });
      continue;
    }

    if (pending.lastFailure === 'definitive') {
      skippedDefinitiveCount += 1;
      pendingTransitions.push({ ...baseItem, outcome: 'skipped_definitive_failure' });
      continue;
    }

    if (ageHours > maxAutoResumeAgeHours) {
      manualInterventionCount += 1;
      pendingTransitions.push({
        ...baseItem,
        outcome: 'requires_manual_reconciliation',
        reason: 'Pending transition exceeds safe auto-resume idempotency window',
      });
      continue;
    }

    if (pending.awaitingPayment) {
      const intent = await deps.payments
        .getPaymentIntent(tenantId, pending.awaitingPayment.paymentIntentId)
        .catch(() => null);

      const isFallbackExpired =
        pending.awaitingPayment.fallbackToShortfall === true &&
        pending.awaitingPayment.expiresAt !== undefined &&
        Date.parse(pending.awaitingPayment.expiresAt) <= nowMs;

      if (!intent) {
        awaitingCustomerActionCount += 1;
        pendingTransitions.push({ ...baseItem, outcome: 'awaiting_customer_action' });
        continue;
      }

      if (intent.status === 'requires_action') {
        if (!isFallbackExpired) {
          awaitingCustomerActionCount += 1;
          pendingTransitions.push({ ...baseItem, outcome: 'awaiting_customer_action' });
          continue;
        }

        if (dryRun) {
          pendingTransitions.push({
            ...baseItem,
            outcome: 'dry_run_would_resume',
            reason: 'Shortfall requires_action timeout elapsed',
          });
          continue;
        }

        try {
          const cancelResult = await cancelWaitingPayment({
            payments: deps.payments,
            tenantId,
            sessionId: session.id,
            paymentIntentId: pending.awaitingPayment.paymentIntentId,
            idempotencyKey: `${pending.id}:a${pending.attempt}:cancel_requires_action`,
            reason: 'requires_action_timeout',
          });
          const finished = await deps.finishPending(session, pending);
          resumedSessionIds.add(session.id);
          resumedCount += 1;
          pendingTransitions.push({
            ...baseItem,
            outcome: 'resumed',
            newState: finished.currentState,
            reason:
              cancelResult.outcome === 'captured'
                ? 'Late customer authentication captured before timeout'
                : 'Shortfall requires_action timed out and was recorded as shortfall',
          });
        } catch (error) {
          if (error instanceof CustomerActionRequiredError) {
            awaitingCustomerActionCount += 1;
            pendingTransitions.push({ ...baseItem, outcome: 'awaiting_customer_action' });
          } else {
            resumeFailedCount += 1;
            pendingTransitions.push({
              ...baseItem,
              outcome: 'resume_failed',
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        }
        continue;
      }

      if (intent.status === 'processing') {
        if (dryRun) {
          pendingTransitions.push({
            ...baseItem,
            outcome: 'dry_run_would_resume',
            reason: 'Payment is still processing at provider',
          });
        } else {
          resumeFailedCount += 1;
          pendingTransitions.push({
            ...baseItem,
            outcome: 'resume_failed',
            reason: 'Payment is still processing at provider',
          });
        }
        continue;
      }

      if (dryRun) {
        pendingTransitions.push({
          ...baseItem,
          outcome: 'dry_run_would_resume',
          reason: `Provider status is ${intent.status}`,
        });
        continue;
      }

      try {
        const finished = await deps.finishPending(session, pending);
        resumedSessionIds.add(session.id);
        resumedCount += 1;
        pendingTransitions.push({
          ...baseItem,
          outcome: 'resumed',
          newState: finished.currentState,
        });
      } catch (error) {
        if (error instanceof CustomerActionRequiredError) {
          awaitingCustomerActionCount += 1;
          pendingTransitions.push({ ...baseItem, outcome: 'awaiting_customer_action' });
        } else {
          resumeFailedCount += 1;
          pendingTransitions.push({
            ...baseItem,
            outcome: 'resume_failed',
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      continue;
    }

    if (dryRun) {
      pendingTransitions.push({
        ...baseItem,
        outcome: 'dry_run_would_resume',
      });
      continue;
    }

    try {
      const finished = await deps.finishPending(session, pending);
      resumedSessionIds.add(session.id);
      resumedCount += 1;
      pendingTransitions.push({
        ...baseItem,
        outcome: 'resumed',
        newState: finished.currentState,
      });
    } catch (error) {
      if (error instanceof CustomerActionRequiredError) {
        awaitingCustomerActionCount += 1;
        pendingTransitions.push({ ...baseItem, outcome: 'awaiting_customer_action' });
      } else {
        resumeFailedCount += 1;
        pendingTransitions.push({
          ...baseItem,
          outcome: 'resume_failed',
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const authorizedSessions = await deps.storage.listSessions(tenantId, {
    status: 'active',
    paymentStatus: 'authorized',
    limit,
  });

  const expiringHolds: ExpiringHoldItem[] = [];
  for (const session of authorizedSessions) {
    const authorizedAt = findHoldTimestamp(session);
    const ageHours = computeAgeHours(nowMs, authorizedAt);
    if (ageHours >= holdWarningHours) {
      const paymentIntentId = asString(session.context.paymentIntentId);
      const authorizedAmountMinor = asNumber(session.context.authorizedAmountMinor);
      const currency = asString(session.context.currency);
      expiringHolds.push({
        sessionId: session.id,
        currentState: session.currentState,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        ...(authorizedAmountMinor !== undefined ? { authorizedAmountMinor } : {}),
        ...(currency ? { currency } : {}),
        authorizedAt,
        ageHours,
      });
    }
  }

  const capturedSessions = await deps.storage.listSessions(tenantId, {
    paymentStatus: 'captured',
    limit,
  });

  const shortfalls: ShortfallItem[] = [];
  const seenShortfallIds = new Set<string>();
  for (const session of capturedSessions) {
    const shortfallMinor = asNumber(session.context.paymentShortfallMinor);
    if (shortfallMinor !== undefined && shortfallMinor > 0) {
      const paymentIntentId = asString(session.context.paymentIntentId);
      const capturedAmountMinor = asNumber(session.context.capturedAmountMinor);
      const currency = asString(session.context.currency);
      seenShortfallIds.add(session.id);
      shortfalls.push({
        sessionId: session.id,
        currentState: session.currentState,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        ...(capturedAmountMinor !== undefined ? { capturedAmountMinor } : {}),
        shortfallMinor,
        ...(currency ? { currency } : {}),
        updatedAt: session.updatedAt,
      });
    }
  }
  for (const session of pendingSessions) {
    if (seenShortfallIds.has(session.id) || resumedSessionIds.has(session.id)) {
      continue;
    }
    const pendingContext = session.pendingTransition?.outcome.context;
    if (!pendingContext || pendingContext.paymentStatus !== 'captured') {
      continue;
    }
    const shortfallMinor = asNumber(pendingContext.paymentShortfallMinor);
    if (shortfallMinor !== undefined && shortfallMinor > 0) {
      const paymentIntentId = asString(pendingContext.paymentIntentId);
      const capturedAmountMinor = asNumber(pendingContext.capturedAmountMinor);
      const currency = asString(pendingContext.currency);
      seenShortfallIds.add(session.id);
      shortfalls.push({
        sessionId: session.id,
        currentState: session.currentState,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        ...(capturedAmountMinor !== undefined ? { capturedAmountMinor } : {}),
        shortfallMinor,
        ...(currency ? { currency } : {}),
        updatedAt: session.updatedAt,
      });
    }
  }

  return {
    tenantId,
    generatedAt,
    dryRun,
    config: {
      maxAutoResumeAgeHours,
      holdWarningHours,
      limit,
    },
    summary: {
      scannedPendingCount: pendingTransitions.length,
      resumedCount,
      awaitingCustomerActionCount,
      skippedLeasedCount,
      skippedDefinitiveCount,
      manualInterventionCount,
      resumeFailedCount,
      expiringHoldCount: expiringHolds.length,
      shortfallCount: shortfalls.length,
    },
    pendingTransitions,
    expiringHolds,
    shortfalls,
  };
}
