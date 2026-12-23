import { MemoryEventBusAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutWorkflow,
  KinetikError,
  type OnDemandService,
  type RuleSet,
} from '@maetek/kinetik-core';
import { createKinetikServer } from '@maetek/kinetik-server';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import {
  type StripeClientLike,
  StripePaymentAdapter,
  type StripePaymentIntentLike,
} from '../src/index';

function createMockStripeClient() {
  const intents = new Map<string, StripePaymentIntentLike & { refunded: number }>();
  let seq = 0;

  const client: StripeClientLike = {
    paymentIntents: {
      create: vi.fn(async (params) => {
        const id = `pi_stripe_${++seq}`;
        const isManual = params.capture_method === 'manual';
        const record: StripePaymentIntentLike & { refunded: number } = {
          id,
          amount: params.amount,
          amount_received: isManual ? 0 : params.amount,
          currency: params.currency,
          status: isManual ? 'requires_capture' : 'succeeded',
          payment_method:
            typeof params.payment_method === 'string' ? params.payment_method : 'pm_default',
          metadata: (params.metadata as Record<string, string>) ?? {},
          latest_charge: { amount_refunded: 0 },
          created: 1766390400,
          refunded: 0,
        };
        intents.set(id, record);
        return { ...record };
      }),
      retrieve: vi.fn(async (id) => {
        const found = intents.get(id);
        if (!found) {
          const err = new Error(`No such payment_intent: ${id}`) as Error & {
            code: string;
            statusCode: number;
          };
          err.code = 'resource_missing';
          err.statusCode = 404;
          throw err;
        }
        return {
          ...found,
          latest_charge: { amount_refunded: found.refunded },
        };
      }),
      incrementAuthorization: vi.fn(async (id, params) => {
        const found = intents.get(id);
        if (!found) {
          throw new Error(`Missing intent ${id}`);
        }
        found.amount = params.amount;
        if (params.metadata) {
          found.metadata = { ...found.metadata, ...(params.metadata as Record<string, string>) };
        }
        return { ...found };
      }),
      capture: vi.fn(async (id, params) => {
        const found = intents.get(id);
        if (!found) {
          throw new Error(`Missing intent ${id}`);
        }
        const captureAmount = params?.amount_to_capture ?? found.amount;
        if (captureAmount > found.amount) {
          const err = new Error('Capture amount exceeds authorized amount') as Error & {
            code: string;
          };
          err.code = 'amount_too_large';
          throw err;
        }
        found.amount_received = captureAmount;
        found.status = 'succeeded';
        return { ...found };
      }),
      cancel: vi.fn(async (id) => {
        const found = intents.get(id);
        if (!found) {
          throw new Error(`Missing intent ${id}`);
        }
        found.status = 'canceled';
        return { ...found };
      }),
    },
    refunds: {
      create: vi.fn(async (params) => {
        const piId = typeof params.payment_intent === 'string' ? params.payment_intent : '';
        const found = intents.get(piId);
        if (!found) {
          throw new Error(`Missing intent ${piId}`);
        }
        const refundAmount = params.amount ?? found.amount_received - found.refunded;
        found.refunded += refundAmount;
        return {
          id: `re_${++seq}`,
          amount: refundAmount,
          status: 'succeeded',
        };
      }),
    },
    webhooks: {
      constructEvent: vi.fn((payload, header, secret) => {
        if (header !== 'sig_valid' || secret !== 'whsec_test') {
          throw new Error('No signatures found matching the expected signature for payload');
        }
        const raw = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
        return JSON.parse(raw) as Stripe.Event;
      }),
    },
  };

  return { client, intents };
}

describe('StripePaymentAdapter', () => {
  it('supports pre-auth hold, auto incrementAuthorization, capture, partial/full refunds, and tenant isolation', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      now: () => '2026-12-22T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_1',
      amountMinor: 2368,
      currency: 'USD',
      paymentMethodId: 'pm_card_visa',
      idempotencyKey: 'idem_hold_1',
    });
    expect(hold.status).toBe('authorized');
    expect(hold.authorizedAmountMinor).toBe(2368);
    expect(hold.capturedAmountMinor).toBe(0);
    expect(client.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 2368,
        currency: 'usd',
        capture_method: 'manual',
        confirm: true,
        metadata: expect.objectContaining({
          kinetik_tenant_id: 'tnt_metroride',
          kinetik_session_id: 'sess_1',
        }),
      }),
      { idempotencyKey: 'idem_hold_1' },
    );

    // Final metered fare + tip exceeds hold -> automatically calls incrementAuthorization
    const captured = await adapter.capture({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_1',
      paymentIntentId: hold.id,
      amountMinor: 3484,
      currency: 'USD',
      idempotencyKey: 'idem_cap_1',
    });
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledWith(
      hold.id,
      expect.objectContaining({ amount: 3484 }),
      { idempotencyKey: 'idem_cap_1:increment' },
    );
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(3484);

    // Partial refund
    const partial = await adapter.refund({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_1',
      paymentIntentId: hold.id,
      amountMinor: 484,
      reason: 'promo_credit',
    });
    expect(partial.status).toBe('captured');
    expect(partial.refundedAmountMinor).toBe(484);

    // Full remaining refund
    const full = await adapter.refund({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_1',
      paymentIntentId: hold.id,
    });
    expect(full.status).toBe('refunded');
    expect(full.refundedAmountMinor).toBe(3484);

    // Cross-tenant isolation on getPaymentIntent
    expect((await adapter.getPaymentIntent('tnt_metroride', hold.id))?.id).toBe(hold.id);
    expect(await adapter.getPaymentIntent('tnt_other', hold.id)).toBeNull();
    expect(await adapter.getPaymentIntent('tnt_metroride', 'pi_nonexistent')).toBeNull();
  });

  it('supports immediate capture, hold release, error mapping, and webhook verification', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: false,
      now: () => '2026-12-22T12:00:00Z',
    });

    const immediate = await adapter.capture({
      tenantId: 'tnt_retail',
      sessionId: 'sess_retail',
      paymentMethodId: 'pm_apple_pay',
      amountMinor: 12000,
      currency: 'USD',
    });
    expect(immediate.status).toBe('captured');
    expect(immediate.capturedAmountMinor).toBe(12000);

    const hold = await adapter.createHold({
      tenantId: 'tnt_ride',
      sessionId: 'sess_cancel',
      paymentMethodId: 'pm_card',
      amountMinor: 1500,
      currency: 'USD',
    });

    // With autoIncrementAuthorization: false, over-capture throws mapped PAYMENT_FAILED
    await expect(
      adapter.capture({
        tenantId: 'tnt_ride',
        sessionId: 'sess_cancel',
        paymentIntentId: hold.id,
        amountMinor: 2000,
        currency: 'USD',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_FAILED' });

    const released = await adapter.releaseHold({
      tenantId: 'tnt_ride',
      sessionId: 'sess_cancel',
      paymentIntentId: hold.id,
    });
    expect(released.status).toBe('released');

    // Webhook verification
    const eventPayload = JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded' });
    expect(adapter.verifyWebhookEvent(eventPayload, 'sig_valid', 'whsec_test').id).toBe('evt_1');
    expect(() => adapter.verifyWebhookEvent(eventPayload, 'sig_bad', 'whsec_test')).toThrow(
      KinetikError,
    );
  });

  it('integrates cleanly with @maetek/kinetik-server for hold -> metered increment & capture', async () => {
    const { client } = createMockStripeClient();
    const storage = new MemoryStorageAdapter();
    const payments = new StripePaymentAdapter({ client, now: () => '2026-12-22T08:00:00Z' });
    const eventBus = new MemoryEventBusAdapter();

    const product: OnDemandService = {
      id: 'prod_ride',
      tenantId: 'tnt_metroride',
      slug: 'ride-standard',
      name: 'Ride Standard',
      archetype: 'on_demand_service',
      baseCurrency: 'USD',
      defaultRuleSetId: 'rs_ride',
      defaultWorkflowId: 'wf_ride',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: {
        requiresOperatorMatch: true,
        requiresOriginDestination: false,
        supportsLiveMetering: true,
      },
    };
    const ruleSet: RuleSet = {
      id: 'rs_ride',
      tenantId: 'tnt_metroride',
      name: 'Ride Pricing',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'base',
          name: 'Base + Distance',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [
            { type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 400 },
            {
              type: 'add_per_unit',
              code: 'DIST',
              label: 'Distance',
              fact: 'metrics.distanceMiles',
              rateMinor: 200,
            },
          ],
        },
      ],
    };
    const workflow: CheckoutWorkflow = {
      id: 'wf_ride',
      tenantId: 'tnt_metroride',
      name: 'Ride Flow',
      version: 1,
      initialState: 'Quote',
      states: {
        Quote: {
          id: 'Quote',
          label: 'Quote',
          terminal: false,
          uiStepSchema: { stepType: 'payment_authorization' },
          transitions: [
            {
              event: 'AUTHORIZE',
              target: 'InProgress',
              allowedActors: ['customer'],
              effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
            },
          ],
        },
        InProgress: {
          id: 'InProgress',
          label: 'In Progress',
          terminal: false,
          uiStepSchema: { stepType: 'live_fulfillment' },
          transitions: [
            {
              event: 'COMPLETE',
              target: 'Done',
              allowedActors: ['operator'],
              effects: [{ type: 'RECALCULATE_FINAL_QUOTE' }, { type: 'CAPTURE_PAYMENT' }],
            },
          ],
        },
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'post_fulfillment' },
          transitions: [],
        },
      },
    };

    await storage.saveProduct('tnt_metroride', product);
    await storage.saveRuleSet('tnt_metroride', ruleSet);
    await storage.saveWorkflow('tnt_metroride', workflow);

    let role: 'customer' | 'operator' = 'customer';
    const server = createKinetikServer({
      storage,
      payments,
      eventBus,
      now: () => '2026-12-22T08:00:00Z',
      allowClientPricingContext: true,
      auth: {
        verifyRequest: () => ({ userId: 'u_1', role, tenantId: 'tnt_metroride' }),
      },
    });

    const quoteRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productSlug: 'ride-standard', metrics: { distanceMiles: 3 } }),
    });
    const quoteId = ((await quoteRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sessRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sessRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    // Customer holds 400 + 3*200 = 1000
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'AUTHORIZE', payload: { paymentMethodId: 'pm_card' } }),
    });

    // Operator completes 6 miles + 250 tip = 400 + 1200 + 250 = 1850
    role = 'operator';
    const doneRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE',
        payload: { actualDistanceMiles: 6, tipMinor: 250 },
      }),
    });
    expect(doneRes.status).toBe(200);
    const doneJson = (await doneRes.json()) as {
      data: { session: { context: { capturedAmountMinor: number; paymentStatus: string } } };
    };
    expect(doneJson.data.session.context.paymentStatus).toBe('captured');
    expect(doneJson.data.session.context.capturedAmountMinor).toBe(1850);
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);
  });
});

describe('StripePaymentAdapter unsuccessful outcomes', () => {
  const input = {
    tenantId: 'tnt_1',
    sessionId: 'sess_1',
    amountMinor: 1000,
    currency: 'USD',
    paymentMethodId: 'pm_1',
  };

  function intent(status: string): StripePaymentIntentLike {
    return {
      id: 'pi_1',
      amount: 1000,
      amount_received: status === 'succeeded' ? 1000 : 0,
      currency: 'usd',
      status,
      payment_method: 'pm_1',
      created: 1766390400,
    };
  }

  it.each(['createHold', 'capture'] as const)(
    '%s returns the client secret when the customer must authenticate',
    async (operation) => {
      const { client } = createMockStripeClient();
      const create = vi.fn(async (_params: Stripe.PaymentIntentCreateParams) => ({
        ...intent('requires_action'),
        client_secret: 'pi_1_secret',
      }));
      client.paymentIntents.create = create;
      const cancel = vi.fn(async () => intent('canceled'));
      client.paymentIntents.cancel = cancel;
      const adapter = new StripePaymentAdapter({ client });
      expect(await adapter[operation](input)).toMatchObject({
        status: 'requires_action',
        clientSecret: 'pi_1_secret',
        capturedAmountMinor: 0,
      });
      expect(create.mock.calls[0]?.[0]).toMatchObject({ confirm: true, use_stripe_sdk: true });
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['requires_capture', 'authorized'],
    ['succeeded', 'captured'],
    ['requires_payment_method', 'failed'],
    ['processing', 'processing'],
    ['canceled', 'released'],
  ])('reads %s back as %s, without a client secret', async (stripeStatus, status) => {
    const { client } = createMockStripeClient();
    client.paymentIntents.retrieve = async () => ({
      ...intent(stripeStatus),
      client_secret: 'pi_1_secret',
    });
    const record = await new StripePaymentAdapter({ client }).getPaymentIntent('tnt_1', 'pi_1');
    expect(record?.status).toBe(status);
    expect(record).not.toHaveProperty('clientSecret');
  });

  it('reports a payment that is still processing as indeterminate until it settles', async () => {
    const { client } = createMockStripeClient();
    let settled = 'processing';
    client.paymentIntents.create = async () => intent('processing');
    client.paymentIntents.retrieve = async () => intent(settled);
    const adapter = new StripePaymentAdapter({ client });
    await expect(adapter.capture(input)).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    settled = 'succeeded';
    expect((await adapter.capture(input)).status).toBe('captured');
  });

  it.each([
    [{ type: 'StripeConnectionError' }, 'PAYMENT_INDETERMINATE'],
    [{ type: 'StripeAPIError', statusCode: 500 }, 'PAYMENT_INDETERMINATE'],
    [{ code: 'idempotency_key_in_use', statusCode: 409 }, 'PAYMENT_INDETERMINATE'],
    [{ type: 'StripeCardError', code: 'card_declined', statusCode: 402 }, 'PAYMENT_FAILED'],
  ])('maps %j to %s', async (fields, code) => {
    const { client } = createMockStripeClient();
    client.paymentIntents.create = async () => {
      throw Object.assign(new Error('stripe error'), fields);
    };
    const adapter = new StripePaymentAdapter({ client });
    await expect(adapter.createHold(input)).rejects.toMatchObject({ code });
  });

  it('treats createHold unexpectedly returning succeeded as indeterminate without canceling', async () => {
    const { client } = createMockStripeClient();
    client.paymentIntents.create = async () => intent('succeeded');
    const cancel = vi.fn(async () => intent('canceled'));
    client.paymentIntents.cancel = cancel;
    const adapter = new StripePaymentAdapter({ client });
    await expect(adapter.createHold(input)).rejects.toMatchObject({
      code: 'PAYMENT_INDETERMINATE',
    });
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('StripePaymentAdapter.parseWebhook', () => {
  // The real SDK, so that the signature check is not mocked. It makes no network requests.
  const stripe = new Stripe('sk_test_unused');
  const secret = 'whsec_test_secret';
  const adapter = new StripePaymentAdapter({ apiKey: 'sk_test_unused', webhookSecret: secret });

  function request(type: string, metadata: Record<string, string>, signingSecret = secret) {
    const body = JSON.stringify({
      id: 'evt_1',
      object: 'event',
      type,
      data: { object: { id: 'pi_1', object: 'payment_intent', metadata } },
    });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: signingSecret,
    });
    return {
      body,
      getHeader: (name: string) => (name === 'stripe-signature' ? signature : undefined),
    };
  }
  const metadata = { kinetik_tenant_id: 'tnt_1', kinetik_session_id: 'sess_1' };

  it('identifies the payment of a signed event', () => {
    for (const type of [
      'payment_intent.succeeded',
      'payment_intent.amount_capturable_updated',
      'payment_intent.payment_failed',
      'payment_intent.canceled',
    ]) {
      expect(adapter.parseWebhook(request(type, metadata))).toEqual({
        tenantId: 'tnt_1',
        sessionId: 'sess_1',
        paymentIntentId: 'pi_1',
      });
    }
  });

  it('ignores other events and payments it did not create', () => {
    expect(adapter.parseWebhook(request('payment_intent.created', metadata))).toBeNull();
    expect(adapter.parseWebhook(request('payment_intent.succeeded', {}))).toBeNull();
  });

  it('rejects forged, altered, and unsigned events', () => {
    const valid = request('payment_intent.succeeded', metadata);
    for (const forged of [
      request('payment_intent.succeeded', metadata, 'whsec_wrong'),
      { ...valid, body: valid.body.replace('sess_1', 'sess_2') },
      { ...valid, getHeader: () => undefined },
    ]) {
      expect(() => adapter.parseWebhook(forged)).toThrow(
        expect.objectContaining({ code: 'WEBHOOK_SIGNATURE_INVALID' }),
      );
    }
    const unconfigured = new StripePaymentAdapter({ apiKey: 'sk_test_unused' });
    expect(() => unconfigured.parseWebhook(valid)).toThrow(/webhookSecret/);
  });

  it('forwards paymentCustomerId to Stripe paymentIntents.create on hold and direct capture', async () => {
    const { client } = createMockStripeClient();
    const stripeAdapter = new StripePaymentAdapter({ client });

    await stripeAdapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_cust_1',
      amountMinor: 1500,
      currency: 'USD',
      paymentMethodId: 'pm_card_1',
      paymentCustomerId: 'cus_abc123',
    });

    await stripeAdapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_cust_2',
      amountMinor: 2500,
      currency: 'USD',
      paymentMethodId: 'pm_card_2',
      paymentCustomerId: 'cus_xyz789',
    });

    expect(client.paymentIntents.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ customer: 'cus_abc123', capture_method: 'manual' }),
      undefined,
    );
    expect(client.paymentIntents.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ customer: 'cus_xyz789', capture_method: 'automatic' }),
      undefined,
    );
  });
});
