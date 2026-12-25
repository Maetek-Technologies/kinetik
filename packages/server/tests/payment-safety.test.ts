import { KinetikError, type WorkflowEffect, validateWorkflow } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { PRICE, TENANT, setup } from './harness';

const CARD = { paymentMethodId: 'pm_1' };

describe('server-managed payment fields', () => {
  it.each(['finalChargeMinor', 'quotedTotalMinor', 'paymentIntentId', 'currency'])(
    'rejects %s from event payloads and initialContext',
    async (field) => {
      const t = await setup();
      const { id } = await t.session();
      const paid = await t.send(id, 'PAY', { ...CARD, [field]: 1 });
      expect(paid.status).toBe(422);
      expect(paid.body.error.code).toBe('INVALID_TRANSITION_PAYLOAD');

      const quoteId = (await t.quote()).body.data.quote.id;
      const created = await t.create({ quoteId, initialContext: { [field]: 1 } });
      expect(created.body.error.code).toBe('RESERVED_CONTEXT_KEY');
      expect(t.payments.listIntents(TENANT)).toHaveLength(0);

      const honest = await t.send(id, 'PAY', CARD);
      expect(honest.body.data.session.context.capturedAmountMinor).toBe(PRICE);
    },
  );

  it('refuses to charge a customer-supplied amount when there is no quote', async () => {
    const t = await setup();
    const { id } = (await t.create({ productId: 'default' })).body.data.session;
    const paid = await t.send(id, 'PAY', { ...CARD, amountMinor: 1 });
    expect(paid.body.error.code).toBe('MISSING_PAYMENT_AMOUNT');
    expect(t.captured()).toBe(0);
  });
});

describe('quote inputs', () => {
  it('stops customers from choosing the ruleset, workflow, expiry, or pricing facts', async () => {
    const t = await setup();
    expect((await t.quote({ ruleSetId: 'staff' })).body.error.code).toBe('RULESET_NOT_ALLOWED');
    expect((await t.quote({ ruleSetId: 'staff' }, 'admin')).status).toBe(201);

    for (const facts of [
      { metrics: { km: 0 } },
      { environment: { hourOfDay: 3 } },
      { customer: { tier: 'gold' } },
    ]) {
      const res = await t.quote(facts);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('UNTRUSTED_PRICING_INPUT');
    }

    const long = await t.quote({ ttlSeconds: 1e9 });
    expect(Date.parse(long.body.data.quote.expiresAt)).toBe(Date.parse('2026-12-22T08:15:00Z'));

    const workflowRes = await t.create({
      quoteId: long.body.data.quote.id,
      workflowId: 'free',
    });
    expect(workflowRes.body.error.code).toBe('WORKFLOW_NOT_ALLOWED');
  });

  it('prices on the resolver result instead of what the customer sent', async () => {
    const t = await setup({ config: { resolvePricingContext: () => ({ metrics: { km: 7 } }) } });
    const res = await t.quote({ productId: 'metered', metrics: { km: 1 } });
    expect(res.body.data.quote.result.totalMinor).toBe(700);
  });

  it('rejects negative metrics and negative totals', async () => {
    const t = await setup();
    const metric = await t.quote({ productId: 'metered', metrics: { km: -5 } }, 'admin');
    expect(metric.body.error.code).toBe('INVALID_METRIC_FACT');
    expect((await t.quote({ productId: 'negative' })).body.error.code).toBe('INVALID_QUOTE_TOTAL');
  });

  it('rejects metered usage reported by a customer', async () => {
    const t = await setup({
      effects: [{ type: 'RECALCULATE_FINAL_QUOTE' }, { type: 'CAPTURE_PAYMENT' }],
    });
    const { id } = await t.session();
    const res = await t.send(id, 'PAY', { ...CARD, actualMetrics: { km: 0 } });
    expect(res.status).toBe(403);
    expect(t.captured()).toBe(0);
  });
});

describe('session ownership', () => {
  it("hides a customer's session and quote from other customers", async () => {
    const t = await setup();
    const { id } = await t.session();
    const path = `/v1/checkout/sessions/${id}`;
    expect((await t.call('bob', 'GET', path)).status).toBe(404);
    expect((await t.call('bob', 'GET', `${path}/stream`)).status).toBe(404);
    expect((await t.send(id, 'PAY', CARD, 'bob')).status).toBe(404);

    const quoteId = (await t.quote()).body.data.quote.id;
    expect((await t.create({ quoteId }, 'bob')).body.error.code).toBe('QUOTE_NOT_FOUND');

    expect((await t.call('alice', 'GET', path)).status).toBe(200);
    expect((await t.call('admin', 'GET', path)).status).toBe(200);
    expect((await t.call('driver', 'GET', path)).status).toBe(404);
  });

  it('lets authorizeSession narrow operator access', async () => {
    const t = await setup({
      config: {
        operatorSessionAccess: 'tenant_wide',
        authorizeSession: ({ auth }) => auth.role !== 'operator',
      },
    });
    const { id } = await t.session();
    expect((await t.call('driver', 'GET', `/v1/checkout/sessions/${id}`)).status).toBe(404);
    expect((await t.call('alice', 'GET', `/v1/checkout/sessions/${id}`)).status).toBe(200);
  });

  it('ties idempotency keys to the user and the request', async () => {
    const t = await setup();
    const quoteId = (await t.quote()).body.data.quote.id;
    const bobQuote = (await t.quote({}, 'bob')).body.data.quote.id;
    const first = await t.create({ quoteId }, 'alice', 'k');
    const replay = await t.create({ quoteId }, 'alice', 'k');
    expect(replay.body.data.session.id).toBe(first.body.data.session.id);

    const bob = await t.create({ quoteId: bobQuote }, 'bob', 'k');
    expect(bob.body.data.session.id).not.toBe(first.body.data.session.id);
    const changed = await t.create({ productId: 'default' }, 'alice', 'k');
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('at-most-once payments', () => {
  it.each([
    ['without idempotency keys', () => undefined],
    ['with a different key each', (i: number) => `k${i}`],
    ['with the same key', () => 'k'],
  ])('charges once for concurrent payments %s', async (_name, key) => {
    const t = await setup({
      wrapPayments: (payments) => ({
        createHold: payments.createHold.bind(payments),
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        capture: async (input) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return payments.capture(input);
        },
      }),
    });
    const { id } = await t.session();
    const replies = await Promise.all(
      [1, 2, 3, 4].map((i) => t.send(id, 'PAY', CARD, 'alice', key(i))),
    );
    expect(replies.filter((r) => r.status === 200 && !r.replayed)).toHaveLength(1);
    expect(replies.every((r) => r.replayed || [200, 409].includes(r.status))).toBe(true);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('creates one session for concurrent requests with the same key', async () => {
    const t = await setup({ initialEffects: [{ type: 'EMIT_DISPATCH_EVENT' }] });
    const quoteId = (await t.quote()).body.data.quote.id;
    const replies = await Promise.all([1, 2, 3].map(() => t.create({ quoteId }, 'alice', 'k')));
    expect(replies.filter((r) => r.status === 201 && !r.replayed)).toHaveLength(1);
    expect(replies.every((r) => r.replayed || [201, 409].includes(r.status))).toBe(true);
    const ids = new Set(replies.flatMap((r) => r.body.data?.session.id ?? []));
    expect(ids.size).toBe(1);
  });

  it('does not charge again when saving fails after the capture', async () => {
    const t = await setup();
    const { id } = await t.session();
    const save = t.storage.compareAndSaveSession.bind(t.storage);
    let broken = false;
    t.storage.compareAndSaveSession = async (tenant, session, revision) => {
      if (session.currentState === 'Paid') {
        broken = true;
      }
      if (broken) {
        throw new Error('database unavailable');
      }
      return save(tenant, session, revision);
    };
    expect((await t.send(id, 'PAY', CARD)).status).toBe(500);
    expect(t.captured()).toBe(1);

    t.storage.compareAndSaveSession = save;
    expect((await t.send(id, 'PAY', CARD)).body.error.code).toBe('TRANSITION_IN_PROGRESS');
    t.advance(121);
    expect((await t.send(id, 'CANCEL')).body.error.code).toBe('TRANSITION_PENDING');

    const retried = await t.send(id, 'PAY', CARD);
    expect(retried.status).toBe(200);
    expect(retried.body.data.session.currentState).toBe('Paid');
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('repeats the original request after an unknown outcome', async () => {
    let lost = true;
    const t = await setup({
      wrapPayments: (payments) => ({
        createHold: payments.createHold.bind(payments),
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        capture: async (input) => {
          const intent = await payments.capture(input);
          if (lost) {
            lost = false;
            throw new KinetikError('PAYMENT_INDETERMINATE', 'timeout');
          }
          return intent;
        },
      }),
    });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    expect((await t.send(id, 'CANCEL')).body.error.code).toBe('TRANSITION_PENDING');

    const retried = await t.send(id, 'PAY', { paymentMethodId: 'pm_other' });
    expect(retried.status).toBe(200);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    expect(t.payments.listIntents(TENANT)[0]?.paymentMethodId).toBe('pm_1');
  });

  it('resumes after the last completed payment instead of repeating it', async () => {
    let declined = true;
    const t = await setup({
      effects: [{ type: 'CREATE_PAYMENT_HOLD' }, { type: 'CAPTURE_PAYMENT' }],
      fail: (operation) =>
        operation === 'capture' && declined ? new KinetikError('PAYMENT_FAILED', 'declined') : null,
    });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(402);
    const stored = await t.call('alice', 'GET', `/v1/checkout/sessions/${id}`);
    expect(stored.body.data.session).not.toHaveProperty('pendingTransition');

    declined = false;
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    expect(t.captured()).toBe(1);
  });

  it('resumes an interrupted session creation with the same key', async () => {
    let down = true;
    const t = await setup({
      initialEffects: [{ type: 'CUSTOM', params: { name: 'notify' } }],
      config: {
        customEffectHandlers: {
          notify: () => {
            if (down) {
              throw new Error('service down');
            }
            return { notified: true };
          },
        },
      },
    });
    const quoteId = (await t.quote()).body.data.quote.id;
    expect((await t.create({ quoteId }, 'alice', 'k')).status).toBe(500);
    down = false;
    const retried = await t.create({ quoteId }, 'alice', 'k');
    expect(retried.status).toBe(201);
    const { id } = retried.body.data.session;
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
  });
});

describe('unsuccessful payments', () => {
  it('keeps the session unpaid after a decline, and allows another card or a cancellation', async () => {
    let declined = true;
    const t = await setup({
      fail: () => (declined ? new KinetikError('PAYMENT_FAILED', 'declined') : null),
    });
    const first = await t.session();
    expect((await t.send(first.id, 'PAY', CARD, 'alice', 'k')).status).toBe(402);
    expect((await t.send(first.id, 'CANCEL')).body.data.session.currentState).toBe('Cancelled');

    const second = await t.session();
    expect((await t.send(second.id, 'PAY', CARD)).status).toBe(402);
    declined = false;
    const paid = await t.send(second.id, 'PAY', { paymentMethodId: 'pm_2' });
    expect(paid.body.data.session.context.paymentMethodId).toBe('pm_2');
    expect(t.captured()).toBe(1);
  });

  it('does not advance when the adapter returns a failed payment', async () => {
    const t = await setup({
      wrapPayments: (payments) => ({
        createHold: payments.createHold.bind(payments),
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        capture: async (input) => ({ ...(await payments.capture(input)), status: 'failed' }),
      }),
    });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(402);
    expect((await t.storage.getSessionById(TENANT, id))?.currentState).toBe('Cart');
  });
});

describe('audit regressions', () => {
  it('ignores customer-supplied refundAmountMinor and still honors trusted back-office overrides', async () => {
    const t = await setup();
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'refundable',
        tenantId: TENANT,
        name: 'refundable',
        version: 1,
        initialState: 'Cart',
        states: {
          Cart: {
            id: 'Cart',
            label: 'Cart',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'PAY',
                target: 'Paid',
                allowedActors: ['customer'],
                effects: [{ type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          Paid: {
            id: 'Paid',
            label: 'Paid',
            uiStepSchema: { stepType: 'receipt' },
            transitions: [
              {
                event: 'REFUND',
                target: 'Refunded',
                allowedActors: ['customer', 'admin'],
                effects: [{ type: 'REFUND_PAYMENT', params: { amountMinor: 2000 } }],
              },
            ],
          },
          Refunded: {
            id: 'Refunded',
            label: 'Refunded',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
          },
        },
      }),
    );

    const q1 = (await t.quote()).body.data.quote.id;
    const s1 = (await t.create({ quoteId: q1, workflowId: 'refundable' }, 'admin')).body.data
      .session.id;
    expect((await t.send(s1, 'PAY', CARD, 'alice')).status).toBe(200);
    const customerRefund = await t.send(s1, 'REFUND', { refundAmountMinor: 12000 }, 'alice');
    expect(customerRefund.status).toBe(200);
    expect(customerRefund.body.data.session.context.refundedAmountMinor).toBe(2000);

    const q2 = (await t.quote()).body.data.quote.id;
    const s2 = (await t.create({ quoteId: q2, workflowId: 'refundable' }, 'admin')).body.data
      .session.id;
    expect((await t.send(s2, 'PAY', CARD, 'alice')).status).toBe(200);
    const adminRefund = await t.send(s2, 'REFUND', { refundAmountMinor: 5000 }, 'admin');
    expect(adminRefund.status).toBe(200);
    expect(adminRefund.body.data.session.context.refundedAmountMinor).toBe(5000);
  });

  it('replaces pending.actor when a customer resumes after a definitive failure', async () => {
    let failCapture = true;
    const t = await setup({
      fail: (operation) =>
        operation === 'capture' && failCapture
          ? new KinetikError('PAYMENT_FAILED', 'declined')
          : null,
    });
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'shared_settle',
        tenantId: TENANT,
        name: 'shared_settle',
        version: 1,
        initialState: 'Cart',
        states: {
          Cart: {
            id: 'Cart',
            label: 'Cart',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'SETTLE',
                target: 'Paid',
                allowedActors: ['admin', 'customer'],
                effects: [{ type: 'CREATE_PAYMENT_HOLD' }, { type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          Paid: {
            id: 'Paid',
            label: 'Paid',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );

    const sessionId = (
      await t.create(
        { productId: 'default', workflowId: 'shared_settle', customerId: 'alice' },
        'admin',
      )
    ).body.data.session.id;

    // Admin starts SETTLE with no quote: hold succeeds, capture fails definitively.
    const first = await t.send(sessionId, 'SETTLE', { ...CARD, amountMinor: 12000 }, 'admin');
    expect(first.status).toBe(402);

    // Customer resumes SETTLE with amountMinor: 1 — must NOT inherit admin's trusted role.
    failCapture = false;
    const resumed = await t.send(sessionId, 'SETTLE', { ...CARD, amountMinor: 1 }, 'alice');
    expect(resumed.status).toBe(422);
    expect(resumed.body.error.code).toBe('MISSING_PAYMENT_AMOUNT');
    expect(t.captured()).toBe(0);
  });

  it('scopes event Idempotency-Key per user on shared sessions', async () => {
    const t = await setup();
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'two_sided',
        tenantId: TENANT,
        name: 'two_sided',
        version: 1,
        initialState: 'Requested',
        states: {
          Requested: {
            id: 'Requested',
            label: 'Requested',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [{ event: 'CONFIRM', target: 'Confirmed', allowedActors: ['customer'] }],
          },
          Confirmed: {
            id: 'Confirmed',
            label: 'Confirmed',
            uiStepSchema: { stepType: 'awaiting_assignment' },
            transitions: [
              {
                event: 'ACCEPT',
                target: 'Accepted',
                allowedActors: ['operator'],
                effects: [{ type: 'ASSIGN_OPERATOR' }],
              },
            ],
          },
          Accepted: {
            id: 'Accepted',
            label: 'Accepted',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );

    const quoteId = (await t.quote({}, 'alice')).body.data.quote.id;
    const sessionId = (await t.create({ quoteId, workflowId: 'two_sided' }, 'admin')).body.data
      .session.id;

    const first = await t.send(sessionId, 'CONFIRM', {}, 'alice', 'k1');
    expect(first.status).toBe(200);
    expect(first.replayed).toBe(false);
    expect(first.body.data.session.currentState).toBe('Confirmed');

    const second = await t.send(sessionId, 'ACCEPT', {}, 'driver', 'k1');
    expect(second.status).toBe(200);
    expect(second.replayed).toBe(false);
    expect(second.body.data.session.currentState).toBe('Accepted');
  });
});

describe('customer authentication (3-D Secure)', () => {
  const HOLD_AND_CAPTURE: WorkflowEffect[] = [
    { type: 'CREATE_PAYMENT_HOLD' },
    { type: 'CAPTURE_PAYMENT' },
  ];

  /** Cards named "3ds" need authentication. Webhook bodies are parsed without a signature. */
  async function setup3ds(options: Parameters<typeof setup>[0] = {}) {
    const t = await setup({
      requiresAction: (input) => input.paymentMethodId === 'pm_3ds',
      wrapPayments: (payments) =>
        Object.assign(payments, {
          parseWebhook: (request: { body: string }) => JSON.parse(request.body),
        }),
      ...options,
    });
    const start = async () => {
      const { id } = await t.session();
      const paid = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' });
      expect(paid.status).toBe(402);
      expect(paid.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');
      return { id, intentId: paid.body.error.details?.paymentIntentId as string };
    };
    return { ...t, start };
  }

  it('gives the client secret to the owner only, and never in the error or an event', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();

    const mine = await t.get(id);
    expect(mine.body.data.session.currentState).toBe('Cart');
    expect(mine.body.data.pendingPayment).toEqual({
      event: 'PAY',
      paymentIntentId: intentId,
      status: 'requires_action',
      clientSecret: `${intentId}_secret`,
    });
    expect(JSON.stringify(mine.body.data.session)).not.toContain('_secret');

    expect((await t.get(id, 'bob')).status).toBe(404);
    expect((await t.confirm(id, 'bob')).status).toBe(404);
    expect((await t.get(id, 'driver')).status).toBe(404);
    expect((await t.get(id, 'admin')).body.data.pendingPayment).not.toHaveProperty('clientSecret');
    expect(JSON.stringify(await t.storage.getSessionById(TENANT, id))).not.toContain('_secret');
    const again = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' });
    expect(JSON.stringify(again.body)).not.toContain('_secret');
  });

  it.each([
    ['an immediate charge', [{ type: 'CAPTURE_PAYMENT' }] as WorkflowEffect[]],
    ['a hold followed by a capture', HOLD_AND_CAPTURE],
  ])('completes %s with one payment', async (_name, effects) => {
    const t = await setup3ds({ effects });
    const { id, intentId } = await t.start();
    const early = await t.confirm(id);
    expect(early.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');

    t.payments.completeCustomerAction(TENANT, intentId);
    const done = await t.confirm(id);
    expect(done.status).toBe(200);
    expect(done.body.data.session.currentState).toBe('Paid');
    expect(done.body.data.session.context.capturedAmountMinor).toBe(PRICE);
    expect(done.body.data.pendingPayment).toBeNull();
    expect((await t.confirm(id)).body.data.session.currentState).toBe('Paid');
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('completes when the client repeats the event instead of confirming', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId);
    const paid = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' });
    expect(paid.body.data.session.currentState).toBe('Paid');
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('completes from the webhook when the customer never returns', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();
    const event = { tenantId: TENANT, sessionId: id, paymentIntentId: intentId };

    // The webhook only prompts a check, so a premature one completes nothing.
    expect((await t.webhook(event)).status).toBe(200);
    expect((await t.get(id)).body.data.session.currentState).toBe('Cart');

    t.payments.completeCustomerAction(TENANT, intentId);
    expect((await t.webhook({ ...event, paymentIntentId: 'pi_other' })).status).toBe(200);
    expect((await t.get(id)).body.data.session.currentState).toBe('Cart');

    expect((await t.webhook(event)).status).toBe(200);
    expect((await t.webhook(event)).status).toBe(200);
    expect((await t.get(id)).body.data.session.currentState).toBe('Paid');
    expect((await t.webhook({ ...event, sessionId: 'unknown' })).status).toBe(200);
  });

  it('charges once when the webhook and the client confirm at the same time', async () => {
    const t = await setup3ds({ effects: HOLD_AND_CAPTURE });
    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId);
    const event = { tenantId: TENANT, sessionId: id, paymentIntentId: intentId };
    const replies = await Promise.all([t.webhook(event), t.confirm(id), t.webhook(event)]);
    expect(replies.some((r) => r.status === 200)).toBe(true);
    expect(replies.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect((await t.confirm(id)).body.data.session.currentState).toBe('Paid');
    expect(t.captured()).toBe(1);
  });

  it('returns to an unpaid session when authentication fails', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId, 'failed');
    const failed = await t.confirm(id);
    expect(failed.status).toBe(402);
    expect(failed.body.error.code).toBe('PAYMENT_FAILED');
    expect((await t.payments.getPaymentIntent(TENANT, intentId))?.status).toBe('released');
    expect((await t.get(id)).body.data.pendingPayment).toBeNull();

    expect((await t.send(id, 'PAY', CARD)).body.data.session.currentState).toBe('Paid');
    expect(t.captured()).toBe(1);
  });

  it('cancels the waiting payment when the customer uses another card or cancels', async () => {
    const t = await setup3ds();
    const first = await t.start();
    expect((await t.send(first.id, 'NOPE')).status).toBe(409);
    expect((await t.payments.getPaymentIntent(TENANT, first.intentId))?.status).toBe(
      'requires_action',
    );
    const paid = await t.send(first.id, 'PAY', CARD);
    expect(paid.body.data.session.currentState).toBe('Paid');
    expect(paid.body.data.session.context.paymentMethodId).toBe('pm_1');
    expect((await t.payments.getPaymentIntent(TENANT, first.intentId))?.status).toBe('released');

    const second = await t.start();
    const cancelled = await t.send(second.id, 'CANCEL');
    expect(cancelled.body.data.session.currentState).toBe('Cancelled');
    expect((await t.payments.getPaymentIntent(TENANT, second.intentId))?.status).toBe('released');
    expect(t.captured()).toBe(1);
  });

  it('does not take a second payment once the first one has gone through', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId);
    expect((await t.send(id, 'PAY', CARD)).body.error.code).toBe('TRANSITION_PENDING');
    expect((await t.send(id, 'CANCEL')).body.error.code).toBe('TRANSITION_PENDING');
    expect((await t.confirm(id)).body.data.session.currentState).toBe('Paid');
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('keeps waiting while the payment provider is unavailable', async () => {
    const t = await setup3ds();
    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId);
    const lookup = t.payments.getPaymentIntent.bind(t.payments);
    t.payments.getPaymentIntent = async () => {
      throw new KinetikError('PAYMENT_INDETERMINATE', 'timeout');
    };
    const event = { tenantId: TENANT, sessionId: id, paymentIntentId: intentId };
    expect((await t.webhook(event)).status).toBe(503);
    expect((await t.get(id)).status).toBe(200);
    t.payments.getPaymentIntent = lookup;
    expect((await t.webhook(event)).status).toBe(200);
    expect((await t.get(id)).body.data.session.currentState).toBe('Paid');
  });

  it('finishes creating a session whose first payment needs authentication', async () => {
    const t = await setup3ds({
      initialEffects: [{ type: 'CREATE_PAYMENT_HOLD' }],
      initialContextSchema: {
        type: 'object',
        properties: { paymentMethodId: { type: 'string' } },
      },
    });
    const quoteId = (await t.quote()).body.data.quote.id;
    const body = { quoteId, initialContext: { paymentMethodId: 'pm_3ds' } };
    const created = await t.create(body, 'alice', 'k');
    expect(created.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');
    const { sessionId, paymentIntentId } = created.body.error.details as Record<string, string>;
    t.payments.completeCustomerAction(TENANT, paymentIntentId as string);
    expect((await t.confirm(sessionId as string)).status).toBe(200);

    const replay = await t.create(body, 'alice', 'k');
    expect(replay.status).toBe(201);
    expect(replay.replayed).toBe(true);
    expect(replay.body.data.session.context.paymentStatus).toBe('authorized');
  });

  it('answers 404 to webhooks when the payment adapter has none', async () => {
    const t = await setup();
    expect((await t.webhook({})).status).toBe(404);
  });

  it('records the event Idempotency-Key when 3-D Secure finishes via confirmPayment', async () => {
    const t = await setup3ds();
    const { id } = await t.session();
    const waiting = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' }, 'alice', 'k-3ds');
    expect(waiting.status).toBe(402);
    const intentId = waiting.body.error.details?.paymentIntentId as string;

    t.payments.completeCustomerAction(TENANT, intentId);
    const confirmed = await t.confirm(id);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.session.currentState).toBe('Paid');

    const reused = await t.send(id, 'CANCEL', {}, 'alice', 'k-3ds');
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const replayed = await t.send(id, 'PAY', { paymentMethodId: 'pm_3ds' }, 'alice', 'k-3ds');
    expect(replayed.status).toBe(200);
    expect(replayed.replayed).toBe(true);
    expect(t.captured()).toBe(1);
  });

  it('returns 200 already_in_progress when payment webhook arrives during an active leased transition', async () => {
    let markCaptureStarted!: () => void;
    let releaseCapture!: () => void;
    const startedGate = new Promise<void>((resolve) => {
      markCaptureStarted = resolve;
    });
    const finishGate = new Promise<void>((resolve) => {
      releaseCapture = resolve;
    });

    const t = await setup3ds({
      effects: HOLD_AND_CAPTURE,
      wrapPayments: (payments) => ({
        createHold: payments.createHold.bind(payments),
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        ensureCustomer: payments.ensureCustomer.bind(payments),
        parseWebhook: (request: { body: string }) => JSON.parse(request.body),
        capture: async (input) => {
          markCaptureStarted();
          await finishGate;
          return payments.capture(input);
        },
      }),
    });

    const { id, intentId } = await t.start();
    t.payments.completeCustomerAction(TENANT, intentId);

    const confirmPromise = t.confirm(id);
    await startedGate;

    const event = { tenantId: TENANT, sessionId: id, paymentIntentId: intentId };
    const duringLease = await t.webhook(event);
    expect(duringLease.status).toBe(200);
    expect(duringLease.body.data).toEqual({
      received: true,
      status: 'already_in_progress',
    });

    releaseCapture();
    const confirmed = await confirmPromise;
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.session.currentState).toBe('Paid');
    expect(t.captured()).toBe(1);

    // Also verify CAS race (SESSION_CONFLICT) when webhook reads an unleased pendingTransition
    // right before confirm claims it.
    const second = await t.start();
    t.payments.completeCustomerAction(TENANT, second.intentId);
    const realGetSession = t.storage.getSessionById.bind(t.storage);
    let injectedConflict = false;
    let racingConfirm: Promise<unknown> | null = null;
    t.storage.getSessionById = async (tenant, sessionId) => {
      const loaded = await realGetSession(tenant, sessionId);
      if (!injectedConflict && sessionId === second.id && loaded?.pendingTransition) {
        injectedConflict = true;
        t.storage.getSessionById = realGetSession;
        racingConfirm = t.confirm(second.id);
        await racingConfirm;
      }
      return loaded;
    };

    const conflictWebhook = await t.webhook({
      tenantId: TENANT,
      sessionId: second.id,
      paymentIntentId: second.intentId,
    });
    if (racingConfirm) {
      await racingConfirm;
    }
    expect(conflictWebhook.status).toBe(200);
    expect(conflictWebhook.body.data).toEqual({
      received: true,
      status: 'already_in_progress',
    });
    expect(t.captured()).toBe(2);
  });
});

describe('payment customer provisioning', () => {
  it('auto-provisions payment customer on first hold and persists it on Customer.paymentCustomers', async () => {
    const ensureCalls: Array<Record<string, unknown>> = [];
    const holdCustomerIds: Array<string | undefined> = [];
    const captureCustomerIds: Array<string | undefined> = [];

    const t = await setup({
      effects: [{ type: 'CREATE_PAYMENT_HOLD' }, { type: 'CAPTURE_PAYMENT' }],
      wrapPayments: (payments) => ({
        createHold: async (input) => {
          holdCustomerIds.push(input.paymentCustomerId);
          return payments.createHold(input);
        },
        capture: async (input) => {
          captureCustomerIds.push(input.paymentCustomerId);
          return payments.capture(input);
        },
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        ensureCustomer: async (input) => {
          ensureCalls.push({ ...input });
          return payments.ensureCustomer(input);
        },
      }),
    });

    await t.storage.saveCustomer(TENANT, {
      id: 'alice',
      tenantId: TENANT,
      status: 'active',
      profile: {
        displayName: 'Alice Rider',
        email: 'alice@example.com',
        phone: '+14155550100',
      },
      identities: [],
      attributes: { loyaltyTier: 'gold' },
      paymentCustomers: {},
      savedAddresses: [],
      createdAt: '2026-12-22T08:00:00Z',
      updatedAt: '2026-12-22T08:00:00Z',
    });

    const firstSession = await t.session();
    const firstPay = await t.send(firstSession.id, 'PAY', CARD);
    expect(firstPay.status).toBe(200);

    expect(ensureCalls).toHaveLength(1);
    expect(ensureCalls[0]).toMatchObject({
      tenantId: TENANT,
      customerId: 'alice',
      email: 'alice@example.com',
      name: 'Alice Rider',
      phone: '+14155550100',
    });
    expect(holdCustomerIds).toEqual(['cus_mem_tnt_1_alice']);
    expect(captureCustomerIds).toEqual(['cus_mem_tnt_1_alice']);

    const storedAlice = await t.storage.getCustomerById(TENANT, 'alice');
    expect(storedAlice?.paymentCustomers).toEqual({ memory: 'cus_mem_tnt_1_alice' });
    expect(storedAlice?.attributes).toEqual({ loyaltyTier: 'gold' });

    // Second checkout session reuses persisted Customer.paymentCustomers without re-provisioning
    const secondSession = await t.session();
    const secondPay = await t.send(secondSession.id, 'PAY', CARD);
    expect(secondPay.status).toBe(200);
    expect(ensureCalls).toHaveLength(1);
    expect(holdCustomerIds).toEqual(['cus_mem_tnt_1_alice', 'cus_mem_tnt_1_alice']);

    // Opting out via params.autoProvisionCustomer === false skips provisioning
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'no_autoprov',
        tenantId: TENANT,
        name: 'no_autoprov',
        version: 1,
        initialState: 'Cart',
        states: {
          Cart: {
            id: 'Cart',
            label: 'Cart',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'PAY',
                target: 'Paid',
                allowedActors: ['customer'],
                effects: [
                  { type: 'CREATE_PAYMENT_HOLD', params: { autoProvisionCustomer: false } },
                ],
              },
            ],
          },
          Paid: {
            id: 'Paid',
            label: 'Paid',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );
    const bobQuote = (await t.quote({}, 'bob')).body.data.quote.id;
    const bobSession = (
      await t.create({ quoteId: bobQuote, workflowId: 'no_autoprov', customerId: 'bob' }, 'admin')
    ).body.data.session;
    const bobPay = await t.send(bobSession.id, 'PAY', CARD, 'bob');
    expect(bobPay.status).toBe(200);
    expect(ensureCalls).toHaveLength(1);
    expect(holdCustomerIds[2]).toBeUndefined();

    // Direct CAPTURE_PAYMENT (with no prior hold or pre-seeded Customer record) also auto-provisions
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'direct_capture',
        tenantId: TENANT,
        name: 'direct_capture',
        version: 1,
        initialState: 'Cart',
        states: {
          Cart: {
            id: 'Cart',
            label: 'Cart',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'PAY',
                target: 'Paid',
                allowedActors: ['customer'],
                effects: [{ type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          Paid: {
            id: 'Paid',
            label: 'Paid',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );
    const bobDirectQuote = (await t.quote({}, 'bob')).body.data.quote.id;
    const bobDirectSession = (
      await t.create(
        { quoteId: bobDirectQuote, workflowId: 'direct_capture', customerId: 'bob' },
        'admin',
      )
    ).body.data.session;
    const bobDirectPay = await t.send(bobDirectSession.id, 'PAY', CARD, 'bob');
    expect(bobDirectPay.status).toBe(200);
    expect(ensureCalls).toHaveLength(2);
    expect(captureCustomerIds[2]).toBe('cus_mem_tnt_1_bob');
    expect((await t.storage.getCustomerById(TENANT, 'bob'))?.paymentCustomers).toEqual({
      memory: 'cus_mem_tnt_1_bob',
    });
  });

  it('POST /v1/customers/me/payment-customer provisions and returns paymentCustomerId idempotently', async () => {
    let ensureCount = 0;
    const t = await setup({
      wrapPayments: (payments) => ({
        createHold: payments.createHold.bind(payments),
        capture: payments.capture.bind(payments),
        releaseHold: payments.releaseHold.bind(payments),
        refund: payments.refund.bind(payments),
        getPaymentIntent: payments.getPaymentIntent.bind(payments),
        ensureCustomer: async (input) => {
          ensureCount += 1;
          return payments.ensureCustomer(input);
        },
      }),
    });

    const first = await t.call('alice', 'POST', '/v1/customers/me/payment-customer');
    expect(first.status).toBe(200);
    const firstData = first.body.data as unknown as {
      customer: { id: string; paymentCustomers: Record<string, string> };
      provider: string;
      paymentCustomerId: string;
    };
    expect(firstData.provider).toBe('memory');
    expect(firstData.paymentCustomerId).toBe('cus_mem_tnt_1_alice');
    expect(firstData.customer.id).toBe('alice');
    expect(firstData.customer.paymentCustomers).toEqual({ memory: 'cus_mem_tnt_1_alice' });
    expect(ensureCount).toBe(1);

    const second = await t.call('alice', 'POST', '/v1/customers/me/payment-customer');
    expect(second.status).toBe(200);
    const secondData = second.body.data as unknown as typeof firstData;
    expect(secondData.provider).toBe('memory');
    expect(secondData.paymentCustomerId).toBe('cus_mem_tnt_1_alice');
    expect(secondData.customer.paymentCustomers).toEqual({ memory: 'cus_mem_tnt_1_alice' });
    expect(ensureCount).toBe(1);

    // Admin endpoint enforces admin role, 404s on missing customer, and provisions idempotently
    expect((await t.call('alice', 'POST', '/v1/admin/customers/bob/payment-customer')).status).toBe(
      403,
    );
    expect(
      (await t.call('admin', 'POST', '/v1/admin/customers/missing/payment-customer')).status,
    ).toBe(404);

    await t.call('admin', 'POST', '/v1/admin/customers', {
      id: 'bob',
      profile: { displayName: 'Bob Rider', email: 'bob@example.com' },
    });
    const adminFirst = await t.call('admin', 'POST', '/v1/admin/customers/bob/payment-customer');
    expect(adminFirst.status).toBe(200);
    const adminData = adminFirst.body.data as unknown as typeof firstData;
    expect(adminData.provider).toBe('memory');
    expect(adminData.paymentCustomerId).toBe('cus_mem_tnt_1_bob');
    expect(adminData.customer.paymentCustomers).toEqual({ memory: 'cus_mem_tnt_1_bob' });
    expect(ensureCount).toBe(2);

    const adminSecond = await t.call('admin', 'POST', '/v1/admin/customers/bob/payment-customer');
    expect(adminSecond.status).toBe(200);
    expect(ensureCount).toBe(2);
  });
});
