import type { CheckoutWorkflow } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup, workflow } from './harness';

/** Published as "version 1" again, with another first state, no PAY event, and no payment. */
const { Cart, ...others } = workflow('checkout', []).states;
const REPLACEMENT: CheckoutWorkflow = {
  ...workflow('checkout', []),
  initialState: 'Basket',
  states: {
    ...others,
    Basket: {
      ...(Cart as NonNullable<typeof Cart>),
      id: 'Basket',
      uiStepSchema: { stepType: 'collect_inputs' },
      transitions: [
        { event: 'ORDER', target: 'Paid', allowedActors: ['customer'] },
        { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer'] },
      ],
    },
  },
};

type Described = { availableTransitions: { event: string }[]; currentStep: { stepType: string } };

describe('workflow versions', () => {
  it('finishes a checkout on the version it started with', async () => {
    const t = await setup();
    const { id } = await t.session();
    const published = await t.call('admin', 'POST', '/v1/admin/workflows', {
      ...REPLACEMENT,
      allowAutoIncrement: true,
    });
    expect(published.body.data).toMatchObject({ workflow: { version: 2 } });

    const before = (await t.get(id)).body.data as unknown as Described;
    expect(before.currentStep.stepType).toBe('payment_authorization');
    expect(before.availableTransitions.map((item) => item.event)).toEqual(['PAY', 'CANCEL']);
    const paid = await t.send(id, 'PAY', { paymentMethodId: 'pm_1' });
    expect(paid.body.data.session).toMatchObject({ currentState: 'Paid', workflowVersion: 1 });
    expect(t.captured()).toBe(1);

    const later = await t.session();
    expect(later).toMatchObject({ currentState: 'Basket', workflowVersion: 2 });
    expect((await t.send(later.id, 'ORDER')).status).toBe(200);
  });

  it('finishes a 3-D Secure payment on the version it started with', async () => {
    const t = await setup({ requiresAction: () => true });
    const { id } = await t.session();
    const waiting = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' });
    await t.storage.saveWorkflow(TENANT, REPLACEMENT, { allowAutoIncrement: true });

    // Another card is still accepted, because the old version allows PAY.
    const retried = await t.send(id, 'PAY', { paymentMethodId: 'pm_other' });
    expect(retried.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');
    const intentId = retried.body.error.details?.paymentIntentId as string;
    expect(intentId).not.toBe(waiting.body.error.details?.paymentIntentId);
    t.payments.completeCustomerAction(TENANT, intentId);
    const confirmed = await t.confirm(id);
    expect(confirmed.body.data.session.currentState).toBe('Paid');
    expect((confirmed.body.data as unknown as Described).currentStep.stepType).toBe('receipt');
  });

  it('continues sessions whose version was never kept on the current one', async () => {
    const t = await setup();
    const { id } = await t.session();
    const stored = await t.storage.getSessionById(TENANT, id);
    await t.storage.saveSession(TENANT, {
      ...(stored as typeof stored & object),
      workflowVersion: 99,
    });
    expect((await t.send(id, 'PAY', { paymentMethodId: 'pm_1' })).status).toBe(200);
  });
});
