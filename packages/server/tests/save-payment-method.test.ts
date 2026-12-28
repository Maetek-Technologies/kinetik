import type { CreatePaymentHoldInput, WorkflowEffect } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup, workflow } from './harness';

const CARD = { paymentMethodId: 'pm_1' };

async function setupHolds(effects: WorkflowEffect[]) {
  const holds: CreatePaymentHoldInput[] = [];
  const t = await setup({
    effects,
    wrapPayments: (payments) => {
      const createHold = payments.createHold.bind(payments);
      payments.createHold = async (input) => {
        holds.push(input);
        return createHold(input);
      };
      return payments;
    },
  });
  return { ...t, holds };
}

const SHORTFALL: WorkflowEffect = {
  type: 'COLLECT_PAYMENT_SHORTFALL',
  params: { onFailure: 'record_shortfall' },
};

describe('saving the payment method with a hold', () => {
  it.each<[string, Record<string, unknown> | undefined, WorkflowEffect[], boolean]>([
    ['saves it when the workflow collects shortfalls', undefined, [SHORTFALL], true],
    ['does not save it when nothing charges it later', undefined, [], false],
    ['can be switched off', { savePaymentMethod: false }, [SHORTFALL], false],
    ['can be switched on', { savePaymentMethod: true }, [], true],
    [
      'does not save it without a payment customer',
      { autoProvisionCustomer: false, savePaymentMethod: true },
      [SHORTFALL],
      false,
    ],
  ])('%s', async (_name, params, others, saved) => {
    const t = await setupHolds([
      { type: 'CREATE_PAYMENT_HOLD', ...(params ? { params } : {}) },
      ...others,
    ]);
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(t.holds).toHaveLength(1);
    expect(t.holds[0]?.savePaymentMethod === true).toBe(saved);
  });

  it('finds the shortfall effect in any state, on the version the session is pinned to', async () => {
    const t = await setupHolds([{ type: 'CREATE_PAYMENT_HOLD' }]);
    const pinned = await t.session();

    const next = workflow('checkout', [{ type: 'CREATE_PAYMENT_HOLD' }]);
    const paid = next.states.Paid;
    if (!paid) {
      throw new Error('The harness workflow has no Paid state');
    }
    await t.storage.saveWorkflow(TENANT, {
      ...next,
      version: 2,
      states: { ...next.states, Paid: { ...paid, onExitEffects: [SHORTFALL] } },
    });
    const latest = await t.session();

    expect((await t.send(pinned.id, 'PAY', CARD)).status).toBe(200);
    expect((await t.send(latest.id, 'PAY', CARD)).status).toBe(200);
    expect(t.holds.map((hold) => hold.savePaymentMethod === true)).toEqual([false, true]);
  });
});
