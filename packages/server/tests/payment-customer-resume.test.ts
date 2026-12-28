import {
  type CapturePaymentInput,
  type CreatePaymentHoldInput,
  type Customer,
  KinetikError,
  type WorkflowEffect,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const CARD = { paymentMethodId: 'pm_1' };
const JOURNAL_KEY = '__kinetikPaymentCustomer';
const HOLD: WorkflowEffect = { type: 'CREATE_PAYMENT_HOLD' };
const COLLECT: WorkflowEffect[] = [
  HOLD,
  { type: 'CAPTURE_PAYMENT' },
  { type: 'COLLECT_PAYMENT_SHORTFALL' },
];

async function setupPayments(effects: WorkflowEffect[]) {
  const holds: CreatePaymentHoldInput[] = [];
  const captures: CapturePaymentInput[] = [];
  const provider: { refusesCustomers: boolean; ensured: number } = {
    refusesCustomers: false,
    ensured: 0,
  };
  const t = await setup({
    effects,
    wrapPayments: (payments) => {
      const createHold = payments.createHold.bind(payments);
      const capture = payments.capture.bind(payments);
      const ensureCustomer = payments.ensureCustomer.bind(payments);
      payments.createHold = async (input) => {
        holds.push(input);
        return createHold(input);
      };
      payments.capture = async (input) => {
        captures.push(input);
        return capture(input);
      };
      payments.ensureCustomer = async (input) => {
        provider.ensured += 1;
        if (provider.refusesCustomers) {
          throw new KinetikError('PAYMENT_FAILED', 'Payment could not be processed');
        }
        return ensureCustomer(input);
      };
      return payments;
    },
  });
  const linkCustomer = async (paymentCustomers: Record<string, string>) => {
    const timestamp = '2026-12-22T08:00:00Z';
    const base: Customer = {
      id: 'alice',
      tenantId: TENANT,
      status: 'active',
      profile: {},
      identities: [],
      attributes: {},
      paymentCustomers: {},
      savedAddresses: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const stored = await t.storage.getCustomerById(TENANT, 'alice');
    await t.storage.saveCustomer(TENANT, { ...(stored ?? base), paymentCustomers });
  };
  return { ...t, holds, captures, provider, linkCustomer };
}

describe('the payment customer of a resumed payment', () => {
  it('stays "none" when a customer is linked between two attempts', async () => {
    const t = await setupPayments([{ ...HOLD, params: { autoProvisionCustomer: false } }]);
    t.payments.injectFault({ operation: 'createHold', mode: 'indeterminate_after' });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);

    await t.linkCustomer({ memory: 'cus_late' });
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(t.holds).toHaveLength(2);
    expect(t.holds[1]).toEqual(t.holds[0]);
    expect(t.holds[1]).not.toHaveProperty('paymentCustomerId');
  });

  it('is not provisioned again for a hold with an unknown outcome', async () => {
    const t = await setupPayments([HOLD]);
    t.payments.injectFault({ operation: 'createHold', mode: 'indeterminate_after' });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);

    await t.linkCustomer({});
    t.provider.refusesCustomers = true;
    const resumed = await t.send(id, 'PAY', CARD);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.session.context).not.toHaveProperty(JOURNAL_KEY);
    expect(t.provider.ensured).toBe(1);
    expect(t.holds[1]).toEqual(t.holds[0]);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('is not provisioned again for a shortfall with an unknown outcome', async () => {
    const t = await setupPayments(COLLECT);
    const { id } = await t.session();
    const capture = t.payments.capture;
    let lost = false;
    t.payments.capture = async (input) => {
      if (input.paymentIntentId) {
        // The final fare is 500 above the hold.
        return capture({ ...input, amountMinor: input.amountMinor + 500 });
      }
      if (!lost) {
        lost = true;
        t.payments.injectFault({ operation: 'capture', mode: 'indeterminate_after' });
      }
      return capture(input);
    };
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    const intents = t.payments.listIntents(TENANT).length;
    expect(intents).toBe(2);

    await t.linkCustomer({});
    t.provider.refusesCustomers = true;
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    const shortfalls = t.captures.filter((input) => !input.paymentIntentId);
    expect(shortfalls).toHaveLength(2);
    expect(shortfalls[1]).toEqual(shortfalls[0]);
    expect(t.payments.listIntents(TENANT)).toHaveLength(intents);
  });

  it.each([
    ['a hold', [HOLD], 'createHold'],
    ['a direct charge', [{ type: 'CAPTURE_PAYMENT' }], 'capture'],
  ] as const)(
    'never reports %s journaled before the upgrade as failed when provisioning fails',
    async (_name, effects, operation) => {
      const t = await setupPayments([...effects]);
      t.payments.injectFault({ operation, mode: 'indeterminate_after' });
      const { id } = await t.session();
      expect((await t.send(id, 'PAY', CARD)).status).toBe(503);

      const stored = await t.storage.getSessionById(TENANT, id);
      if (!stored?.pendingTransition) {
        throw new Error('The transition is not pending');
      }
      const { [JOURNAL_KEY]: _journaled, ...context } = stored.pendingTransition.outcome.context;
      const revision = stored.revision ?? 0;
      await t.storage.compareAndSaveSession(
        TENANT,
        {
          ...stored,
          revision: revision + 1,
          pendingTransition: {
            ...stored.pendingTransition,
            outcome: { ...stored.pendingTransition.outcome, context },
          },
        },
        revision,
      );
      await t.linkCustomer({});
      t.provider.refusesCustomers = true;
      const refused = await t.send(id, 'PAY', CARD);
      expect(refused.status).toBe(503);
      expect(refused.body.error.code).toBe('PAYMENT_INDETERMINATE');

      t.provider.refusesCustomers = false;
      expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
      expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    },
  );

  it('forgets a first attempt that failed before anything was charged', async () => {
    const t = await setupPayments([HOLD]);
    t.provider.refusesCustomers = true;
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(402);
    expect((await t.storage.getSessionById(TENANT, id))?.pendingTransition).toBeUndefined();
    expect(t.holds).toHaveLength(0);

    t.provider.refusesCustomers = false;
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
  });

  it('cannot be chosen by the caller', async () => {
    const t = await setupPayments([HOLD]);
    const { id } = await t.session();
    const forged = {
      key: `${id}:1:a1:CREATE_PAYMENT_HOLD:0`,
      paymentCustomerId: 'cus_of_bob',
    };
    const paid = await t.send(id, 'PAY', { ...CARD, [JOURNAL_KEY]: forged });
    expect(paid.status).toBe(200);
    expect(t.holds[0]?.idempotencyKey).toBe(forged.key);
    expect(t.holds[0]?.paymentCustomerId).toBe('cus_mem_tnt_1_alice');
    expect(paid.body.data.session.context).not.toHaveProperty(JOURNAL_KEY);
  });
});
