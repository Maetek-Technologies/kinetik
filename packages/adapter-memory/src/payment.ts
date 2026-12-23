import {
  type CapturePaymentInput,
  type CreatePaymentHoldInput,
  KinetixError,
  type PaymentAdapter,
  type PaymentIntentRecord,
  type RefundPaymentInput,
  type ReleasePaymentHoldInput,
} from '@maetek/kinetik-core';
import { deepClone } from './clone';

export type MemoryPaymentOperation = 'createHold' | 'capture' | 'releaseHold' | 'refund';

export interface MemoryPaymentAdapterOptions {
  now?: () => string;
  shouldFail?: (operation: MemoryPaymentOperation, input: unknown) => string | null;
  /** Simulates cards that need 3-D Secure. Finish the payment with completeCustomerAction(). */
  requiresAction?: (input: CreatePaymentHoldInput | CapturePaymentInput) => boolean;
}

export class MemoryPaymentAdapter implements PaymentAdapter {
  private readonly now: () => string;
  private readonly shouldFail?: (
    operation: MemoryPaymentOperation,
    input: unknown,
  ) => string | null;
  private readonly intents = new Map<string, Map<string, PaymentIntentRecord>>();
  private readonly idempotencyCache = new Map<string, PaymentIntentRecord>();
  private readonly requiresAction: NonNullable<MemoryPaymentAdapterOptions['requiresAction']>;
  /** What each payment waiting for the customer becomes once they authenticate. */
  private readonly awaitingAction = new Map<string, Partial<PaymentIntentRecord>>();
  private counter = 0;

  constructor(options: MemoryPaymentAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.shouldFail = options.shouldFail;
    this.requiresAction = options.requiresAction ?? (() => false);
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
      throw new KinetixError(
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
      throw new KinetixError('PAYMENT_FAILED', reason, { operation });
    }
  }

  async createHold(input: CreatePaymentHoldInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:createHold:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        return deepClone(cached);
      }
    }

    this.checkFailure('createHold', input);

    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
      throw new KinetixError(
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
    return deepClone(record);
  }

  async capture(input: CapturePaymentInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:capture:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        return deepClone(cached);
      }
    }

    this.checkFailure('capture', input);

    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
      throw new KinetixError(
        'PAYMENT_FAILED',
        `Capture amountMinor must be a non-negative integer, received ${input.amountMinor}`,
      );
    }

    const bucket = this.getTenantBucket(input.tenantId);
    const timestamp = this.now();

    if (input.paymentIntentId) {
      const existing = bucket.get(input.paymentIntentId);
      if (!existing) {
        throw new KinetixError(
          'PAYMENT_NOT_FOUND',
          `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
        );
      }
      if (existing.status !== 'authorized') {
        throw new KinetixError(
          'PAYMENT_FAILED',
          `Cannot capture payment intent "${existing.id}" in status "${existing.status}"`,
          { paymentIntentId: existing.id, status: existing.status },
        );
      }

      const updated: PaymentIntentRecord = {
        ...existing,
        status: 'captured',
        capturedAmountMinor: input.amountMinor,
        metadata: input.metadata
          ? { ...(existing.metadata ?? {}), ...deepClone(input.metadata) }
          : existing.metadata,
        updatedAt: timestamp,
      };
      bucket.set(updated.id, updated);
      if (cacheKey) {
        this.idempotencyCache.set(cacheKey, deepClone(updated));
      }
      return deepClone(updated);
    }

    if (!input.paymentMethodId) {
      throw new KinetixError(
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
    return deepClone(record);
  }

  async releaseHold(input: ReleasePaymentHoldInput): Promise<PaymentIntentRecord> {
    const cacheKey = input.idempotencyKey
      ? `${input.tenantId}:releaseHold:${input.idempotencyKey}`
      : null;
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached) {
        return deepClone(cached);
      }
    }

    this.checkFailure('releaseHold', input);

    const bucket = this.getTenantBucket(input.tenantId);
    const existing = bucket.get(input.paymentIntentId);
    if (!existing) {
      throw new KinetixError(
        'PAYMENT_NOT_FOUND',
        `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
      );
    }
    if (!['authorized', 'requires_action', 'failed'].includes(existing.status)) {
      throw new KinetixError(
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
    if (cacheKey) {
      this.idempotencyCache.set(cacheKey, deepClone(updated));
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
        return deepClone(cached);
      }
    }

    this.checkFailure('refund', input);

    const bucket = this.getTenantBucket(input.tenantId);
    const existing = bucket.get(input.paymentIntentId);
    if (!existing) {
      throw new KinetixError(
        'PAYMENT_NOT_FOUND',
        `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
      );
    }
    if (existing.status !== 'captured' && existing.status !== 'refunded') {
      throw new KinetixError(
        'PAYMENT_FAILED',
        `Cannot refund payment intent "${existing.id}" in status "${existing.status}"`,
        { paymentIntentId: existing.id, status: existing.status },
      );
    }

    const refundable = existing.capturedAmountMinor - existing.refundedAmountMinor;
    const refundAmount = input.amountMinor ?? refundable;
    if (!Number.isInteger(refundAmount) || refundAmount <= 0 || refundAmount > refundable) {
      throw new KinetixError(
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
    return deepClone(updated);
  }

  async getPaymentIntent(
    tenantId: string,
    paymentIntentId: string,
  ): Promise<PaymentIntentRecord | null> {
    const found = this.intents.get(tenantId)?.get(paymentIntentId);
    return found ? deepClone(found) : null;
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
    this.counter = 0;
  }
}
