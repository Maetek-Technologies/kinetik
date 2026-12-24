import { KinetikError } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { MemoryPaymentAdapter } from '../src';

describe('MemoryPaymentAdapter chaos fault injection', () => {
  it('simulates indeterminate_before, indeterminate_after with idempotent replay, and declined', async () => {
    const payments = new MemoryPaymentAdapter({
      now: () => '2026-12-24T12:00:00.000Z',
      faults: [
        { operation: 'createHold', mode: 'indeterminate_before', times: 1 },
        { operation: 'createHold', mode: 'indeterminate_after', times: 1 },
        { operation: 'createHold', mode: 'declined', times: 1, matchSessionId: 'sess_declined' },
      ],
    });

    // 1. indeterminate_before -> nothing created
    await expect(
      payments.createHold({
        tenantId: 't1',
        sessionId: 'sess_1',
        amountMinor: 1000,
        currency: 'USD',
        paymentMethodId: 'pm_1',
        idempotencyKey: 'k_hold_1',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(payments.listIntents('t1')).toHaveLength(0);

    // 2. indeterminate_after -> intent IS created & cached, then throws indeterminate
    await expect(
      payments.createHold({
        tenantId: 't1',
        sessionId: 'sess_1',
        amountMinor: 1000,
        currency: 'USD',
        paymentMethodId: 'pm_1',
        idempotencyKey: 'k_hold_1',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(payments.listIntents('t1')).toHaveLength(1);

    // Retry with same idempotency key succeeds from cache (single intent!)
    const replayed = await payments.createHold({
      tenantId: 't1',
      sessionId: 'sess_1',
      amountMinor: 1000,
      currency: 'USD',
      paymentMethodId: 'pm_1',
      idempotencyKey: 'k_hold_1',
    });
    expect(replayed.status).toBe('authorized');
    expect(payments.listIntents('t1')).toHaveLength(1);

    // 3. declined fault only hits matching sessionId
    await expect(
      payments.createHold({
        tenantId: 't1',
        sessionId: 'sess_declined',
        amountMinor: 1000,
        currency: 'USD',
        paymentMethodId: 'pm_1',
        idempotencyKey: 'k_hold_2',
      }),
    ).rejects.toBeInstanceOf(KinetikError);

    const log = payments.getOperationLog();
    expect(log.some((entry) => entry.faultInjected === 'indeterminate_before')).toBe(true);
    expect(log.some((entry) => entry.faultInjected === 'indeterminate_after')).toBe(true);
    expect(log.some((entry) => entry.replayedFromCache === true)).toBe(true);
    expect(log.some((entry) => entry.faultInjected === 'declined')).toBe(true);
  });

  it('simulates increment_unavailable, increment_declined, and capture_authorized_shortfall', async () => {
    const payments = new MemoryPaymentAdapter({
      now: () => '2026-12-24T12:00:00.000Z',
    });

    const hold = await payments.createHold({
      tenantId: 't1',
      sessionId: 'sess_inc',
      amountMinor: 1000,
      currency: 'USD',
      paymentMethodId: 'pm_1',
      idempotencyKey: 'h1',
    });

    payments.injectFault({ operation: 'capture', mode: 'increment_unavailable', times: 1 });
    await expect(
      payments.capture({
        tenantId: 't1',
        sessionId: 'sess_inc',
        paymentIntentId: hold.id,
        amountMinor: 1500,
        currency: 'USD',
        idempotencyKey: 'c1',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INCREMENT_UNAVAILABLE' });

    payments.injectFault({ operation: 'capture', mode: 'increment_declined', times: 1 });
    await expect(
      payments.capture({
        tenantId: 't1',
        sessionId: 'sess_inc',
        paymentIntentId: hold.id,
        amountMinor: 1500,
        currency: 'USD',
        idempotencyKey: 'c2',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INCREMENT_DECLINED' });

    payments.injectFault({ operation: 'capture', mode: 'capture_authorized_shortfall', times: 1 });
    const captured = await payments.capture({
      tenantId: 't1',
      sessionId: 'sess_inc',
      paymentIntentId: hold.id,
      amountMinor: 1500,
      currency: 'USD',
      idempotencyKey: 'c3',
    });
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(1000);
    expect(captured.shortfallMinor).toBe(500);
  });
});
