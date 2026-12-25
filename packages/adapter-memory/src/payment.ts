import {
  type CapturePaymentInput,
  type CreatePaymentHoldInput,
  type EnsurePaymentCustomerInput,
  KinetikError,
  type PaymentAdapter,
  type PaymentCustomerRecord,
  type PaymentIntentRecord,
  type RefundPaymentInput,
  type ReleasePaymentHoldInput,
} from '@maetek/kinetik-core';
import { deepClone } from './clone';

export type MemoryPaymentOperation = 'createHold' | 'capture' | 'releaseHold' | 'refund';

export type MemoryPaymentFaultMode =
  | 'indeterminate_before'
  | 'indeterminate_after'
  | 'declined'
  | 'increment_unavailable'
  | 'increment_declined'
  | 'capture_authorized_shortfall';

export interface MemoryPaymentFault {
  operation: MemoryPaymentOperation;
  mode: MemoryPaymentFaultMode;
  /** Number of times this fault should fire before deactivating. Default: 1. */
  times?: number;
  /** Optional sessionId filter so a fault targets only one checkout session. */
  matchSessionId?: string;
  /** Optional error message override. */
  message?: string;
}

export interface MemoryPaymentOperationLogEntry {
  operation: MemoryPaymentOperation;
  tenantId: string;
  sessionId: string;
  idempotencyKey?: string;
  amountMinor?: number;
  paymentIntentId?: string;
  replayedFromCache: boolean;
  faultInjected?: MemoryPaymentFaultMode;
}

export type MemoryExceededHoldPolicy = 'capture_authorized' | 'fail';

export interface MemoryPaymentAdapterOptions {
  now?: () => string;
  /** Allow capturing above an authorized hold without capping (simulates Stripe IC+ incremental authorization). Defaults to false. */
  autoIncrementAuthorization?: boolean;
  /** Behavior when a capture exceeds the authorized hold and autoIncrementAuthorization is false. Defaults to 'capture_authorized'. */
  onExceededHold?: MemoryExceededHoldPolicy;
  shouldFail?: (operation: MemoryPaymentOperation, input: unknown) => string | null;
  /** Simulates cards that need 3-D Secure. Finish the payment with completeCustomerAction(). */
  requiresAction?: (input: CreatePaymentHoldInput | CapturePaymentInput) => boolean;
  /** Structured chaos faults for testing timeouts, declines, and exceeded-hold shortfalls. */
  faults?: MemoryPaymentFault[];
}

interface ActiveFault extends MemoryPaymentFault {
  remaining: number;
}

export class MemoryPaymentAdapter implements PaymentAdapter {
  private readonly now: () => string;
  private readonly autoIncrementAuthorization: boolean;
  private readonly onExceededHold: MemoryExceededHoldPolicy;
  private readonly shouldFail?: (
    operation: MemoryPaymentOperation,
    input: unknown,
  ) => string | null;
  private readonly intents = new Map<string, Map<string, PaymentIntentRecord>>();
  private readonly idempotencyCache = new Map<string, PaymentIntentRecord>();
  private readonly customers = new Map<string, PaymentCustomerRecord>();
  private readonly customerIdempotencyCache = new Map<string, PaymentCustomerRecord>();
  private readonly usedCustomerIds = new Set<string>();
  private readonly requiresAction: NonNullable<MemoryPaymentAdapterOptions['requiresAction']>;
  /** What each payment waiting for the customer becomes once they authenticate. */
  private readonly awaitingAction = new Map<string, Partial<PaymentIntentRecord>>();
  private readonly activeFaults: ActiveFault[] = [];
  private readonly operationLog: MemoryPaymentOperationLogEntry[] = [];
  private counter = 0;

  constructor(options: MemoryPaymentAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.autoIncrementAuthorization = options.autoIncrementAuthorization ?? false;
    this.onExceededHold = options.onExceededHold ?? 'capture_authorized';
    this.shouldFail = options.shouldFail;
    this.requiresAction = options.requiresAction ?? (() => false);
    for (const fault of options.faults ?? []) {
      this.injectFault(fault);
    }
  }

  /** Queues a structured chaos fault to be triggered on matching payment operations. */
  injectFault(fault: MemoryPaymentFault): void {
    this.activeFaults.push({
      ...fault,
      remaining: fault.times ?? 1,
    });
  }

  /** Returns a shallow snapshot of every payment operation handled by this adapter. */
  getOperationLog(): MemoryPaymentOperationLogEntry[] {
    return this.operationLog.map((entry) => ({ ...entry }));
  }

  private consumeFault(
    operation: MemoryPaymentOperation,
    sessionId: string,
    allowedModes?: readonly MemoryPaymentFaultMode[],
  ): ActiveFault | null {
    for (const fault of this.activeFaults) {
      if (fault.remaining <= 0 || fault.operation !== operation) {
        continue;
      }
      if (fault.matchSessionId && fault.matchSessionId !== sessionId) {
        continue;
      }
      if (allowedModes && !allowedModes.includes(fault.mode)) {
        continue;
      }
      fault.remaining -= 1;
      return fault;
    }
    return null;
  }

  private logOperation(entry: MemoryPaymentOperationLogEntry): void {
    this.operationLog.push(entry);
  }

  private nextIntentId(): string {
    this.counter += 1;
    return `pi_mem_${this.counter}`;
  }

  private getTenantBucket(tenantId: string): Map<string, PaymentIntentRecord> {
    let bucket = this.intents.get(tenantId);
    if (!bucket) {
      bucket = new Map<string, PaymentIntentRecord>();
      this.intents.set(tenantId, bucket);
    }
    return bucket;
  }

  private withCustomerAction(
    record: PaymentIntentRecord,
    input: CreatePaymentHoldInput | CapturePaymentInput,
  ): PaymentIntentRecord {
    if (!this.requiresAction(input)) {
      return record;
    }
    this.awaitingAction.set(record.id, {
      status: record.status,
      capturedAmountMinor: record.capturedAmountMinor,
    });
    return {
      ...record,
      status: 'requires_action',
      capturedAmountMinor: 0,
      clientSecret: `${record.id}_secret`,
    };
  }

  /** Simulates the customer passing or failing authentication. */
  completeCustomerAction(
    tenantId: string,
    paymentIntentId: string,
    result: 'succeeded' | 'failed' = 'succeeded',
  ): void {
    const bucket = this.getTenantBucket(tenantId);
    const existing = bucket.get(paymentIntentId);
    const success = this.awaitingAction.get(paymentIntentId);
    if (existing?.status !== 'requires_action' || !success) {
      throw new KinetikError(
        'PAYMENT_NOT_FOUND',
        `Payment intent "${paymentIntentId}" is not waiting for the customer`,
      );
    }
    const { clientSecret: _clientSecret, ...rest } = existing;
    bucket.set(paymentIntentId, {
      ...rest,
      ...(result === 'succeeded' ? success : { status: 'failed' as const }),
      updatedAt: this.now(),
    });
    this.awaitingAction.delete(paymentIntentId);
  }

  private checkFailure(operation: MemoryPaymentOperation, input: unknown): void {
    const reason = this.shouldFail?.(operation, input);
    if (reason) {
      throw new KinetikError('PAYMENT_FAILED', reason, { operation });
    }
  }

  async createHold(input: CreatePaymentHoldInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:createHold:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        this.logOperation({
          operation: 'createHold',
          tenantId: input.tenantId,
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          amountMinor: input.amountMinor,
          paymentIntentId: cached.id,
          replayedFromCache: true,
        });
        return deepClone(cached);
      }
    }

    const preFault = this.consumeFault('createHold', input.sessionId, [
      'indeterminate_before',
      'declined',
    ]);
    if (preFault) {
      this.logOperation({
        operation: 'createHold',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        amountMinor: input.amountMinor,
        replayedFromCache: false,
        faultInjected: preFault.mode,
      });
      throw new KinetikError(
        preFault.mode === 'indeterminate_before' ? 'PAYMENT_INDETERMINATE' : 'PAYMENT_FAILED',
        preFault.message ?? `Simulated ${preFault.mode} on createHold`,
        { operation: 'createHold', faultMode: preFault.mode },
      );
    }

    this.checkFailure('createHold', input);

    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
      throw new KinetikError(
        'PAYMENT_FAILED',
        `Hold amountMinor must be a non-negative integer, received ${input.amountMinor}`,
      );
    }

    const timestamp = this.now();
    const authorized: PaymentIntentRecord = {
      id: this.nextIntentId(),
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      status: 'authorized',
      currency: input.currency,
      authorizedAmountMinor: input.amountMinor,
      capturedAmountMinor: 0,
      refundedAmountMinor: 0,
      paymentMethodId: input.paymentMethodId,
      metadata: input.metadata ? deepClone(input.metadata) : undefined,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const record = this.withCustomerAction(authorized, input);
    this.getTenantBucket(input.tenantId).set(record.id, record);
    if (cacheKey) {
      this.idempotencyCache.set(cacheKey, deepClone(record));
    }
    const postFault = this.consumeFault('createHold', input.sessionId, ['indeterminate_after']);
    this.logOperation({
      operation: 'createHold',
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      idempotencyKey: input.idempotencyKey,
      amountMinor: input.amountMinor,
      paymentIntentId: record.id,
      replayedFromCache: false,
      ...(postFault ? { faultInjected: postFault.mode } : {}),
    });
    if (postFault) {
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        postFault.message ?? 'Simulated timeout after createHold succeeded',
        { operation: 'createHold', faultMode: postFault.mode },
      );
    }
    return deepClone(record);
  }

  async capture(input: CapturePaymentInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:capture:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        this.logOperation({
          operation: 'capture',
          tenantId: input.tenantId,
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          amountMinor: input.amountMinor,
          paymentIntentId: cached.id,
          replayedFromCache: true,
        });
        return deepClone(cached);
      }
    }

    const preFault = this.consumeFault('capture', input.sessionId, [
      'indeterminate_before',
      'declined',
    ]);
    if (preFault) {
      this.logOperation({
        operation: 'capture',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        amountMinor: input.amountMinor,
        paymentIntentId: input.paymentIntentId,
        replayedFromCache: false,
        faultInjected: preFault.mode,
      });
      throw new KinetikError(
        preFault.mode === 'indeterminate_before' ? 'PAYMENT_INDETERMINATE' : 'PAYMENT_FAILED',
        preFault.message ?? `Simulated ${preFault.mode} on capture`,
        { operation: 'capture', faultMode: preFault.mode },
      );
    }

    this.checkFailure('capture', input);

    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
      throw new KinetikError(
        'PAYMENT_FAILED',
        `Capture amountMinor must be a non-negative integer, received ${input.amountMinor}`,
      );
    }

    const bucket = this.getTenantBucket(input.tenantId);
    const timestamp = this.now();

    if (input.paymentIntentId) {
      const existing = bucket.get(input.paymentIntentId);
      if (!existing) {
        throw new KinetikError(
          'PAYMENT_NOT_FOUND',
          `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
        );
      }
      if (existing.status !== 'authorized') {
        throw new KinetikError(
          'PAYMENT_FAILED',
          `Cannot capture payment intent "${existing.id}" in status "${existing.status}"`,
          { paymentIntentId: existing.id, status: existing.status },
        );
      }

      let capturedAmountMinor = input.amountMinor;
      let shortfallMinor: number | undefined;
      let exceededFault: MemoryPaymentFaultMode | undefined;
      if (input.amountMinor > existing.authorizedAmountMinor) {
        const incFault = this.consumeFault('capture', input.sessionId, [
          'increment_unavailable',
          'increment_declined',
          'capture_authorized_shortfall',
        ]);
        if (incFault?.mode === 'increment_unavailable') {
          this.logOperation({
            operation: 'capture',
            tenantId: input.tenantId,
            sessionId: input.sessionId,
            idempotencyKey: input.idempotencyKey,
            amountMinor: input.amountMinor,
            paymentIntentId: existing.id,
            replayedFromCache: false,
            faultInjected: incFault.mode,
          });
          throw new KinetikError(
            'PAYMENT_INCREMENT_UNAVAILABLE',
            incFault.message ?? 'Simulated incremental authorization unavailable',
            { operation: 'capture', faultMode: incFault.mode },
          );
        }
        if (incFault?.mode === 'increment_declined') {
          this.logOperation({
            operation: 'capture',
            tenantId: input.tenantId,
            sessionId: input.sessionId,
            idempotencyKey: input.idempotencyKey,
            amountMinor: input.amountMinor,
            paymentIntentId: existing.id,
            replayedFromCache: false,
            faultInjected: incFault.mode,
          });
          throw new KinetikError(
            'PAYMENT_INCREMENT_DECLINED',
            incFault.message ?? 'Simulated incremental authorization declined',
            { operation: 'capture', faultMode: incFault.mode },
          );
        }
        if (incFault?.mode === 'capture_authorized_shortfall') {
          exceededFault = incFault.mode;
          capturedAmountMinor = existing.authorizedAmountMinor;
          shortfallMinor = input.amountMinor - existing.authorizedAmountMinor;
        } else if (!this.autoIncrementAuthorization) {
          if (this.onExceededHold === 'fail') {
            this.logOperation({
              operation: 'capture',
              tenantId: input.tenantId,
              sessionId: input.sessionId,
              idempotencyKey: input.idempotencyKey,
              amountMinor: input.amountMinor,
              paymentIntentId: existing.id,
              replayedFromCache: false,
            });
            throw new KinetikError(
              'PAYMENT_INCREMENT_UNAVAILABLE',
              `Cannot capture ${input.amountMinor} above authorized hold ${existing.authorizedAmountMinor}; incremental authorization is disabled`,
              {
                operation: 'capture',
                paymentIntentId: existing.id,
                authorizedAmountMinor: existing.authorizedAmountMinor,
                requestedAmountMinor: input.amountMinor,
              },
            );
          }
          capturedAmountMinor = existing.authorizedAmountMinor;
          shortfallMinor = input.amountMinor - existing.authorizedAmountMinor;
        }
      }

      const updated: PaymentIntentRecord = {
        ...existing,
        status: 'captured',
        capturedAmountMinor,
        ...(shortfallMinor !== undefined && shortfallMinor > 0 ? { shortfallMinor } : {}),
        metadata: input.metadata
          ? { ...(existing.metadata ?? {}), ...deepClone(input.metadata) }
          : existing.metadata,
        updatedAt: timestamp,
      };
      bucket.set(updated.id, updated);
      if (cacheKey) {
        this.idempotencyCache.set(cacheKey, deepClone(updated));
      }
      const postFault = this.consumeFault('capture', input.sessionId, ['indeterminate_after']);
      this.logOperation({
        operation: 'capture',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        amountMinor: capturedAmountMinor,
        paymentIntentId: updated.id,
        replayedFromCache: false,
        ...(postFault
          ? { faultInjected: postFault.mode }
          : exceededFault
            ? { faultInjected: exceededFault }
            : {}),
      });
      if (postFault) {
        throw new KinetikError(
          'PAYMENT_INDETERMINATE',
          postFault.message ?? 'Simulated timeout after capture succeeded',
          { operation: 'capture', faultMode: postFault.mode },
        );
      }
      return deepClone(updated);
    }

    if (!input.paymentMethodId) {
      throw new KinetikError(
        'PAYMENT_FAILED',
        'Immediate capture requires paymentMethodId when paymentIntentId is not provided',
      );
    }

    const captured: PaymentIntentRecord = {
      id: this.nextIntentId(),
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      status: 'captured',
      currency: input.currency,
      authorizedAmountMinor: input.amountMinor,
      capturedAmountMinor: input.amountMinor,
      refundedAmountMinor: 0,
      paymentMethodId: input.paymentMethodId,
      metadata: input.metadata ? deepClone(input.metadata) : undefined,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const record = this.withCustomerAction(captured, input);
    bucket.set(record.id, record);
    if (cacheKey) {
      this.idempotencyCache.set(cacheKey, deepClone(record));
    }
    const postFault = this.consumeFault('capture', input.sessionId, ['indeterminate_after']);
    this.logOperation({
      operation: 'capture',
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      idempotencyKey: input.idempotencyKey,
      amountMinor: input.amountMinor,
      paymentIntentId: record.id,
      replayedFromCache: false,
      ...(postFault ? { faultInjected: postFault.mode } : {}),
    });
    if (postFault) {
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        postFault.message ?? 'Simulated timeout after capture succeeded',
        { operation: 'capture', faultMode: postFault.mode },
      );
    }
    return deepClone(record);
  }

  async releaseHold(input: ReleasePaymentHoldInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:releaseHold:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        this.logOperation({
          operation: 'releaseHold',
          tenantId: input.tenantId,
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          paymentIntentId: cached.id,
          replayedFromCache: true,
        });
        return deepClone(cached);
      }
    }

    const preFault = this.consumeFault('releaseHold', input.sessionId, [
      'indeterminate_before',
      'declined',
    ]);
    if (preFault) {
      this.logOperation({
        operation: 'releaseHold',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        paymentIntentId: input.paymentIntentId,
        replayedFromCache: false,
        faultInjected: preFault.mode,
      });
      throw new KinetikError(
        preFault.mode === 'indeterminate_before' ? 'PAYMENT_INDETERMINATE' : 'PAYMENT_FAILED',
        preFault.message ?? `Simulated ${preFault.mode} on releaseHold`,
        { operation: 'releaseHold', faultMode: preFault.mode },
      );
    }

    this.checkFailure('releaseHold', input);

    const bucket = this.getTenantBucket(input.tenantId);
    const existing = bucket.get(input.paymentIntentId);
    if (!existing) {
      throw new KinetikError(
        'PAYMENT_NOT_FOUND',
        `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
      );
    }
    if (existing.status === 'captured') {
      if (cacheKey) {
        this.idempotencyCache.set(cacheKey, deepClone(existing));
      }
      this.logOperation({
        operation: 'releaseHold',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        paymentIntentId: existing.id,
        replayedFromCache: false,
      });
      return deepClone(existing);
    }
    if (!['authorized', 'requires_action', 'failed'].includes(existing.status)) {
      throw new KinetikError(
        'PAYMENT_FAILED',
        `Cannot release payment intent "${existing.id}" in status "${existing.status}"`,
        { paymentIntentId: existing.id, status: existing.status },
      );
    }

    const updated: PaymentIntentRecord = {
      ...existing,
      status: 'released',
      clientSecret: undefined,
      metadata: input.reason
        ? { ...(existing.metadata ?? {}), releaseReason: input.reason }
        : existing.metadata,
      updatedAt: this.now(),
    };
    bucket.set(updated.id, updated);
    this.awaitingAction.delete(updated.id);
    if (cacheKey) {
      this.idempotencyCache.set(cacheKey, deepClone(updated));
    }
    const postFault = this.consumeFault('releaseHold', input.sessionId, ['indeterminate_after']);
    this.logOperation({
      operation: 'releaseHold',
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      idempotencyKey: input.idempotencyKey,
      paymentIntentId: updated.id,
      replayedFromCache: false,
      ...(postFault ? { faultInjected: postFault.mode } : {}),
    });
    if (postFault) {
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        postFault.message ?? 'Simulated timeout after releaseHold succeeded',
        { operation: 'releaseHold', faultMode: postFault.mode },
      );
    }
    return deepClone(updated);
  }

  async refund(input: RefundPaymentInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:refund:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        this.logOperation({
          operation: 'refund',
          tenantId: input.tenantId,
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          amountMinor: input.amountMinor,
          paymentIntentId: cached.id,
          replayedFromCache: true,
        });
        return deepClone(cached);
      }
    }

    const preFault = this.consumeFault('refund', input.sessionId, [
      'indeterminate_before',
      'declined',
    ]);
    if (preFault) {
      this.logOperation({
        operation: 'refund',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        amountMinor: input.amountMinor,
        paymentIntentId: input.paymentIntentId,
        replayedFromCache: false,
        faultInjected: preFault.mode,
      });
      throw new KinetikError(
        preFault.mode === 'indeterminate_before' ? 'PAYMENT_INDETERMINATE' : 'PAYMENT_FAILED',
        preFault.message ?? `Simulated ${preFault.mode} on refund`,
        { operation: 'refund', faultMode: preFault.mode },
      );
    }

    this.checkFailure('refund', input);

    const bucket = this.getTenantBucket(input.tenantId);
    const existing = bucket.get(input.paymentIntentId);
    if (!existing) {
      throw new KinetikError(
        'PAYMENT_NOT_FOUND',
        `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
      );
    }
    if (existing.status !== 'captured' && existing.status !== 'refunded') {
      throw new KinetikError(
        'PAYMENT_FAILED',
        `Cannot refund payment intent "${existing.id}" in status "${existing.status}"`,
        { paymentIntentId: existing.id, status: existing.status },
      );
    }

    const refundable = existing.capturedAmountMinor - existing.refundedAmountMinor;
    const refundAmount = input.amountMinor ?? refundable;
    if (!Number.isInteger(refundAmount) || refundAmount <= 0 || refundAmount > refundable) {
      throw new KinetikError(
        'PAYMENT_FAILED',
        `Refund amount (${refundAmount}) must be an integer between 1 and ${refundable}`,
        { paymentIntentId: existing.id, refundable },
      );
    }

    const totalRefunded = existing.refundedAmountMinor + refundAmount;
    const updated: PaymentIntentRecord = {
      ...existing,
      status: totalRefunded >= existing.capturedAmountMinor ? 'refunded' : 'captured',
      refundedAmountMinor: totalRefunded,
      metadata: input.reason
        ? { ...(existing.metadata ?? {}), refundReason: input.reason }
        : existing.metadata,
      updatedAt: this.now(),
    };

    bucket.set(updated.id, updated);
    if (cacheKey) {
      this.idempotencyCache.set(cacheKey, deepClone(updated));
    }
    const postFault = this.consumeFault('refund', input.sessionId, ['indeterminate_after']);
    this.logOperation({
      operation: 'refund',
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      idempotencyKey: input.idempotencyKey,
      amountMinor: refundAmount,
      paymentIntentId: updated.id,
      replayedFromCache: false,
      ...(postFault ? { faultInjected: postFault.mode } : {}),
    });
    if (postFault) {
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        postFault.message ?? 'Simulated timeout after refund succeeded',
        { operation: 'refund', faultMode: postFault.mode },
      );
    }
    return deepClone(updated);
  }

  async getPaymentIntent(
    tenantId: string,
    paymentIntentId: string,
  ): Promise<PaymentIntentRecord | null> {
    const found = this.intents.get(tenantId)?.get(paymentIntentId);
    return found ? deepClone(found) : null;
  }

  async ensureCustomer(input: EnsurePaymentCustomerInput): Promise<PaymentCustomerRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:ensureCustomer:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.customerIdempotencyCache.get(cacheKey);
      if (cached) {
        return deepClone(cached);
      }
    }

    const customerKey = `${input.tenantId}\0${input.customerId}`;
    let record = this.customers.get(customerKey);
    if (!record) {
      let paymentCustomerId = `cus_mem_${input.tenantId}_${input.customerId}`;
      if (this.usedCustomerIds.has(paymentCustomerId)) {
        this.counter += 1;
        paymentCustomerId = `${paymentCustomerId}_${this.counter}`;
      }
      this.usedCustomerIds.add(paymentCustomerId);
      record = {
        provider: 'memory',
        paymentCustomerId,
      };
      this.customers.set(customerKey, record);
    }

    if (cacheKey) {
      this.customerIdempotencyCache.set(cacheKey, deepClone(record));
    }
    return deepClone(record);
  }

  listIntents(tenantId: string): PaymentIntentRecord[] {
    const bucket = this.intents.get(tenantId);
    if (!bucket) {
      return [];
    }
    return Array.from(bucket.values()).map((item) => deepClone(item));
  }

  clear(): void {
    this.intents.clear();
    this.awaitingAction.clear();
    this.idempotencyCache.clear();
    this.customers.clear();
    this.customerIdempotencyCache.clear();
    this.usedCustomerIds.clear();
    this.counter = 0;
  }
}
