import { describe, expect, it } from 'vitest';
import { StripePaymentAdapter } from '../src/index';

const testKey = process.env.STRIPE_TEST_SECRET_KEY;
const hasTestKey = Boolean(testKey?.startsWith('sk_test_'));

describe.skipIf(!hasTestKey)('StripePaymentAdapter live test-mode verification', () => {
  it('increments and captures above the hold using pm_card_debit_incrementalAuthAuthorized', async () => {
    const adapter = new StripePaymentAdapter({
      apiKey: testKey as string,
      autoIncrementAuthorization: true,
      onExceededHold: 'fail',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_live_test',
      sessionId: `sess_inc_${Date.now()}`,
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized',
    });
    expect(hold.status).toBe('authorized');

    const captured = await adapter.capture({
      tenantId: 'tnt_live_test',
      sessionId: hold.sessionId,
      paymentIntentId: hold.id,
      amountMinor: 3000,
      currency: 'USD',
    });
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(3000);
    expect(captured.shortfallMinor).toBeUndefined();
  });

  it('falls back to authorized hold capture with shortfallMinor using pm_card_credit_disableEnterpriseCardFeatures', async () => {
    const adapter = new StripePaymentAdapter({
      apiKey: testKey as string,
      autoIncrementAuthorization: true,
      onExceededHold: 'capture_authorized',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_live_test',
      sessionId: `sess_fallback_${Date.now()}`,
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card_credit_disableEnterpriseCardFeatures',
    });
    expect(hold.status).toBe('authorized');

    const captured = await adapter.capture({
      tenantId: 'tnt_live_test',
      sessionId: hold.sessionId,
      paymentIntentId: hold.id,
      amountMinor: 3000,
      currency: 'USD',
    });
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(2000);
    expect(captured.shortfallMinor).toBe(1000);
  });

  it('charges two installments of one session with different cards', async () => {
    const adapter = new StripePaymentAdapter({ apiKey: testKey as string });
    const sessionId = `sess_installments_${Date.now()}`;
    const charge = (installment: string, paymentMethodId: string, amountMinor: number) =>
      adapter.capture({
        tenantId: 'tnt_live_test',
        sessionId,
        amountMinor,
        currency: 'USD',
        paymentMethodId,
        idempotencyKey: `${sessionId}:${installment}`,
        metadata: { installment },
      });

    const deposit = await charge('deposit', 'pm_card_visa', 1001);
    const balance = await charge('balance', 'pm_card_mastercard', 1000);
    expect((await charge('balance', 'pm_card_mastercard', 1000)).id).toBe(balance.id);
    expect(balance.id).not.toBe(deposit.id);
    expect([deposit.capturedAmountMinor, balance.capturedAmountMinor]).toEqual([1001, 1000]);
  });
});
