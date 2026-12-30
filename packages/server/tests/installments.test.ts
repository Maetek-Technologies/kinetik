import type { MemoryPaymentAdapter } from '@maetek/kinetik-adapter-memory';
import {
  KinetikError,
  type SessionPaymentEntry,
  type WorkflowEffect,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const TOTAL = 86421;
const DEPOSIT = 43211;
const BALANCE = 43210;
const CARD = { paymentMethodId: 'pm_1' };
const SECOND_CARD = { paymentMethodId: 'pm_2' };
const CARD_3DS = { paymentMethodId: 'pm_3ds' };

function bookingWorkflow() {
  const state = (id: string, stepType: string, rest: Record<string, unknown> = {}) => ({
    id,
    label: id,
    uiStepSchema: { stepType },
    ...rest,
  });
  const collect = (params: Record<string, unknown>): WorkflowEffect[] => [
    { type: 'COLLECT_INSTALLMENT', params },
  ];
  const cancel = {
    event: 'CANCEL',
    target: 'Cancelled',
    allowedActors: ['customer', 'system'],
    effects: [{ type: 'RELEASE_INVENTORY' }],
  };
  const refund = {
    allowedActors: ['admin'],
    payloadSchema: {
      type: 'object',
      properties: { refundAmountMinor: { type: 'integer', minimum: 1 } },
    },
    effects: [{ type: 'REFUND_PAYMENT' }],
  };
  return validateWorkflow({
    id: 'booking',
    tenantId: TENANT,
    name: 'Booking',
    version: 1,
    initialState: 'Review',
    states: {
      Review: state('Review', 'payment_authorization', {
        onEnterEffects: [{ type: 'RESERVE_INVENTORY' }],
        transitions: [
          {
            event: 'PAY_DEPOSIT',
            target: 'DepositPaid',
            allowedActors: ['customer'],
            effects: collect({ installment: 'deposit', percent: 50 }),
          },
          {
            event: 'PAY_FULL',
            target: 'PaidInFull',
            allowedActors: ['customer'],
            effects: collect({ installment: 'full', remainder: true }),
          },
          cancel,
        ],
      }),
      DepositPaid: state('DepositPaid', 'payment_authorization', {
        timeout: { afterSeconds: 86400, event: 'CANCEL' },
        transitions: [
          {
            event: 'PAY_BALANCE',
            target: 'PaidInFull',
            allowedActors: ['customer'],
            effects: collect({ installment: 'balance', remainder: true }),
          },
          {
            event: 'PAY_DEPOSIT',
            target: 'DepositPaid',
            allowedActors: ['customer'],
            effects: collect({ installment: 'deposit', percent: 50 }),
          },
          { ...refund, event: 'GOODWILL', target: 'DepositPaid' },
          cancel,
        ],
      }),
      PaidInFull: state('PaidInFull', 'receipt', {
        terminal: true,
        transitions: [{ ...refund, event: 'REFUND', target: 'Refunded' }],
      }),
      Refunded: state('Refunded', 'receipt', { terminal: true }),
      Cancelled: state('Cancelled', 'cancelled', { terminal: true }),
    },
  });
}

async function setupBooking(options: Parameters<typeof setup>[0] = {}) {
  const t = await setup({
    requiresAction: (input) => input.paymentMethodId === 'pm_3ds',
    wrapPayments: (payments) =>
      Object.assign(payments, {
        parseWebhook: (request: { body: string }) => JSON.parse(request.body),
      }),
    ...options,
  });
  await t.storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'stay',
      tenantId: TENANT,
      name: 'Stay',
      version: 1,
      currency: 'USD',
      rules: [
        {
          id: 'r',
          name: 'r',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'STAY', label: 'Stay', amountMinor: TOTAL }],
        },
      ],
    }),
  );
  await t.storage.saveWorkflow(TENANT, bookingWorkflow());
  const shoe = await t.storage.getProductBySlug(TENANT, 'shoe');
  if (!shoe) {
    throw new Error('missing fixture');
  }
  await t.storage.saveProduct(TENANT, {
    ...shoe,
    id: 'stay',
    slug: 'stay',
    defaultRuleSetId: 'stay',
    defaultWorkflowId: 'booking',
  });
  await t.storage.setStockOnHand(TENANT, 'SHOE-1', 1);

  const book = async () => {
    const quoted = await t.quote({ productId: 'stay' });
    const created = await t.create({ quoteId: quoted.body.data.quote.id });
    expect(created.body.error).toBeUndefined();
    return created.body.data.session.id;
  };
  const deposit = async () => {
    const id = await book();
    expect((await t.send(id, 'PAY_DEPOSIT', CARD)).status).toBe(200);
    return id;
  };
  const stored = async (id: string) => {
    const session = await t.storage.getSessionById(TENANT, id);
    if (!session) {
      throw new Error('missing session');
    }
    return session;
  };
  const stock = async () => {
    const res = await t.call('admin', 'GET', '/v1/admin/inventory/SHOE-1');
    const { onHand, reserved } = (
      res.body.data as unknown as { stock: { onHand: number; reserved: number } }
    ).stock;
    return [onHand, reserved];
  };
  return { ...t, book, deposit, stored, stock };
}

const amounts = (payments: MemoryPaymentAdapter) =>
  payments
    .listIntents(TENANT)
    .filter((intent) => intent.capturedAmountMinor > 0)
    .map((intent) => intent.capturedAmountMinor);

describe('COLLECT_INSTALLMENT', () => {
  it('collects an odd total in two parts, on two cards', async () => {
    const t = await setupBooking();
    const id = await t.book();
    const first = await t.send(id, 'PAY_DEPOSIT', CARD);
    expect(first.body.data.session).toMatchObject({
      currentState: 'DepositPaid',
      context: {
        quotedTotalMinor: TOTAL,
        capturedAmountMinor: DEPOSIT,
        installmentBalanceMinor: BALANCE,
        paymentStatus: 'captured',
      },
    });

    t.advance(3600);
    const second = await t.send(id, 'PAY_BALANCE', SECOND_CARD);
    const { context } = second.body.data.session;
    expect(context).toMatchObject({ capturedAmountMinor: TOTAL, installmentBalanceMinor: 0 });
    const ledger = context.paymentIntents as SessionPaymentEntry[];
    expect(ledger).toMatchObject([
      { kind: 'direct', capturedAmountMinor: DEPOSIT, paymentMethodId: 'pm_1' },
      { kind: 'direct', capturedAmountMinor: BALANCE, paymentMethodId: 'pm_2' },
    ]);
    expect(context.paymentInstallments).toEqual([
      { id: 'deposit', paymentIntentId: ledger[0]?.paymentIntentId, amountMinor: DEPOSIT },
      { id: 'balance', paymentIntentId: ledger[1]?.paymentIntentId, amountMinor: BALANCE },
    ]);
    expect(context).not.toHaveProperty('paymentShortfallMinor');
  });

  it('collects everything at once without a deposit', async () => {
    const t = await setupBooking();
    const paid = await t.send(await t.book(), 'PAY_FULL', CARD);
    expect(paid.body.data.session.currentState).toBe('PaidInFull');
    expect(amounts(t.payments)).toEqual([TOTAL]);
  });

  it('skips an installment that was already collected', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    const again = await t.send(id, 'PAY_DEPOSIT', SECOND_CARD);
    expect(again.status).toBe(200);
    expect(again.body.data.session.context.installmentBalanceMinor).toBe(BALANCE);
    expect(amounts(t.payments)).toEqual([DEPOSIT]);
  });

  it('charges the balance once when it is paid twice at the same time', async () => {
    const t = await setupBooking({
      wrapPayments: (payments) => {
        const capture = payments.capture.bind(payments);
        payments.capture = async (input) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return capture(input);
        };
        return payments;
      },
    });
    const id = await t.deposit();
    const replies = await Promise.all([
      t.send(id, 'PAY_BALANCE', CARD),
      t.send(id, 'PAY_BALANCE', SECOND_CARD),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
  });

  it('takes no balance after a cancellation', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    expect((await t.send(id, 'CANCEL')).status).toBe(200);
    expect((await t.send(id, 'PAY_BALANCE', CARD)).status).toBe(409);
    expect(amounts(t.payments)).toEqual([DEPOSIT]);
    expect(await t.stock()).toEqual([1, 0]);
  });

  it('keeps the deposit and the stock when the balance is declined', async () => {
    let declined = false;
    const t = await setupBooking({
      fail: () => (declined ? new KinetikError('PAYMENT_FAILED', 'declined') : null),
    });
    const id = await t.deposit();
    expect(await t.stock()).toEqual([0, 0]);

    declined = true;
    expect((await t.send(id, 'PAY_BALANCE', CARD)).status).toBe(402);
    const session = await t.stored(id);
    expect(session.currentState).toBe('DepositPaid');
    expect(session.pendingTransition).toBeUndefined();
    expect(session.context).toMatchObject({
      capturedAmountMinor: DEPOSIT,
      installmentBalanceMinor: BALANCE,
    });
    expect(await t.stock()).toEqual([0, 0]);

    declined = false;
    expect((await t.send(id, 'PAY_BALANCE', SECOND_CARD)).status).toBe(200);
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
  });

  it('needs a card and a quoted total', async () => {
    const t = await setupBooking();
    const missing = await t.send(await t.book(), 'PAY_DEPOSIT');
    expect(missing.body.error.code).toBe('MISSING_PAYMENT_METHOD');
    expect(t.payments.listIntents(TENANT)).toEqual([]);

    const plain = await setup({
      effects: [{ type: 'COLLECT_INSTALLMENT', params: { installment: 'a', percent: 50 } }],
    });
    const { id } = (await plain.create({ productId: 'default' })).body.data.session;
    const unquoted = await plain.send(id, 'PAY', { ...CARD, amountMinor: 1 });
    expect(unquoted.body.error.code).toBe('MISSING_PAYMENT_AMOUNT');
  });

  it('does not let clients write the installment fields', async () => {
    const t = await setupBooking();
    const id = await t.book();
    for (const field of ['paymentInstallments', 'installmentBalanceMinor']) {
      const paid = await t.send(id, 'PAY_DEPOSIT', { ...CARD, [field]: 0 });
      expect(paid.body.error.code).toBe('INVALID_TRANSITION_PAYLOAD');
    }
    expect(t.payments.listIntents(TENANT)).toEqual([]);
  });

  it('refuses a stored workflow that mixes installments with a single payment', async () => {
    const t = await setupBooking();
    const id = await t.book();
    const mixed = bookingWorkflow();
    mixed.states.DepositPaid?.transitions.push({
      event: 'CAPTURE',
      target: 'PaidInFull',
      allowedActors: ['admin'],
      effects: [{ type: 'CAPTURE_PAYMENT' }],
    });
    t.storage.getWorkflowVersion = async () => mixed;
    const paid = await t.send(id, 'PAY_DEPOSIT', CARD);
    expect(paid.body.error.code).toBe('INSTALLMENT_MIXED_PAYMENT');
    expect(t.payments.listIntents(TENANT)).toEqual([]);
  });
});

describe('interrupted installments', () => {
  it('charges once when the answer to a balance payment is lost', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    t.payments.injectFault({ operation: 'capture', mode: 'indeterminate_after' });
    expect((await t.send(id, 'PAY_BALANCE', CARD)).status).toBe(503);
    expect((await t.send(id, 'CANCEL')).status).toBe(409);
    const retried = await t.send(id, 'PAY_BALANCE', CARD);
    expect(retried.body.data.session.currentState).toBe('PaidInFull');
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
  });

  it('finishes a balance through reconciliation after a crash between charge and commit', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    const save = t.storage.compareAndSaveSession.bind(t.storage);
    t.storage.compareAndSaveSession = async (tenantId, session, revision, options) => {
      if (amounts(t.payments).length === 2) {
        throw new Error('crash');
      }
      return save(tenantId, session, revision, options);
    };
    expect((await t.send(id, 'PAY_BALANCE', CARD)).status).toBe(500);
    t.storage.compareAndSaveSession = save;
    expect((await t.stored(id)).currentState).toBe('DepositPaid');

    t.advance(3600);
    const report = await t.server.reconcile(TENANT, { dryRun: false });
    expect(report.summary.resumedCount).toBe(1);
    const session = await t.stored(id);
    expect(session.currentState).toBe('PaidInFull');
    expect(session.context.capturedAmountMinor).toBe(TOTAL);
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
    expect(report.shortfalls).toEqual([]);
  });

  it.each(['confirm', 'webhook'] as const)('completes 3-D Secure by %s', async (way) => {
    const t = await setupBooking();
    const id = await t.deposit();
    const waiting = await t.send(id, 'PAY_BALANCE', CARD_3DS);
    expect(waiting.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');
    const paymentIntentId = waiting.body.error.details?.paymentIntentId as string;
    t.payments.completeCustomerAction(TENANT, paymentIntentId);
    const done = await (way === 'confirm'
      ? t.confirm(id)
      : t.webhook({ tenantId: TENANT, sessionId: id, paymentIntentId }));
    expect(done.status).toBe(200);
    expect((await t.stored(id)).context).toMatchObject({
      capturedAmountMinor: TOTAL,
      installmentBalanceMinor: 0,
    });
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
  });

  it('does not take a balance that waits for 3-D Secure when the state times out', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    const waiting = await t.send(id, 'PAY_BALANCE', CARD_3DS);
    const intentId = waiting.body.error.details?.paymentIntentId as string;
    t.advance(86401);
    await t.server.sweep(TENANT);
    const session = await t.stored(id);
    expect(session.currentState).toBe('Cancelled');
    expect(session.context.capturedAmountMinor).toBe(DEPOSIT);
    expect((await t.payments.getPaymentIntent(TENANT, intentId))?.status).toBe('released');
    expect(amounts(t.payments)).toEqual([DEPOSIT]);
  });
});

describe('installment refunds', () => {
  it('refunds the newest charge first, and everything on a full refund', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    t.advance(60);
    await t.send(id, 'PAY_BALANCE', SECOND_CARD);
    const refunded = await t.send(id, 'REFUND', { refundAmountMinor: BALANCE + 100 }, 'admin');
    expect(refunded.body.data.session.context.refundedAmountMinor).toBe(BALANCE + 100);
    expect(
      t.payments.listIntents(TENANT).map((intent) => [intent.status, intent.refundedAmountMinor]),
    ).toEqual([
      ['captured', 100],
      ['refunded', BALANCE],
    ]);

    const other = await setupBooking();
    const otherId = await other.deposit();
    await other.send(otherId, 'PAY_BALANCE', CARD);
    const full = await other.send(otherId, 'REFUND', { fullRefund: true }, 'admin');
    expect(full.body.data.session.context).toMatchObject({
      refundedAmountMinor: TOTAL,
      paymentStatus: 'refunded',
    });
  });

  it('does not bill a goodwill refund again with the balance', async () => {
    const t = await setupBooking();
    const id = await t.deposit();
    expect((await t.send(id, 'GOODWILL', { refundAmountMinor: 1000 }, 'admin')).status).toBe(200);
    await t.send(id, 'PAY_BALANCE', CARD);
    expect(amounts(t.payments)).toEqual([DEPOSIT, BALANCE]);
  });
});
