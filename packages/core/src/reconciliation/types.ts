export interface ReconciliationOptions {
  /** When true, scans and reports without resuming any transitions. Default: true. */
  dryRun?: boolean;
  /**
   * Maximum age (in hours) of a pending transition allowed for automatic resumption.
   * Keep comfortably inside the payment provider's idempotency retention window (e.g. 20h for Stripe's 24h).
   * Default: 20.
   */
  maxAutoResumeAgeHours?: number;
  /**
   * Threshold (in hours) after which an uncaptured payment hold is flagged as expiring soon.
   * Default: 120 (5 days).
   */
  holdWarningHours?: number;
  /** Maximum number of sessions scanned per category. Default: 200 (max 500). */
  limit?: number;
}

export type ReconciliationStuckOutcome =
  | 'resumed'
  | 'awaiting_customer_action'
  | 'skipped_leased'
  | 'skipped_definitive_failure'
  | 'requires_manual_reconciliation'
  | 'dry_run_would_resume'
  | 'resume_failed';

export interface ReconciledTransitionItem {
  sessionId: string;
  currentState: string;
  pendingKind: 'create' | 'event';
  pendingEvent?: string;
  startedAt: string;
  ageHours: number;
  attempt: number;
  outcome: ReconciliationStuckOutcome;
  reason?: string;
  newState?: string;
}

export interface ExpiringHoldItem {
  sessionId: string;
  currentState: string;
  paymentIntentId?: string;
  authorizedAmountMinor?: number;
  currency?: string;
  authorizedAt: string;
  ageHours: number;
}

export interface ShortfallItem {
  sessionId: string;
  currentState: string;
  paymentIntentId?: string;
  capturedAmountMinor?: number;
  shortfallMinor: number;
  currency?: string;
  updatedAt: string;
}

export interface ReconciliationSummary {
  scannedPendingCount: number;
  resumedCount: number;
  awaitingCustomerActionCount: number;
  skippedLeasedCount: number;
  skippedDefinitiveCount: number;
  manualInterventionCount: number;
  resumeFailedCount: number;
  expiringHoldCount: number;
  shortfallCount: number;
}

export interface ReconciliationReport {
  tenantId: string;
  generatedAt: string;
  dryRun: boolean;
  config: {
    maxAutoResumeAgeHours: number;
    holdWarningHours: number;
    limit: number;
  };
  summary: ReconciliationSummary;
  pendingTransitions: ReconciledTransitionItem[];
  expiringHolds: ExpiringHoldItem[];
  shortfalls: ShortfallItem[];
}

export interface SweepOptions extends ReconciliationOptions {
  /** When true, skips firing due state timeouts and only runs reconciliation. Default: false. */
  skipTimeouts?: boolean;
  /** When true, skips payment/pending-transition reconciliation and only fires due timeouts. Default: false. */
  skipReconciliation?: boolean;
  /** Maximum number of due timeout sessions to process in one sweep. Default: 200 (max 500). */
  timeoutLimit?: number;
}

export type SweepTimeoutOutcome =
  | 'fired'
  | 'dry_run_would_fire'
  | 'skipped_raced'
  | 'skipped_pending'
  | 'skipped_no_timeout'
  | 'failed';

export interface SweepTimeoutItem {
  sessionId: string;
  fromState: string;
  event?: string;
  stateTimeoutAt: string;
  outcome: SweepTimeoutOutcome;
  toState?: string;
  reason?: string;
}

export interface SweepSummary {
  scannedTimeoutCount: number;
  firedTimeoutCount: number;
  skippedTimeoutCount: number;
  failedTimeoutCount: number;
  reconciledResumedCount: number;
  reconciledFailedCount: number;
  expiringHoldCount: number;
  shortfallCount: number;
}

export interface SweepReport {
  tenantId: string;
  sweptAt: string;
  dryRun: boolean;
  timeouts: SweepTimeoutItem[];
  reconciliation: ReconciliationReport | null;
  summary: SweepSummary;
}
