import { MemoryEventBusAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutWorkflow,
  KinetikError,
  type OnDemandService,
  type RuleSet,
} from '@maetek/kinetik-core';
import { createKinetikServer, mapErrorToHttp } from '@maetek/kinetik-server';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import {
  type StripeChargeCardDetailsLike,
  type StripeClientLike,
  StripePaymentAdapter,
  type StripePaymentIntentLike,
} from '../src/index';

interface MockCardProfile {
  supportsIncrement?: boolean;
  declineIncrement?: boolean;
  overcaptureMultiplier?: number;
}

interface MockStripeOptions {
  defaultCard?: MockCardProfile;
  cardProfiles?: Record<string, MockCardProfile>;
}

interface MockIntentRecord extends StripePaymentIntentLike {
  refunded: number;
  cardProfile: MockCardProfile;
  requestedIncrement: boolean;
  requestedOvercapture: boolean;
}

function resolveCardDetails(record: MockIntentRecord): StripeChargeCardDetailsLike {
  const incAvailable = record.requestedIncrement && record.cardProfile.supportsIncrement !== false;
  const overcapMult = record.cardProfile.overcaptureMultiplier;
  const overcapAvailable =
    record.requestedOvercapture && typeof overcapMult === 'number' && overcapMult > 1;
  return {
    incremental_authorization: {
      status: incAvailable ? 'available' : 'unavailable',
    },
    overcapture: {
      status: overcapAvailable ? 'available' : 'unavailable',
      maximum_amount_capturable: overcapAvailable
        ? Math.floor(record.amount * overcapMult)
        : record.amount,
    },
  };
}

function stripeHttpError(
  message: string,
  fields: { type: string; code: string; statusCode: number },
): Error & { type: string; code: string; statusCode: number } {
  return Object.assign(new Error(message), fields);
}

function createMockStripeClient(options: MockStripeOptions = {}) {
  const intents = new Map<string, MockIntentRecord>();
  const idempotencyRecords = new Map<string, { payload: string; result: unknown }>();
  let seq = 0;

  const builtInProfiles: Record<string, MockCardProfile> = {
    pm_card_debit_incrementalAuthAuthorized: {
      supportsIncrement: true,
      declineIncrement: false,
    },
    pm_card_credit_disableEnterpriseCardFeatures: {
      supportsIncrement: false,
    },
    ...options.cardProfiles,
  };

  function resolveProfile(paymentMethodId: string): MockCardProfile {
    return (
      builtInProfiles[paymentMethodId] ??
      options.defaultCard ?? {
        supportsIncrement: true,
        declineIncrement: false,
      }
    );
  }

  function withIdempotency<T>(
    key: string | undefined,
    op: string,
    params: unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    if (!key) {
      return run();
    }
    const payload = JSON.stringify({ op, params });
    const existing = idempotencyRecords.get(key);
    if (existing) {
      if (existing.payload !== payload) {
        return Promise.reject(
          stripeHttpError(
            `Keys for idempotent requests can only be used with the same parameters they were first used with (${key})`,
            { type: 'StripeIdempotencyError', code: 'idempotency_error', statusCode: 400 },
          ),
        );
      }
      return Promise.resolve(structuredClone(existing.result) as T);
    }
    return run().then((result) => {
      idempotencyRecords.set(key, { payload, result: structuredClone(result) });
      return result;
    });
  }

  function toPublicIntent(record: MockIntentRecord): StripePaymentIntentLike {
    const {
      refunded,
      cardProfile: _profile,
      requestedIncrement: _reqInc,
      requestedOvercapture: _reqOver,
      ...rest
    } = record;
    return {
      ...rest,
      latest_charge: {
        amount_refunded: refunded,
        payment_method_details: {
          card: resolveCardDetails(record),
        },
      },
    };
  }

  const client: StripeClientLike = {
    paymentIntents: {
      create: vi.fn(async (params, reqOptions) =>
        withIdempotency(reqOptions?.idempotencyKey, 'create', params, async () => {
          const id = `pi_stripe_${++seq}`;
          const isManual = params.capture_method === 'manual';
          const pmId =
            typeof params.payment_method === 'string' ? params.payment_method : 'pm_default';
          const cardOpts = params.payment_method_options?.card;
          const record: MockIntentRecord = {
            id,
            amount: params.amount,
            amount_received: isManual ? 0 : params.amount,
            currency: params.currency,
            status: isManual ? 'requires_capture' : 'succeeded',
            payment_method: pmId,
            metadata: (params.metadata as Record<string, string>) ?? {},
            created: 1766390400,
            refunded: 0,
            cardProfile: resolveProfile(pmId),
            requestedIncrement: cardOpts?.request_incremental_authorization === 'if_available',
            requestedOvercapture: cardOpts?.request_overcapture === 'if_available',
          };
          intents.set(id, record);
          return toPublicIntent(record);
        }),
      ),
      retrieve: vi.fn(async (id) => {
        const found = intents.get(id);
        if (!found) {
          throw stripeHttpError(`No such payment_intent: ${id}`, {
            type: 'StripeInvalidRequestError',
            code: 'resource_missing',
            statusCode: 404,
          });
        }
        return toPublicIntent(found);
      }),
      incrementAuthorization: vi.fn(async (id, params, reqOptions) =>
        withIdempotency(
          reqOptions?.idempotencyKey,
          'incrementAuthorization',
          { id, params },
          async () => {
            const found = intents.get(id);
            if (!found) {
              throw stripeHttpError(`Missing intent ${id}`, {
                type: 'StripeInvalidRequestError',
                code: 'resource_missing',
                statusCode: 404,
              });
            }
            const details = resolveCardDetails(found);
            if (details.incremental_authorization?.status !== 'available') {
              throw stripeHttpError(
                'This PaymentIntent is not eligible for incremental authorization',
                {
                  type: 'StripeInvalidRequestError',
                  code: 'payment_intent_invalid_parameter',
                  statusCode: 400,
                },
              );
            }
            if (found.cardProfile.declineIncrement) {
              throw stripeHttpError('Your card was declined for the incremental authorization.', {
                type: 'StripeCardError',
                code: 'card_declined',
                statusCode: 402,
              });
            }
            found.amount = params.amount;
            if (params.metadata) {
              found.metadata = {
                ...found.metadata,
                ...(params.metadata as Record<string, string>),
              };
            }
            return toPublicIntent(found);
          },
        ),
      ),
      capture: vi.fn(async (id, params, reqOptions) =>
        withIdempotency(reqOptions?.idempotencyKey, 'capture', { id, params }, async () => {
          const found = intents.get(id);
          if (!found) {
            throw stripeHttpError(`Missing intent ${id}`, {
              type: 'StripeInvalidRequestError',
              code: 'resource_missing',
              statusCode: 404,
            });
          }
          const captureAmount = params?.amount_to_capture ?? found.amount;
          const details = resolveCardDetails(found);
          const maxCapturable =
            details.overcapture?.status === 'available'
              ? details.overcapture.maximum_amount_capturable
              : found.amount;
          if (captureAmount > maxCapturable) {
            throw stripeHttpError('Capture amount exceeds authorized amount', {
              type: 'StripeInvalidRequestError',
              code: 'amount_too_large',
              statusCode: 400,
            });
          }
          found.amount_received = captureAmount;
          found.status = 'succeeded';
          return toPublicIntent(found);
        }),
      ),
      cancel: vi.fn(async (id) => {
        const found = intents.get(id);
        if (!found) {
          throw new Error(`Missing intent ${id}`);
        }
        found.status = 'canceled';
        return toPublicIntent(found);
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
    customers: {
      create: vi.fn(async (params, reqOptions) =>
        withIdempotency(reqOptions?.idempotencyKey, 'customers.create', params, async () => ({
          id: `cus_stripe_${++seq}`,
          metadata: (params.metadata as Record<string, string>) ?? {},
        })),
      ),
    },
  };

  return { client, intents };
}

function createMeteredServerFixture(options: {
  client: StripeClientLike;
  holdBufferPercent?: number;
  autoIncrementAuthorization?: boolean;
  allowOvercapture?: boolean;
  onExceededHold?: 'capture_authorized' | 'fail';
  collectShortfall?: boolean;
}) {
  const storage = new MemoryStorageAdapter();
  const payments = new StripePaymentAdapter({
    client: options.client,
    autoIncrementAuthorization: options.autoIncrementAuthorization,
    allowOvercapture: options.allowOvercapture,
    onExceededHold: options.onExceededHold,
    now: () => '2026-12-22T08:00:00Z',
  });
  const eventBus = new MemoryEventBusAdapter();

  const product: OnDemandService = {
    id: 'prod_ride',
    tenantId: 'tnt_metroride',
    slug: 'ride-standard',
    name: 'Ride Standard',
    version: 1,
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
            effects: [
              options.holdBufferPercent !== undefined
                ? {
                    type: 'CREATE_PAYMENT_HOLD',
                    params: { holdBufferPercent: options.holdBufferPercent },
                  }
                : { type: 'CREATE_PAYMENT_HOLD' },
            ],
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
            target: 'FinalCaptureAndTip',
            allowedActors: ['operator'],
            effects: [
              { type: 'ASSIGN_OPERATOR' },
              { type: 'RECALCULATE_FINAL_QUOTE' },
              { type: 'CAPTURE_PAYMENT' },
              ...(options.collectShortfall
                ? [
                    {
                      type: 'COLLECT_PAYMENT_SHORTFALL' as const,
                      params: { onFailure: 'record_shortfall' },
                    },
                  ]
                : []),
            ],
          },
        ],
      },
      FinalCaptureAndTip: {
        id: 'FinalCaptureAndTip',
        label: 'Final Capture & Tip',
        terminal: true,
        uiStepSchema: { stepType: 'post_fulfillment' },
        transitions: [],
      },
    },
  };

  let role: 'customer' | 'operator' = 'customer';

  const setup = async () => {
    await storage.saveProduct('tnt_metroride', product);
    await storage.saveRuleSet('tnt_metroride', ruleSet);
    await storage.saveWorkflow('tnt_metroride', workflow);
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
    return {
      server,
      eventBus,
      setRole: (next: 'customer' | 'operator') => {
        role = next;
      },
    };
  };

  return { setup };
}

describe('StripePaymentAdapter', () => {
  it('omits incremental authorization and overcapture options by default on createHold', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      now: () => '2026-12-24T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_default_hold',
      amountMinor: 1000,
      currency: 'USD',
      paymentMethodId: 'pm_card_visa',
      idempotencyKey: 'idem_default_hold_1',
    });

    expect(hold.status).toBe('authorized');
    const createCallParams = vi.mocked(client.paymentIntents.create).mock.calls[0]?.[0];
    expect(createCallParams).not.toHaveProperty('payment_method_options');

    const captured = await adapter.capture({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_default_hold',
      paymentIntentId: hold.id,
      amountMinor: 1500,
      currency: 'USD',
      idempotencyKey: 'idem_default_cap_1',
    });
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(1000);
    expect(captured.shortfallMinor).toBe(500);
  });

  it('maps Stripe feature-ineligibility 400 error to PAYMENT_CONFIGURATION_ERROR', async () => {
    const { client } = createMockStripeClient();
    client.paymentIntents.create = vi.fn(async () => {
      throw stripeHttpError('This account is not eligible for the requested card features', {
        type: 'StripeInvalidRequestError',
        code: 'payment_intent_invalid_parameter',
        statusCode: 400,
      });
    });

    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      now: () => '2026-12-24T12:00:00Z',
    });

    let thrown: unknown;
    try {
      await adapter.createHold({
        tenantId: 'tnt_metroride',
        sessionId: 'sess_ineligible',
        amountMinor: 1000,
        currency: 'USD',
        paymentMethodId: 'pm_card_visa',
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(KinetikError);
    expect(thrown).toMatchObject({
      code: 'PAYMENT_CONFIGURATION_ERROR',
      message: expect.stringMatching(/not eligible for the requested card features/i),
    });
    expect(mapErrorToHttp(thrown).status).toBe(502);
  });

  it('provisions a Stripe customer via ensureCustomer with idempotency key', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      now: () => '2026-12-24T12:00:00Z',
    });

    const record = await adapter.ensureCustomer({
      tenantId: 'tnt_metroride',
      customerId: 'cust_42',
      email: 'rider@example.com',
      name: 'Ada Rider',
      phone: '+15551234567',
      idempotencyKey: 'idem_cus_42',
      metadata: { tier: 'gold' },
    });
    const replayed = await adapter.ensureCustomer({
      tenantId: 'tnt_metroride',
      customerId: 'cust_42',
      email: 'rider@example.com',
      name: 'Ada Rider',
      phone: '+15551234567',
      idempotencyKey: 'idem_cus_42',
      metadata: { tier: 'gold' },
    });

    expect(record).toEqual({
      provider: 'stripe',
      paymentCustomerId: 'cus_stripe_1',
    });
    expect(replayed).toEqual(record);
    expect(client.customers?.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'rider@example.com',
        name: 'Ada Rider',
        phone: '+15551234567',
        metadata: expect.objectContaining({
          kinetik_tenant_id: 'tnt_metroride',
          kinetik_customer_id: 'cust_42',
          tier: 'gold',
        }),
      }),
      { idempotencyKey: 'idem_cus_42' },
    );
  });

  it('supports pre-auth hold, auto incrementAuthorization, capture, partial/full refunds, and tenant isolation', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      allowOvercapture: true,
      now: () => '2026-12-22T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_metroride',
      sessionId: 'sess_1',
      amountMinor: 2368,
      currency: 'USD',
      paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized',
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
        payment_method_options: {
          card: {
            request_incremental_authorization: 'if_available',
            request_overcapture: 'if_available',
          },
        },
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
    expect(client.paymentIntents.retrieve).toHaveBeenCalledWith(hold.id, {
      expand: ['latest_charge'],
    });
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledWith(
      hold.id,
      expect.objectContaining({ amount: 3484 }),
      { idempotencyKey: 'idem_cap_1:increment' },
    );
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(3484);
    expect(captured.shortfallMinor).toBeUndefined();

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

  it('omits incremental/overcapture payment_method_options when disabled and throws PAYMENT_INCREMENT_UNAVAILABLE', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: false,
      onExceededHold: 'fail',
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
    expect(client.paymentIntents.create).toHaveBeenLastCalledWith(
      expect.not.objectContaining({
        payment_method_options: expect.anything(),
      }),
      undefined,
    );

    await expect(
      adapter.capture({
        tenantId: 'tnt_ride',
        sessionId: 'sess_cancel',
        paymentIntentId: hold.id,
        amountMinor: 2000,
        currency: 'USD',
      }),
    ).rejects.toMatchObject({
      code: 'PAYMENT_INCREMENT_UNAVAILABLE',
      details: expect.objectContaining({
        authorizedAmountMinor: 1500,
        requestedAmountMinor: 2000,
      }),
    });
    expect(client.paymentIntents.incrementAuthorization).not.toHaveBeenCalled();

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

  it('uses overcapture via :overcapture key when incremental auth is unavailable but overcapture covers the amount', async () => {
    const { client } = createMockStripeClient({
      cardProfiles: {
        pm_overcap_only: {
          supportsIncrement: false,
          overcaptureMultiplier: 1.2,
        },
      },
    });
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      allowOvercapture: true,
      now: () => '2026-12-22T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_oc',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_overcap_only',
    });

    const captured = await adapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_oc',
      paymentIntentId: hold.id,
      amountMinor: 2350, // <= 2400 (1.2x)
      currency: 'USD',
      idempotencyKey: 'idem_oc_1',
    });
    expect(client.paymentIntents.incrementAuthorization).not.toHaveBeenCalled();
    expect(client.paymentIntents.capture).toHaveBeenCalledWith(
      hold.id,
      expect.objectContaining({ amount_to_capture: 2350 }),
      { idempotencyKey: 'idem_oc_1:overcapture' },
    );
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(2350);
    expect(captured.shortfallMinor).toBeUndefined();
  });

  it('captures authorized hold with shortfallMinor when both increment and overcapture are unavailable', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      onExceededHold: 'capture_authorized',
      now: () => '2026-12-22T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_unavail',
      amountMinor: 2368,
      currency: 'USD',
      paymentMethodId: 'pm_card_credit_disableEnterpriseCardFeatures',
    });

    const captured = await adapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_unavail',
      paymentIntentId: hold.id,
      amountMinor: 3484,
      currency: 'USD',
      idempotencyKey: 'idem_unavail_1',
    });
    expect(client.paymentIntents.incrementAuthorization).not.toHaveBeenCalled();
    expect(client.paymentIntents.capture).toHaveBeenCalledWith(
      hold.id,
      expect.objectContaining({ amount_to_capture: 2368 }),
      { idempotencyKey: 'idem_unavail_1:capture_held' },
    );
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(2368);
    expect(captured.shortfallMinor).toBe(1116);
  });

  it('handles declined incremental auth: falls back to hold capture or throws PAYMENT_INCREMENT_DECLINED leaving hold intact', async () => {
    const { client } = createMockStripeClient({
      cardProfiles: {
        pm_decline_inc: {
          supportsIncrement: true,
          declineIncrement: true,
        },
      },
    });

    // Mode 1: capture_authorized
    const fallbackAdapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      onExceededHold: 'capture_authorized',
      now: () => '2026-12-22T12:00:00Z',
    });
    const hold1 = await fallbackAdapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_dec_1',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_decline_inc',
    });
    const cap1 = await fallbackAdapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_dec_1',
      paymentIntentId: hold1.id,
      amountMinor: 3000,
      currency: 'USD',
      idempotencyKey: 'idem_dec_1',
    });
    expect(cap1.status).toBe('captured');
    expect(cap1.capturedAmountMinor).toBe(2000);
    expect(cap1.shortfallMinor).toBe(1000);

    // Mode 2: fail (hold stays authorized & capturable at original amount)
    const strictAdapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      onExceededHold: 'fail',
      now: () => '2026-12-22T12:00:00Z',
    });
    const hold2 = await strictAdapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_dec_2',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_decline_inc',
    });
    await expect(
      strictAdapter.capture({
        tenantId: 'tnt_1',
        sessionId: 'sess_dec_2',
        paymentIntentId: hold2.id,
        amountMinor: 3000,
        currency: 'USD',
        idempotencyKey: 'idem_dec_2',
      }),
    ).rejects.toMatchObject({
      code: 'PAYMENT_INCREMENT_DECLINED',
      details: expect.objectContaining({
        authorizedAmountMinor: 2000,
        requestedAmountMinor: 3000,
        stripeCode: 'card_declined',
      }),
    });
    const stillAuthorized = await strictAdapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_dec_2',
      paymentIntentId: hold2.id,
      amountMinor: 2000,
      currency: 'USD',
      idempotencyKey: 'idem_dec_2_retry',
    });
    expect(stillAuthorized.status).toBe('captured');
    expect(stillAuthorized.capturedAmountMinor).toBe(2000);
  });

  it('rethrows PAYMENT_INDETERMINATE when incrementAuthorization hits a connection error without falling back', async () => {
    const { client } = createMockStripeClient();
    client.paymentIntents.incrementAuthorization = vi.fn(async () => {
      throw Object.assign(new Error('network reset'), { type: 'StripeConnectionError' });
    });
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      onExceededHold: 'capture_authorized',
      now: () => '2026-12-22T12:00:00Z',
    });
    const hold = await adapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_indet',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized',
    });

    await expect(
      adapter.capture({
        tenantId: 'tnt_1',
        sessionId: 'sess_indet',
        paymentIntentId: hold.id,
        amountMinor: 3000,
        currency: 'USD',
        idempotencyKey: 'idem_indet_1',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(client.paymentIntents.capture).not.toHaveBeenCalled();
  });

  it('does not increment twice when retrying after incrementAuthorization succeeded but capture timed out', async () => {
    const { client } = createMockStripeClient();
    const realCapture = client.paymentIntents.capture;
    let firstAttempt = true;
    client.paymentIntents.capture = vi.fn(async (id, params, reqOptions) => {
      if (firstAttempt) {
        firstAttempt = false;
        throw Object.assign(new Error('timeout'), { type: 'StripeConnectionError' });
      }
      return realCapture(id, params, reqOptions);
    });

    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      now: () => '2026-12-22T12:00:00Z',
    });
    const hold = await adapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_retry',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized',
    });

    await expect(
      adapter.capture({
        tenantId: 'tnt_1',
        sessionId: 'sess_retry',
        paymentIntentId: hold.id,
        amountMinor: 3000,
        currency: 'USD',
        idempotencyKey: 'idem_retry_1',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);

    // Retry sees authorized amount is already 3000 -> skips incrementAuthorization and captures
    const retried = await adapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_retry',
      paymentIntentId: hold.id,
      amountMinor: 3000,
      currency: 'USD',
      idempotencyKey: 'idem_retry_1',
    });
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);
    expect(retried.status).toBe('captured');
    expect(retried.capturedAmountMinor).toBe(3000);
  });

  it('never attempts incrementAuthorization when final amount is at or below hold', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({ client, now: () => '2026-12-22T12:00:00Z' });
    const hold = await adapter.createHold({
      tenantId: 'tnt_1',
      sessionId: 'sess_eq',
      amountMinor: 2500,
      currency: 'USD',
      paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized',
    });

    const captured = await adapter.capture({
      tenantId: 'tnt_1',
      sessionId: 'sess_eq',
      paymentIntentId: hold.id,
      amountMinor: 2200,
      currency: 'USD',
    });
    expect(client.paymentIntents.incrementAuthorization).not.toHaveBeenCalled();
    expect(captured.capturedAmountMinor).toBe(2200);
  });

  it('integrates with @maetek/kinetik-server: hold buffer avoids increment for small overruns', async () => {
    const { client } = createMockStripeClient();
    const { server, setRole } = await createMeteredServerFixture({
      client,
      holdBufferPercent: 20,
    }).setup();

    // Quoted: 400 + 3*200 = 1000; 20% buffer -> held: 1200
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

    const authRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'AUTHORIZE',
        payload: { paymentMethodId: 'pm_card_credit_disableEnterpriseCardFeatures' },
      }),
    });
    const authJson = (await authRes.json()) as {
      data: { session: { context: { authorizedAmountMinor: number } } };
    };
    expect(authJson.data.session.context.authorizedAmountMinor).toBe(1200);

    // Final charge: 400 + 3.75*200 = 1150 (15% over quote, fits inside 20% buffer)
    setRole('operator');
    const doneRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE',
        payload: { actualDistanceMiles: 3.75 },
      }),
    });
    expect(doneRes.status).toBe(200);
    const doneJson = (await doneRes.json()) as {
      data: {
        session: { context: { capturedAmountMinor: number; paymentShortfallMinor?: number } };
      };
    };
    expect(doneJson.data.session.context.capturedAmountMinor).toBe(1150);
    expect(doneJson.data.session.context.paymentShortfallMinor).toBeUndefined();
    expect(client.paymentIntents.incrementAuthorization).not.toHaveBeenCalled();
  });

  it('integrates with @maetek/kinetik-server: hold -> metered increment & capture reaches FinalCaptureAndTip', async () => {
    const { client } = createMockStripeClient();
    const { server, setRole } = await createMeteredServerFixture({
      client,
      autoIncrementAuthorization: true,
    }).setup();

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

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'AUTHORIZE',
        payload: { paymentMethodId: 'pm_card_debit_incrementalAuthAuthorized' },
      }),
    });

    setRole('operator');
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
      data: {
        toState: string;
        session: { context: { capturedAmountMinor: number; paymentStatus: string } };
      };
    };
    expect(doneJson.data.toState).toBe('FinalCaptureAndTip');
    expect(doneJson.data.session.context.paymentStatus).toBe('captured');
    expect(doneJson.data.session.context.capturedAmountMinor).toBe(1850);
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);
  });

  it('integrates with @maetek/kinetik-server: non-supporting card records shortfall and emits SSE shortfallMinor', async () => {
    const { client } = createMockStripeClient();
    const { server, eventBus, setRole } = await createMeteredServerFixture({
      client,
      onExceededHold: 'capture_authorized',
    }).setup();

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

    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const unsubscribe = eventBus.subscribe('tnt_metroride', sessionId, (evt) => {
      events.push({ type: evt.type, data: evt.data });
    });

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'AUTHORIZE',
        payload: { paymentMethodId: 'pm_card_credit_disableEnterpriseCardFeatures' },
      }),
    });

    setRole('operator');
    const doneRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE',
        payload: { actualDistanceMiles: 6, tipMinor: 250 },
      }),
    });
    unsubscribe();

    expect(doneRes.status).toBe(200);
    const doneJson = (await doneRes.json()) as {
      data: {
        toState: string;
        session: {
          context: {
            capturedAmountMinor: number;
            paymentShortfallMinor: number;
            paymentStatus: string;
          };
        };
      };
    };
    expect(doneJson.data.toState).toBe('FinalCaptureAndTip');
    expect(doneJson.data.session.context.paymentStatus).toBe('captured');
    expect(doneJson.data.session.context.capturedAmountMinor).toBe(1000);
    expect(doneJson.data.session.context.paymentShortfallMinor).toBe(850);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'payment.updated',
        data: expect.objectContaining({
          status: 'captured',
          capturedAmountMinor: 1000,
          shortfallMinor: 850,
          requestedAmountMinor: 1850,
        }),
      }),
    );
  });

  it('integrates with @maetek/kinetik-server: onExceededHold="fail" returns HTTP 402 PAYMENT_INCREMENT_UNAVAILABLE and rolls back', async () => {
    const { client } = createMockStripeClient();
    const { server, setRole } = await createMeteredServerFixture({
      client,
      onExceededHold: 'fail',
    }).setup();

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

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'AUTHORIZE',
        payload: { paymentMethodId: 'pm_card_credit_disableEnterpriseCardFeatures' },
      }),
    });

    setRole('operator');
    const failRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE',
        payload: { actualDistanceMiles: 6, tipMinor: 250 },
      }),
    });
    expect(failRes.status).toBe(402);
    const failJson = (await failRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(failJson.error.code).toBe('PAYMENT_INCREMENT_UNAVAILABLE');

    // Session rolled back to InProgress and can still complete at the authorized hold
    const retryRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE',
        payload: { actualDistanceMiles: 3, tipMinor: 0 },
      }),
    });
    expect(retryRes.status).toBe(200);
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
      let caught: unknown;
      try {
        adapter.parseWebhook(forged);
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({
        code: 'WEBHOOK_SIGNATURE_INVALID',
        message: 'Invalid webhook signature.',
      });
      const descriptor = Object.getOwnPropertyDescriptor(caught as object, 'cause');
      expect(descriptor?.enumerable).toBe(false);
      expect(descriptor?.value).toBeInstanceOf(Error);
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

describe('StripePaymentAdapter error sanitization', () => {
  const holdInput = {
    tenantId: 'tnt_secret_tenant',
    sessionId: 'sess_abc123',
    amountMinor: 2500,
    currency: 'USD' as const,
    paymentMethodId: 'pm_secret_card',
    idempotencyKey: 'sess_abc123:CREATE_PAYMENT_HOLD:0',
  };

  it.each([
    [
      'StripeInvalidRequestError (resource_missing)',
      () =>
        stripeHttpError('No such customer: cus_leak999 on pi_leak888', {
          type: 'StripeInvalidRequestError',
          code: 'resource_missing',
          statusCode: 404,
        }),
      'PAYMENT_NOT_FOUND',
      404,
    ],
    [
      'StripeInvalidRequestError (400)',
      () =>
        stripeHttpError(
          'Cannot confirm pi_leak888 with pm_leak777 for cus_leak999 (sess_abc123:CREATE_PAYMENT_HOLD:0)',
          {
            type: 'StripeInvalidRequestError',
            code: 'payment_intent_invalid_parameter',
            statusCode: 400,
          },
        ),
      'PAYMENT_FAILED',
      402,
    ],
    [
      'StripeIdempotencyError',
      () =>
        stripeHttpError(
          'Keys for idempotent requests can only be used with the same parameters they were first used with (sess_abc123:CREATE_PAYMENT_HOLD:0)',
          {
            type: 'StripeIdempotencyError',
            code: 'idempotency_error',
            statusCode: 400,
          },
        ),
      'PAYMENT_INDETERMINATE',
      503,
    ],
    [
      'StripeAPIError',
      () =>
        stripeHttpError('Internal Stripe failure on pi_leak888 for cus_leak999', {
          type: 'StripeAPIError',
          code: 'api_error',
          statusCode: 500,
        }),
      'PAYMENT_INDETERMINATE',
      503,
    ],
    [
      'StripeConnectionError',
      () =>
        stripeHttpError('Connection reset talking to Stripe for pm_leak777', {
          type: 'StripeConnectionError',
          code: 'connection_error',
          statusCode: 0,
        }),
      'PAYMENT_INDETERMINATE',
      503,
    ],
    [
      'StripeAuthenticationError',
      () =>
        stripeHttpError('Invalid API Key provided: sk_live_leak123 for cus_leak999', {
          type: 'StripeAuthenticationError',
          code: 'invalid_api_key',
          statusCode: 401,
        }),
      'PAYMENT_CONFIGURATION_ERROR',
      502,
    ],
  ])(
    'sanitizes %s while preserving raw error on non-enumerable cause',
    async (_label, makeError, expectedCode, expectedStatus) => {
      const { client } = createMockStripeClient();
      const rawError = makeError();
      client.paymentIntents.create = vi.fn(async () => {
        throw rawError;
      });
      const adapter = new StripePaymentAdapter({ client });

      let thrown: unknown;
      try {
        await adapter.createHold(holdInput);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(KinetikError);
      const err = thrown as KinetikError;
      expect(err.code).toBe(expectedCode);
      expect(err.cause).toBe(rawError);
      expect(Object.keys(err)).not.toContain('cause');
      expect(JSON.stringify(err)).not.toContain('cause');

      const mapped = mapErrorToHttp(err);
      expect(mapped.status).toBe(expectedStatus);
      const serialized = JSON.stringify(mapped.body);
      expect(serialized).not.toContain('cus_leak999');
      expect(serialized).not.toContain('pi_leak888');
      expect(serialized).not.toContain('pm_leak777');
      expect(serialized).not.toContain('sk_live_leak123');
      expect(serialized).not.toContain('sess_abc123:CREATE_PAYMENT_HOLD:0');
      expect(serialized).not.toContain(rawError.message);
      expect(serialized).not.toContain('cause');
    },
  );

  it('sanitizes StripeConnectionError even when statusCode is undefined', async () => {
    const { client } = createMockStripeClient();
    const rawError = Object.assign(new Error('socket hang up for pm_leak777'), {
      type: 'StripeConnectionError',
    });
    client.paymentIntents.create = vi.fn(async () => {
      throw rawError;
    });
    const adapter = new StripePaymentAdapter({ client });

    let thrown: unknown;
    try {
      await adapter.createHold(holdInput);
    } catch (err) {
      thrown = err;
    }

    const err = thrown as KinetikError;
    expect(err.code).toBe('PAYMENT_INDETERMINATE');
    expect(err.cause).toBe(rawError);
    expect(JSON.stringify(mapErrorToHttp(err).body)).not.toContain('pm_leak777');
    expect(JSON.stringify(mapErrorToHttp(err).body)).not.toContain('socket hang up');
  });

  it.each([
    [{ code: 'card_declined', decline_code: 'insufficient_funds' }, /insufficient funds/i],
    [{ code: 'insufficient_funds' }, /insufficient funds/i],
    [{ code: 'expired_card' }, /expired/i],
    [{ code: 'incorrect_cvc' }, /security code|cvc/i],
    [{ code: 'incorrect_number' }, /card number/i],
    [{ code: 'authentication_required' }, /authentication/i],
    [{ code: 'processing_error' }, /processing/i],
    [{ code: 'card_declined' }, /declined/i],
  ])(
    'maps genuine StripeCardError %j to a customer-safe message scrubbed of internal IDs',
    async (fields, messagePattern) => {
      const { client } = createMockStripeClient();
      const rawError = Object.assign(
        new Error(
          'Declined for cus_leak999 pi_leak888 pm_leak777 sess_abc123:CREATE_PAYMENT_HOLD:0',
        ),
        {
          type: 'StripeCardError',
          statusCode: 402,
          ...fields,
        },
      );
      client.paymentIntents.create = vi.fn(async () => {
        throw rawError;
      });
      const adapter = new StripePaymentAdapter({ client });

      let thrown: unknown;
      try {
        await adapter.createHold(holdInput);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(KinetikError);
      const err = thrown as KinetikError;
      expect(err.code).toBe('PAYMENT_FAILED');
      expect(err.message).toMatch(messagePattern);
      expect(err.cause).toBeUndefined();

      const serialized = JSON.stringify(mapErrorToHttp(err).body);
      expect(serialized).not.toContain('cus_leak999');
      expect(serialized).not.toContain('pi_leak888');
      expect(serialized).not.toContain('pm_leak777');
      expect(serialized).not.toContain('sess_abc123:CREATE_PAYMENT_HOLD:0');
    },
  );

  it('never leaks tenant IDs, paymentIntentId, or raw increment errors in hardcoded adapter messages', async () => {
    const { client } = createMockStripeClient({
      cardProfiles: {
        pm_decline_inc: {
          supportsIncrement: true,
          declineIncrement: true,
        },
      },
    });
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      onExceededHold: 'fail',
      now: () => '2026-12-22T12:00:00Z',
    });

    const hold = await adapter.createHold({
      tenantId: 'tnt_owner',
      sessionId: 'sess_owner',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_decline_inc',
    });

    // 1) Cross-tenant capture mismatch must not leak tenantId or paymentIntentId
    let tenantErr: unknown;
    try {
      await adapter.capture({
        tenantId: 'tnt_other_secret',
        sessionId: 'sess_other',
        paymentIntentId: hold.id,
        amountMinor: 2000,
        currency: 'USD',
      });
    } catch (err) {
      tenantErr = err;
    }
    expect(tenantErr).toBeInstanceOf(KinetikError);
    expect((tenantErr as KinetikError).code).toBe('PAYMENT_NOT_FOUND');
    expect(JSON.stringify(mapErrorToHttp(tenantErr).body)).not.toContain(hold.id);
    expect(JSON.stringify(mapErrorToHttp(tenantErr).body)).not.toContain('tnt_other_secret');

    // 2) Declined incremental auth (StripeCardError) must not leak paymentIntentId or raw message
    client.paymentIntents.incrementAuthorization = vi.fn(async () => {
      throw Object.assign(new Error('Raw issuer prose referencing cus_leak999 and pi_leak888'), {
        type: 'StripeCardError',
        code: 'card_declined',
        statusCode: 402,
      });
    });
    let incCardErr: unknown;
    try {
      await adapter.capture({
        tenantId: 'tnt_owner',
        sessionId: 'sess_owner',
        paymentIntentId: hold.id,
        amountMinor: 3000,
        currency: 'USD',
      });
    } catch (err) {
      incCardErr = err;
    }
    expect((incCardErr as KinetikError).code).toBe('PAYMENT_INCREMENT_DECLINED');
    const incCardSerialized = JSON.stringify(mapErrorToHttp(incCardErr).body);
    expect(incCardSerialized).not.toContain(hold.id);
    expect(incCardSerialized).not.toContain('cus_leak999');
    expect(incCardSerialized).not.toContain('Raw issuer prose');
    expect((incCardErr as KinetikError).cause).toBeUndefined();

    // 3) Non-card incremental auth failure must propagate raw cause without leaking message or PI ID
    const rawIncError = stripeHttpError(
      'Invalid incremental param for pi_leak888 (sess_owner:CAPTURE_PAYMENT:0)',
      {
        type: 'StripeInvalidRequestError',
        code: 'payment_intent_invalid_parameter',
        statusCode: 400,
      },
    );
    client.paymentIntents.incrementAuthorization = vi.fn(async () => {
      throw rawIncError;
    });
    let incOpErr: unknown;
    try {
      await adapter.capture({
        tenantId: 'tnt_owner',
        sessionId: 'sess_owner',
        paymentIntentId: hold.id,
        amountMinor: 3000,
        currency: 'USD',
      });
    } catch (err) {
      incOpErr = err;
    }
    expect((incOpErr as KinetikError).code).toBe('PAYMENT_INCREMENT_DECLINED');
    expect((incOpErr as KinetikError).cause).toBe(rawIncError);
    expect(JSON.stringify(mapErrorToHttp(incOpErr).body)).not.toContain(hold.id);
    expect(JSON.stringify(mapErrorToHttp(incOpErr).body)).not.toContain('pi_leak888');
    expect(JSON.stringify(mapErrorToHttp(incOpErr).body)).not.toContain('sess_owner');

    // 4) PAYMENT_INCREMENT_UNAVAILABLE must not leak paymentIntentId
    const unavailableAdapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: false,
      onExceededHold: 'fail',
    });
    let unavailErr: unknown;
    try {
      await unavailableAdapter.capture({
        tenantId: 'tnt_owner',
        sessionId: 'sess_owner',
        paymentIntentId: hold.id,
        amountMinor: 3000,
        currency: 'USD',
      });
    } catch (err) {
      unavailErr = err;
    }
    expect((unavailErr as KinetikError).code).toBe('PAYMENT_INCREMENT_UNAVAILABLE');
    expect(JSON.stringify(mapErrorToHttp(unavailErr).body)).not.toContain(hold.id);
  });

  it('omits paymentIntentId from settle and requireCreated error details', async () => {
    const { client } = createMockStripeClient();
    client.paymentIntents.create = vi.fn(async () => ({
      id: 'pi_leak_settle',
      amount: 1000,
      amount_received: 0,
      currency: 'usd',
      status: 'processing',
      payment_method: 'pm_1',
      created: 1766390400,
    }));
    client.paymentIntents.retrieve = vi.fn(async () => ({
      id: 'pi_leak_settle',
      amount: 1000,
      amount_received: 0,
      currency: 'usd',
      status: 'processing',
      payment_method: 'pm_1',
      created: 1766390400,
    }));
    const adapter = new StripePaymentAdapter({ client });

    let processingErr: unknown;
    try {
      await adapter.createHold(holdInput);
    } catch (err) {
      processingErr = err;
    }
    expect((processingErr as KinetikError).code).toBe('PAYMENT_INDETERMINATE');
    expect(JSON.stringify(mapErrorToHttp(processingErr).body)).not.toContain('pi_leak_settle');

    client.paymentIntents.create = vi.fn(async () => ({
      id: 'pi_leak_succeeded',
      amount: 1000,
      amount_received: 1000,
      currency: 'usd',
      status: 'succeeded',
      payment_method: 'pm_1',
      created: 1766390400,
    }));
    let unexpectedSucceededErr: unknown;
    try {
      await adapter.createHold(holdInput);
    } catch (err) {
      unexpectedSucceededErr = err;
    }
    expect((unexpectedSucceededErr as KinetikError).code).toBe('PAYMENT_INDETERMINATE');
    expect(JSON.stringify(mapErrorToHttp(unexpectedSucceededErr).body)).not.toContain(
      'pi_leak_succeeded',
    );
  });
});

/**
 * Applies Stripe's reuse rule to the mock: a card that paid once without being saved cannot pay
 * again, and saving needs a customer.
 */
function enforceSingleUseCards(client: StripeClientLike): Set<string> {
  const saved = new Set<string>();
  const used = new Set<string>();
  const create = client.paymentIntents.create;
  client.paymentIntents.create = vi.fn(async (params, reqOptions) => {
    const reuseKey = `${params.customer}:${params.payment_method}`;
    if (used.has(String(params.payment_method)) && !saved.has(reuseKey)) {
      throw stripeHttpError(
        'The provided PaymentMethod was previously used with a PaymentIntent without Customer attachment.',
        { type: 'StripeInvalidRequestError', code: 'payment_method_unexpected', statusCode: 400 },
      );
    }
    const created = await create(params, reqOptions);
    used.add(String(params.payment_method));
    if (params.customer && params.setup_future_usage === 'off_session') {
      saved.add(reuseKey);
    }
    return created;
  });
  return saved;
}

describe('StripePaymentAdapter saving the card for a later shortfall charge', () => {
  const holdInput = {
    tenantId: 'tnt_1',
    sessionId: 'sess_1',
    amountMinor: 1000,
    currency: 'USD' as const,
    paymentMethodId: 'pm_1',
    idempotencyKey: 'sess_1:1:a1:CREATE_PAYMENT_HOLD:0',
  };

  async function startRide(client: StripeClientLike) {
    const { server, setRole } = await createMeteredServerFixture({
      client,
      collectShortfall: true,
    }).setup();
    const post = async (path: string, body: unknown) => {
      const res = await server.app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      // biome-ignore lint/suspicious/noExplicitAny: loosely typed JSON body
      return { status: res.status, body: (await res.json()) as any };
    };
    const quote = await post('/v1/quotes', {
      productSlug: 'ride-standard',
      metrics: { distanceMiles: 3 },
    });
    const created = await post('/v1/checkout/sessions', { quoteId: quote.body.data.quote.id });
    const events = `/v1/checkout/sessions/${created.body.data.session.id}/events`;
    return {
      authorize: () =>
        post(events, { event: 'AUTHORIZE', payload: { paymentMethodId: 'pm_new_card' } }),
      complete: () => {
        setRole('operator');
        return post(events, { event: 'COMPLETE', payload: { actualDistanceMiles: 6 } });
      },
    };
  }

  it('asks Stripe to save the card only when requested and a customer is known', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      allowOvercapture: true,
    });
    const { idempotencyKey: _key, ...input } = holdInput;
    await adapter.createHold({ ...input, paymentCustomerId: 'cus_1', savePaymentMethod: true });
    await adapter.createHold({ ...input, savePaymentMethod: true });
    await adapter.createHold({ ...input, paymentCustomerId: 'cus_1' });

    const sent = vi.mocked(client.paymentIntents.create).mock.calls.map(([params]) => params);
    expect(sent[0]).toMatchObject({
      customer: 'cus_1',
      setup_future_usage: 'off_session',
      payment_method_options: {
        card: {
          request_incremental_authorization: 'if_available',
          request_overcapture: 'if_available',
        },
      },
    });
    expect(sent[1]).not.toHaveProperty('setup_future_usage');
    expect(sent[2]).not.toHaveProperty('setup_future_usage');
  });

  it('collects the full fare from a card that was not saved beforehand', async () => {
    const { client } = createMockStripeClient();
    enforceSingleUseCards(client);
    const ride = await startRide(client);
    expect((await ride.authorize()).status).toBe(200);

    // Quoted and held: 1000. Final: 400 + 6 * 200 = 1600.
    const done = await ride.complete();
    expect(done.status).toBe(200);
    expect(done.body.data.session.context).toMatchObject({
      capturedAmountMinor: 1600,
      paymentShortfallMinor: 0,
    });
    const [hold, shortfall] = vi
      .mocked(client.paymentIntents.create)
      .mock.calls.map(([params]) => params);
    expect(hold?.customer).toMatch(/^cus_stripe_/);
    expect(shortfall).toMatchObject({
      amount: 600,
      customer: hold?.customer,
      payment_method: hold?.payment_method,
    });
  });

  it('reads back a hold that was sent without setup_future_usage before an upgrade', async () => {
    const { client, intents } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({ client });
    const before = await adapter.createHold({ ...holdInput, paymentCustomerId: 'cus_1' });
    const after = await adapter.createHold({
      ...holdInput,
      paymentCustomerId: 'cus_1',
      savePaymentMethod: true,
    });
    expect(after.id).toBe(before.id);
    expect(intents.size).toBe(1);
  });

  it('never makes a second hold when an interrupted one is resumed after an upgrade', async () => {
    const { client, intents } = createMockStripeClient();
    const create = client.paymentIntents.create;
    let interrupted = false;
    client.paymentIntents.create = vi.fn(async (params, reqOptions) => {
      if (!interrupted) {
        interrupted = true;
        // The old version sent no setup_future_usage, and lost the answer.
        const { setup_future_usage: _sent, ...oldParams } = params;
        await create(oldParams, reqOptions);
        throw stripeHttpError('socket hang up', {
          type: 'StripeConnectionError',
          code: 'connection_error',
          statusCode: 0,
        });
      }
      return create(params, reqOptions);
    });
    const ride = await startRide(client);
    expect((await ride.authorize()).status).toBe(503);
    const resumed = await ride.authorize();
    expect(resumed.status).toBe(200);
    expect(intents.size).toBe(1);
    expect(resumed.body.data.session.context.paymentIntentId).toBe([...intents.keys()][0]);
  });

  it('keeps the outcome unknown when a key was used with parameters it cannot reproduce', async () => {
    const { client, intents } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({ client });
    await adapter.createHold(holdInput);
    await expect(
      adapter.createHold({ ...holdInput, paymentCustomerId: 'cus_1', savePaymentMethod: true }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(intents.size).toBe(1);
  });

  // The SDK uses the same error class for a key that a concurrent request holds, with status 409.
  const keyInUse = () =>
    stripeHttpError('There is currently another in-progress request using this key', {
      type: 'StripeIdempotencyError',
      code: 'idempotency_key_in_use',
      statusCode: 409,
    });

  it('does not drop setup_future_usage because the key is in use by another request', async () => {
    const { client } = createMockStripeClient();
    vi.mocked(client.paymentIntents.create).mockRejectedValueOnce(keyInUse());
    const adapter = new StripePaymentAdapter({ client });
    await expect(
      adapter.createHold({ ...holdInput, paymentCustomerId: 'cus_1', savePaymentMethod: true }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    expect(client.paymentIntents.create).toHaveBeenCalledTimes(1);
  });

  it('tells a customer key in use from one used with other details', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({ client });
    const customer = { tenantId: 'tnt_1', customerId: 'cust_1', idempotencyKey: 'key_customer' };
    await adapter.ensureCustomer({ ...customer, email: 'old@example.com' });
    await expect(
      adapter.ensureCustomer({ ...customer, email: 'new@example.com' }),
    ).rejects.toMatchObject({ code: 'PAYMENT_FAILED' });
    client.customers = {
      create: async () => {
        throw keyInUse();
      },
    };
    await expect(
      new StripePaymentAdapter({ client }).ensureCustomer(customer),
    ).rejects.toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
  });
});

describe('StripePaymentAdapter rate limits', () => {
  const holdInput = {
    tenantId: 'tnt_1',
    sessionId: 'sess_1',
    amountMinor: 1000,
    currency: 'USD' as const,
    paymentMethodId: 'pm_1',
    idempotencyKey: 'key_1',
  };
  const rateLimited = () =>
    stripeHttpError('Too many requests', {
      type: 'StripeRateLimitError',
      code: 'rate_limit',
      statusCode: 429,
    });

  it('repeats a rate-limited request with the same idempotency key', async () => {
    const { client, intents } = createMockStripeClient();
    vi.mocked(client.paymentIntents.create)
      .mockRejectedValueOnce(rateLimited())
      .mockRejectedValueOnce(rateLimited());
    const adapter = new StripePaymentAdapter({ client, rateLimitRetryDelaysMs: [0, 0] });
    expect((await adapter.createHold(holdInput)).status).toBe('authorized');
    const calls = vi.mocked(client.paymentIntents.create).mock.calls;
    expect(calls.map(([, options]) => options)).toEqual(Array(3).fill({ idempotencyKey: 'key_1' }));
    expect(calls[2]?.[0]).toEqual(calls[0]?.[0]);
    expect(intents.size).toBe(1);
  });

  it('stops after the configured delays and leaves the outcome unknown', async () => {
    const { client } = createMockStripeClient();
    client.paymentIntents.create = vi.fn(async () => {
      throw rateLimited();
    });
    const adapter = new StripePaymentAdapter({ client, rateLimitRetryDelaysMs: [0, 0] });
    await expect(adapter.createHold(holdInput)).rejects.toMatchObject({
      code: 'PAYMENT_INDETERMINATE',
    });
    expect(client.paymentIntents.create).toHaveBeenCalledTimes(3);
  });

  it('waits longer before each repetition by default', async () => {
    vi.useFakeTimers();
    try {
      const { client } = createMockStripeClient();
      client.paymentIntents.create = vi.fn(async () => {
        throw rateLimited();
      });
      const outcome = new StripePaymentAdapter({ client }).createHold(holdInput).catch((e) => e);
      const sentAfter = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        return vi.mocked(client.paymentIntents.create).mock.calls.length;
      };
      expect(await sentAfter(499)).toBe(1);
      expect(await sentAfter(1)).toBe(2);
      expect(await sentAfter(1000)).toBe(3);
      expect(await sentAfter(2000)).toBe(4);
      expect(await outcome).toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops repeating about 10 seconds after the first try', async () => {
    vi.useFakeTimers();
    try {
      const { client } = createMockStripeClient();
      client.paymentIntents.create = vi.fn(async () => {
        // A try that spends its time on timeouts inside the SDK.
        await new Promise((resolve) => setTimeout(resolve, 6000));
        throw rateLimited();
      });
      const outcome = new StripePaymentAdapter({ client }).createHold(holdInput).catch((e) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await outcome).toMatchObject({ code: 'PAYMENT_INDETERMINATE' });
      expect(client.paymentIntents.create).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not repeat a write that has no idempotency key', async () => {
    const { client } = createMockStripeClient();
    vi.mocked(client.paymentIntents.create).mockRejectedValueOnce(rateLimited());
    const adapter = new StripePaymentAdapter({ client, rateLimitRetryDelaysMs: [0] });
    const { idempotencyKey: _key, ...input } = holdInput;
    await expect(adapter.createHold(input)).rejects.toMatchObject({
      code: 'PAYMENT_INDETERMINATE',
    });
    expect(client.paymentIntents.create).toHaveBeenCalledTimes(1);
  });

  it('repeats reads, and only the rate-limited step of an increment and capture', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({
      client,
      autoIncrementAuthorization: true,
      rateLimitRetryDelaysMs: [0],
    });
    const hold = await adapter.createHold(holdInput);
    vi.mocked(client.paymentIntents.retrieve).mockRejectedValueOnce(rateLimited());
    vi.mocked(client.paymentIntents.capture).mockRejectedValueOnce(rateLimited());
    const captured = await adapter.capture({
      ...holdInput,
      paymentIntentId: hold.id,
      amountMinor: 1500,
      idempotencyKey: 'key_2',
    });
    expect(captured).toMatchObject({ status: 'captured', capturedAmountMinor: 1500 });
    expect(captured.shortfallMinor).toBeUndefined();
    expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(client.paymentIntents.capture).mock.calls.map(([, , options]) => options),
    ).toEqual([{ idempotencyKey: 'key_2' }, { idempotencyKey: 'key_2' }]);
  });

  // The SDK repeats a dropped connection once even with maxNetworkRetries: 0, so a 429 that reaches
  // the adapter does not show that Stripe ignored the request.
  it.each([
    [[], 'PAYMENT_INDETERMINATE'],
    [[0], 'authorized'],
  ])(
    'treats a 429 after a hidden SDK retry as unknown (delays %j -> %s)',
    async (rateLimitRetryDelaysMs, expected) => {
      const keys: unknown[] = [];
      const fakeFetch = async (_url: unknown, init?: RequestInit): Promise<Response> => {
        keys.push(new Headers(init?.headers).get('Idempotency-Key'));
        if (keys.length === 1) {
          // Stripe made the hold, but the answer was lost.
          throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        }
        if (keys.length === 2) {
          return Response.json({ error: { type: 'invalid_request_error' } }, { status: 429 });
        }
        return Response.json({
          id: 'pi_1',
          amount: 1000,
          amount_received: 0,
          currency: 'usd',
          status: 'requires_capture',
          payment_method: 'pm_1',
          created: 1766390400,
        });
      };
      const adapter = new StripePaymentAdapter({
        client: new Stripe('sk_test_fake', {
          maxNetworkRetries: 0,
          httpClient: Stripe.createFetchHttpClient(fakeFetch),
        }) as unknown as StripeClientLike,
        rateLimitRetryDelaysMs,
      });
      const outcome = await adapter.createHold(holdInput).then(
        (record) => record.status,
        (error: KinetikError) => error.code,
      );
      expect(outcome).toBe(expected);
      expect(keys).toEqual(Array(2 + rateLimitRetryDelaysMs.length).fill('key_1'));
    },
  );

  describe('proof that a rate-limited request was not processed', () => {
    type Answer = 'limited' | 'lock_timeout' | 'lost' | 'server_error' | 'should_retry' | 'reused';
    const intent = {
      id: 'pi_1',
      amount: 1000,
      amount_received: 0,
      currency: 'usd',
      status: 'requires_capture',
      payment_method: 'pm_1',
      created: 1766390400,
    };
    const answer = (kind: Answer | 'ok'): Response => {
      const fail = (status: number, error: object, headers = {}) =>
        Response.json({ error }, { status, headers });
      switch (kind) {
        case 'ok':
          return Response.json(intent);
        case 'limited':
          return fail(429, { type: 'invalid_request_error', code: 'rate_limit' });
        case 'should_retry':
          return fail(
            429,
            { type: 'invalid_request_error', code: 'rate_limit' },
            { 'Stripe-Should-Retry': 'true' },
          );
        case 'lock_timeout':
          return fail(429, { type: 'invalid_request_error', code: 'lock_timeout' });
        case 'server_error':
          return fail(500, { type: 'api_error' });
        case 'reused':
          return fail(400, { type: 'idempotency_error' });
        case 'lost':
          throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }
    };
    /** The real SDK over a fake network that gives these answers, the last one for ever. */
    const adapterOver = (answers: (Answer | 'ok')[], options: object = {}) => {
      const sent: string[] = [];
      const stripe = new Stripe('sk_test_fake', {
        maxNetworkRetries: 1,
        httpClient: Stripe.createFetchHttpClient(async (url: unknown, init?: RequestInit) => {
          sent.push(`${init?.method} ${new URL(String(url)).pathname}`);
          return answer(answers[Math.min(sent.length, answers.length) - 1] ?? 'ok');
        }),
      });
      const adapter = new StripePaymentAdapter({
        client: stripe as unknown as StripeClientLike,
        rateLimitRetryDelaysMs: [0],
        ...options,
      });
      return { adapter, sent };
    };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error: KinetikError) => [error.code, error.details?.notProcessed ?? false],
      );

    it('marks the error when Stripe refused every request that was sent', async () => {
      const { adapter, sent } = adapterOver(['limited']);
      expect(await failure(adapter.createHold(holdInput))).toEqual(['PAYMENT_INDETERMINATE', true]);
      expect(sent).toHaveLength(2);
    });

    it.each<[string, Answer[]]>([
      ['a lost answer that the SDK repeated by itself', ['lost', 'limited']],
      ['a lost answer in a later try', ['limited', 'lost', 'limited']],
      ['a server error that the SDK repeated by itself', ['server_error', 'limited']],
      ['a lock timeout', ['lock_timeout', 'limited']],
      ['a lock timeout at the end', ['limited', 'lock_timeout']],
      ['a hidden repetition that Stripe asked for', ['should_retry', 'limited']],
    ])('does not mark it after %s', async (_name, answers) => {
      const { adapter } = adapterOver(answers);
      expect(await failure(adapter.createHold(holdInput))).toEqual([
        'PAYMENT_INDETERMINATE',
        false,
      ]);
    });

    it('does not mark a hold whose key an earlier version already used', async () => {
      const { adapter } = adapterOver(['reused', 'limited']);
      const input = { ...holdInput, paymentCustomerId: 'cus_1', savePaymentMethod: true };
      expect(await failure(adapter.createHold(input))).toEqual(['PAYMENT_INDETERMINATE', false]);
    });

    it('does not mark concurrent requests with the same key', async () => {
      const { adapter } = adapterOver(['limited']);
      const outcomes = await Promise.all([
        failure(adapter.createHold(holdInput)),
        failure(adapter.createHold(holdInput)),
      ]);
      expect(outcomes).toEqual(Array(2).fill(['PAYMENT_INDETERMINATE', false]));
    });

    it('does not mark a client that does not report its requests, or a write without a key', async () => {
      const { client } = createMockStripeClient();
      vi.mocked(client.paymentIntents.create).mockRejectedValue(rateLimited());
      const silent = new StripePaymentAdapter({ client, rateLimitRetryDelaysMs: [] });
      expect(await failure(silent.createHold(holdInput))).toEqual(['PAYMENT_INDETERMINATE', false]);
      const { idempotencyKey: _key, ...input } = holdInput;
      const { adapter } = adapterOver(['limited']);
      expect(await failure(adapter.createHold(input))).toEqual(['PAYMENT_INDETERMINATE', false]);
    });

    it('marks a capture that could not even read the payment', async () => {
      const { adapter, sent } = adapterOver(['limited']);
      const input = { ...holdInput, paymentIntentId: 'pi_1' };
      expect(await failure(adapter.capture(input))).toEqual(['PAYMENT_INDETERMINATE', true]);
      expect(new Set(sent)).toEqual(new Set(['GET /v1/payment_intents/pi_1']));
    });

    it('never marks a refund that was made but could not be read back', async () => {
      const { adapter, sent } = adapterOver(['ok', 'limited']);
      const input = { ...holdInput, paymentIntentId: 'pi_1' };
      expect(await failure(adapter.refund(input))).toEqual(['PAYMENT_INDETERMINATE', false]);
      expect(sent[0]).toBe('POST /v1/refunds');
    });

    it.each([
      ['overcapture', { allowOvercapture: true }],
      ['capture of the original hold', {}],
    ])('does not mark a rate-limited %s after the hold was increased', async (_name, options) => {
      const bodies: string[] = [];
      const card = {
        incremental_authorization: { status: 'available' },
        overcapture: { status: 'available', maximum_amount_capturable: 2000 },
      };
      const stripe = new Stripe('sk_test_fake', {
        httpClient: Stripe.createFetchHttpClient(async (url: unknown, init?: RequestInit) => {
          const path = new URL(String(url)).pathname;
          bodies.push(path);
          if (path.endsWith('/capture')) {
            const isFirst = bodies.filter((entry) => entry.endsWith('/capture')).length === 1;
            return isFirst
              ? Response.json({ error: { type: 'card_error' } }, { status: 402 })
              : answer('limited');
          }
          return Response.json({
            ...intent,
            latest_charge: { payment_method_details: { card } },
          });
        }),
      });
      const adapter = new StripePaymentAdapter({
        client: stripe as unknown as StripeClientLike,
        autoIncrementAuthorization: true,
        rateLimitRetryDelaysMs: [],
        ...options,
      });
      const input = { ...holdInput, paymentIntentId: 'pi_1', amountMinor: 1500 };
      expect(await failure(adapter.capture(input))).toEqual(['PAYMENT_INDETERMINATE', false]);
      expect(bodies.some((path) => path.endsWith('/increment_authorization'))).toBe(true);
    });

    it('listens once to a client that several adapters share', async () => {
      const { client } = createMockStripeClient();
      client.on = vi.fn();
      new StripePaymentAdapter({ client });
      new StripePaymentAdapter({ client });
      expect(client.on).toHaveBeenCalledTimes(1);
    });

    it('does not mark a capture after the hold was already increased', async () => {
      const { client } = createMockStripeClient();
      const listeners: ((event: { idempotency_key?: string }) => void)[] = [];
      client.on = (_event, listener) => {
        listeners.push(listener);
      };
      const adapter = new StripePaymentAdapter({
        client,
        autoIncrementAuthorization: true,
        rateLimitRetryDelaysMs: [],
      });
      const hold = await adapter.createHold(holdInput);
      vi.mocked(client.paymentIntents.capture).mockImplementation(async (_id, _params, options) => {
        for (const listener of listeners) {
          listener({ idempotency_key: options?.idempotencyKey });
        }
        throw rateLimited();
      });
      const capture = (amountMinor: number) =>
        failure(
          adapter.capture({
            ...holdInput,
            paymentIntentId: hold.id,
            amountMinor,
            idempotencyKey: 'key_2',
          }),
        );
      expect(await capture(1000)).toEqual(['PAYMENT_INDETERMINATE', true]);
      expect(await capture(1500)).toEqual(['PAYMENT_INDETERMINATE', false]);
      expect(client.paymentIntents.incrementAuthorization).toHaveBeenCalledTimes(1);
    });
  });
});

describe('StripePaymentAdapter installments', () => {
  it('charges two independent payments for one session, each with its own card', async () => {
    const { client } = createMockStripeClient();
    const adapter = new StripePaymentAdapter({ client });
    const charge = (installment: string, paymentMethodId: string, amountMinor: number) =>
      adapter.capture({
        tenantId: 'tnt_1',
        sessionId: 'sess_stay',
        amountMinor,
        currency: 'USD',
        paymentMethodId,
        idempotencyKey: `sess_stay:${installment}`,
        metadata: { installment },
      });

    const deposit = await charge('deposit', 'pm_card_visa', 43211);
    const balance = await charge('balance', 'pm_card_mastercard', 43210);
    const repeated = await charge('balance', 'pm_card_mastercard', 43210);
    expect(balance.id).not.toBe(deposit.id);
    expect(repeated.id).toBe(balance.id);
    expect([deposit, balance]).toMatchObject([
      { status: 'captured', capturedAmountMinor: 43211, paymentMethodId: 'pm_card_visa' },
      { status: 'captured', capturedAmountMinor: 43210, paymentMethodId: 'pm_card_mastercard' },
    ]);

    await adapter.refund({
      tenantId: 'tnt_1',
      sessionId: 'sess_stay',
      paymentIntentId: balance.id,
      amountMinor: 43210,
    });
    expect((await adapter.getPaymentIntent('tnt_1', balance.id))?.refundedAmountMinor).toBe(43210);
    expect((await adapter.getPaymentIntent('tnt_1', deposit.id))?.refundedAmountMinor).toBe(0);
  });
});
