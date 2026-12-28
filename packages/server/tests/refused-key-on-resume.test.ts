import { KinetikError, type PaymentAdapter, type WorkflowEffect } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const CARD = { paymentMethodId: 'pm_1' };
const HOLD: WorkflowEffect = { type: 'CREATE_PAYMENT_HOLD' };

type Operation = 'createHold' | 'capture' | 'refund';

/** `refusal` is what the provider answers before it looks at any request, e.g. for a revoked key. */
async function setupRefusals(effects: WorkflowEffect[]) {
  const provider: { refusal?: KinetikError; keys: (string | undefined)[] } = { keys: [] };
  const t = await setup({
    effects,
    wrapPayments: (payments) => {
      const guard = <K extends Operation>(operation: K) => {
        const real = payments[operation].bind(payments) as (input: unknown) => Promise<unknown>;
        payments[operation] = (async (input: { idempotencyKey?: string }) => {
          provider.keys.push(input.idempotencyKey);
          if (provider.refusal) {
            throw provider.refusal;
          }
          return real(input);
        }) as PaymentAdapter[K] as never;
      };
      guard('createHold');
      guard('capture');
      guard('refund');
      return payments;
    },
  });
  return { ...t, provider };
}

const refusedKey = () =>
  new KinetikError('PAYMENT_CONFIGURATION_ERROR', 'Payment provider authentication failed', {
    statusCode: 401,
  });

describe('a provider that refuses the API key (rideshare-test-7 #170)', () => {
  it.each([
    ['hold', [HOLD], 'createHold', 1],
    ['direct charge', [{ type: 'CAPTURE_PAYMENT' }], 'capture', 1],
    ['capture', [HOLD, { type: 'CAPTURE_PAYMENT' }], 'capture', 1],
  ] as const)(
    'does not forget a %s whose outcome is unknown',
    async (_name, effects, operation, intents) => {
      const t = await setupRefusals([...effects]);
      t.payments.injectFault({ operation, mode: 'indeterminate_after' });
      const { id } = await t.session();
      expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
      const key = t.provider.keys.at(-1);

      t.provider.refusal = refusedKey();
      for (let i = 0; i < 2; i += 1) {
        const refused = await t.send(id, 'PAY', CARD);
        expect(refused.status).toBe(503);
        expect(refused.body.error.code).toBe('PAYMENT_INDETERMINATE');
        expect(JSON.stringify(refused.body)).not.toContain('authentication');
      }

      t.provider.refusal = undefined;
      expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
      expect(t.provider.keys.at(-1)).toBe(key);
      expect(t.payments.listIntents(TENANT)).toHaveLength(intents);
    },
  );

  it('does not send a refund with an unknown outcome under a new key', async () => {
    const t = await setupRefusals([
      { type: 'CAPTURE_PAYMENT' },
      { type: 'REFUND_PAYMENT', params: { amountMinor: 100 } },
    ]);
    t.payments.injectFault({ operation: 'refund', mode: 'indeterminate_after' });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    t.provider.refusal = refusedKey();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    t.provider.refusal = undefined;
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(t.payments.listIntents(TENANT)[0]?.refundedAmountMinor).toBe(100);
  });

  it('forgets a first attempt, which cannot have paid anything', async () => {
    const t = await setupRefusals([HOLD]);
    t.provider.refusal = refusedKey();
    const { id } = await t.session();
    const refused = await t.send(id, 'PAY', CARD);
    expect(refused.status).toBe(502);
    expect(refused.body.error.code).toBe('PAYMENT_CONFIGURATION_ERROR');
    expect((await t.storage.getSessionById(TENANT, id))?.pendingTransition).toBeUndefined();
  });

  it('still forgets a resumed hold whose parameters the provider rejects', async () => {
    const t = await setupRefusals([HOLD]);
    t.payments.injectFault({ operation: 'createHold', mode: 'indeterminate_before' });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    t.provider.refusal = new KinetikError('PAYMENT_CONFIGURATION_ERROR', 'Not eligible', {
      statusCode: 400,
    });
    expect((await t.send(id, 'PAY', CARD)).status).toBe(502);
    expect((await t.storage.getSessionById(TENANT, id))?.pendingTransition).toBeUndefined();
  });
});
