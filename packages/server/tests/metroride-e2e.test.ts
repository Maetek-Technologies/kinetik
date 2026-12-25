import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import type {
  CheckoutWorkflow,
  GeoPoint,
  GeoPolygon,
  KinetikStreamEvent,
  OnDemandService,
  PhysicalGood,
  RuleSet,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { type KinetikAuthContext, createKinetikServer } from '../src/index';

const TENANT_ID = 'tnt_metroride';
const GEOFENCE: GeoPolygon = [
  { lat: 37.7, lng: -122.52 },
  { lat: 37.7, lng: -122.36 },
  { lat: 37.82, lng: -122.36 },
  { lat: 37.82, lng: -122.52 },
];
const PICKUP: GeoPoint = { lat: 37.7749, lng: -122.4194 };
const DROPOFF: GeoPoint = { lat: 37.7897, lng: -122.4014 };
const OUTSIDE: GeoPoint = { lat: 37.6213, lng: -122.379 };

const metrorideProduct: OnDemandService = {
  id: 'prod_metroride_standard',
  tenantId: TENANT_ID,
  slug: 'metroride-standard',
  name: 'MetroRide Standard',
  version: 1,
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultWorkflowId: 'wf_metroride_trip',
  defaultRuleSetId: 'rs_metroride_pricing',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['origin', 'destination', 'vehicleTier', 'passengerCount'],
    additionalProperties: false,
    properties: {
      origin: {
        type: 'object',
        format: 'coordinates',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
        required: ['lat', 'lng'],
      },
      destination: {
        type: 'object',
        format: 'coordinates',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
        required: ['lat', 'lng'],
      },
      vehicleTier: { type: 'string', enum: ['standard', 'xl'] },
      passengerCount: { type: 'integer', minimum: 1, maximum: 6 },
    },
  },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
    serviceTiers: [
      { code: 'standard', label: 'Standard', capacity: 4 },
      { code: 'xl', label: 'XL', capacity: 6 },
    ],
  },
};

const metrorideRuleSet: RuleSet = {
  id: 'rs_metroride_pricing',
  tenantId: TENANT_ID,
  name: 'MetroRide Pricing v1',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'elig_pickup_geofence',
      name: 'Pickup inside service geofence',
      phase: 'eligibility',
      priority: 10,
      enabled: true,
      conditions: {
        not: { fact: 'inputs.origin', operator: 'within_polygon', value: 'env.geofences.downtown' },
      },
      actions: [
        {
          type: 'reject',
          code: 'PICKUP_OUT_OF_GEOFENCE',
          message: 'Pickup is outside the MetroRide service zone.',
        },
      ],
    },
    {
      id: 'base_standard',
      name: 'Standard base + distance + time',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' }] },
      actions: [
        { type: 'add_fixed', code: 'BASE_FARE', label: 'Base fare', amountMinor: 350 },
        {
          type: 'add_per_unit',
          code: 'DISTANCE_FARE',
          label: 'Distance fare',
          fact: 'metrics.distanceMiles',
          rateMinor: 175,
        },
        {
          type: 'add_per_unit',
          code: 'TIME_FARE',
          label: 'Time fare',
          fact: 'metrics.durationMinutes',
          rateMinor: 35,
        },
      ],
    },
    {
      id: 'mod_peak_surge',
      name: 'Peak surge 1.35x',
      phase: 'modifiers',
      priority: 10,
      enabled: true,
      conditions: { any: [{ fact: 'env.hourOfDay', operator: 'between', value: [7, 9] }] },
      actions: [
        {
          type: 'multiply_subtotal',
          code: 'PEAK_SURGE',
          label: 'Peak-hour surge (1.35x)',
          factor: 1.35,
        },
      ],
    },
    {
      id: 'fee_booking',
      name: 'Booking fee',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: {},
      actions: [{ type: 'add_fixed', code: 'BOOKING_FEE', label: 'Booking fee', amountMinor: 225 }],
    },
    {
      id: 'tax_transit',
      name: 'Municipal transit tax',
      phase: 'fees_and_taxes',
      priority: 20,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_percentage',
          code: 'TRANSIT_TAX',
          label: 'Transit tax (8%)',
          rate: 0.08,
          basis: 'subtotal',
        },
      ],
    },
  ],
};

const metrorideWorkflow: CheckoutWorkflow = {
  id: 'wf_metroride_trip',
  tenantId: TENANT_ID,
  name: 'MetroRide 5-Stage Trip Flow',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Quote Review',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Authorize ride' },
      transitions: [
        {
          event: 'AUTHORIZE_PAYMENT',
          target: 'PreAuthHold',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
        },
      ],
    },
    PreAuthHold: {
      id: 'PreAuthHold',
      label: 'Pre-Auth Hold',
      terminal: false,
      uiStepSchema: { stepType: 'awaiting_assignment', title: 'Matching driver' },
      onEnterEffects: [{ type: 'EMIT_DISPATCH_EVENT' }],
      transitions: [
        {
          event: 'OPERATOR_ASSIGNED',
          target: 'DispatchMatch',
          allowedActors: ['operator', 'system'],
          payloadSchema: {
            type: 'object',
            required: ['operatorId'],
            properties: { operatorId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'ASSIGN_OPERATOR' }],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'system'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    DispatchMatch: {
      id: 'DispatchMatch',
      label: 'Driver Matched',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment', title: 'Driver en route' },
      transitions: [
        {
          event: 'TRIP_STARTED',
          target: 'InProgressMetering',
          allowedActors: ['operator', 'system'],
          guard: { all: [{ fact: 'context.operatorId', operator: 'exists', value: true }] },
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'operator', 'system'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    InProgressMetering: {
      id: 'InProgressMetering',
      label: 'In Progress',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment', title: 'Trip in progress' },
      transitions: [
        {
          event: 'TRIP_COMPLETED',
          target: 'FinalCaptureAndTip',
          allowedActors: ['operator', 'system'],
          payloadSchema: {
            type: 'object',
            required: ['actualDistanceMiles', 'actualDurationMinutes'],
            properties: {
              actualDistanceMiles: { type: 'number', minimum: 0 },
              actualDurationMinutes: { type: 'number', minimum: 0 },
              tipMinor: { type: 'integer', minimum: 0 },
            },
          },
          effects: [{ type: 'RECALCULATE_FINAL_QUOTE' }, { type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    FinalCaptureAndTip: {
      id: 'FinalCaptureAndTip',
      label: 'Final Capture & Tip',
      terminal: true,
      uiStepSchema: { stepType: 'post_fulfillment', title: 'Receipt & Tip' },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'cancelled', title: 'Cancelled' },
      transitions: [],
    },
  },
};

function createTestHarness(initialNow = '2026-12-22T08:00:00Z') {
  let currentNow = initialNow;
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    now: () => currentNow,
    autoIncrementAuthorization: true,
  });
  const eventBus = new MemoryEventBusAdapter();

  const users: Record<string, KinetikAuthContext> = {
    admin: { userId: 'usr_admin', role: 'admin', tenantId: TENANT_ID },
    customer: { userId: 'usr_cust_1', role: 'customer', tenantId: TENANT_ID },
    operator: { userId: 'usr_drv_1', role: 'operator', tenantId: TENANT_ID },
    other_tenant: { userId: 'usr_other', role: 'admin', tenantId: 'tnt_other' },
  };

  let idSeq = 0;
  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => currentNow,
    generateId: (prefix) => `${prefix}_${++idSeq}`,
    defaultQuoteTtlSeconds: 600,
    allowClientPricingContext: true,
    auth: {
      verifyRequest: (req) => {
        const token = req.headers.get('Authorization')?.replace('Bearer ', '');
        return token ? (users[token] ?? null) : null;
      },
    },
  });

  async function req(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return server.app.request(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  }

  return {
    server,
    storage,
    payments,
    eventBus,
    req,
    setNow: (iso: string) => {
      currentNow = iso;
    },
  };
}

function parseSseFrames(raw: string): KinetikStreamEvent[] {
  const frames: KinetikStreamEvent[] = [];
  for (const block of raw.split('\n\n')) {
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) {
      continue;
    }
    frames.push(JSON.parse(dataLine.slice(6)) as KinetikStreamEvent);
  }
  return frames;
}

describe('@maetek/kinetik-server end-to-end (MetroRide & Retail)', () => {
  it('runs the full 5-stage MetroRide lifecycle with auth, quotes, idempotency, telemetry, SSE, and metered capture', async () => {
    const harness = createTestHarness();

    // Health check requires no auth
    const health = await harness.req('/v1/health');
    expect(health.status).toBe(200);

    // Unauthenticated call returns 401
    expect((await harness.req('/v1/admin/products')).status).toBe(401);

    // Non-admin rejected on admin route
    expect((await harness.req('/v1/admin/products', { token: 'customer' })).status).toBe(403);

    // Mismatched tenant header rejected
    const mismatch = await harness.req('/v1/admin/products', {
      token: 'admin',
      headers: { 'X-Kinetik-Tenant': 'tnt_spoofed' },
    });
    expect(mismatch.status).toBe(403);

    // Malformed admin config rejected with 422
    const badProd = await harness.req('/v1/admin/products', {
      method: 'POST',
      token: 'admin',
      body: { ...metrorideProduct, slug: 'INVALID SLUG' },
    });
    expect(badProd.status).toBe(422);

    // Seed MetroRide product, ruleset, and workflow via admin API
    expect(
      (
        await harness.req('/v1/admin/products', {
          method: 'POST',
          token: 'admin',
          body: metrorideProduct,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await harness.req('/v1/admin/rulesets', {
          method: 'POST',
          token: 'admin',
          body: metrorideRuleSet,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await harness.req('/v1/admin/workflows', {
          method: 'POST',
          token: 'admin',
          body: metrorideWorkflow,
        })
      ).status,
    ).toBe(201);

    // Customer fetches catalog entry + linked workflow metadata
    const catalogRes = await harness.req('/v1/catalog/products/metroride-standard', {
      token: 'customer',
    });
    expect(catalogRes.status).toBe(200);
    const catalogJson = (await catalogRes.json()) as {
      ok: true;
      data: { product: OnDemandService; workflow: CheckoutWorkflow };
    };
    expect(catalogJson.data.product.slug).toBe('metroride-standard');
    expect(catalogJson.data.workflow.id).toBe('wf_metroride_trip');

    // Ineligible quote outside geofence -> 422 QUOTE_INELIGIBLE
    const ineligibleRes = await harness.req('/v1/quotes', {
      method: 'POST',
      token: 'customer',
      body: {
        productSlug: 'metroride-standard',
        inputs: {
          origin: OUTSIDE,
          destination: DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
        environment: { hourOfDay: 8, geofences: { downtown: GEOFENCE } },
      },
    });
    expect(ineligibleRes.status).toBe(422);
    const ineligibleJson = (await ineligibleRes.json()) as {
      ok: false;
      error: { code: string; details: { rejections: Array<{ code: string }> } };
    };
    expect(ineligibleJson.error.code).toBe('QUOTE_INELIGIBLE');
    expect(ineligibleJson.error.details.rejections[0]?.code).toBe('PICKUP_OUT_OF_GEOFENCE');

    // Eligible peak-hour Standard quote:
    // Base: 350 + 700 + 420 = 1470; surge 1.35x -> 1984; fees: 225 + round(1984*0.08=158.72)=384; total=2368
    const quoteRes = await harness.req('/v1/quotes', {
      method: 'POST',
      token: 'customer',
      body: {
        productSlug: 'metroride-standard',
        inputs: {
          origin: PICKUP,
          destination: DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
        environment: { hourOfDay: 8, geofences: { downtown: GEOFENCE } },
      },
    });
    expect(quoteRes.status).toBe(201);
    const quoteJson = (await quoteRes.json()) as {
      ok: true;
      data: { quote: { id: string; result: { totalMinor: number }; expiresAt: string } };
    };
    const quoteId = quoteJson.data.quote.id;
    expect(quoteJson.data.quote.result.totalMinor).toBe(2368);

    // Stage 1: Create checkout session from quote
    const sessRes = await harness.req('/v1/checkout/sessions', {
      method: 'POST',
      token: 'customer',
      body: { quoteId },
    });
    expect(sessRes.status).toBe(201);
    const sessJson = (await sessRes.json()) as {
      ok: true;
      data: { session: { id: string; currentState: string } };
    };
    const sessionId = sessJson.data.session.id;
    expect(sessJson.data.session.currentState).toBe('Quote');

    // Open SSE stream for live session updates
    const abortController = new AbortController();
    const sseRes = await harness.req(`/v1/checkout/sessions/${sessionId}/stream`, {
      token: 'customer',
      signal: abortController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('Content-Type')).toContain('text/event-stream');
    const reader = sseRes.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    const drainPromise = (async () => {
      if (!reader) return;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        sseBuffer += decoder.decode(chunk.value, { stream: true });
      }
    })();

    // Stage 2: AUTHORIZE_PAYMENT (creates hold + emits dispatch request)
    const authRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      headers: { 'Idempotency-Key': 'idem_auth_1' },
      body: {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: 'pm_visa_4242' },
      },
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: true;
      data: {
        toState: string;
        replayed: boolean;
        session: { context: { paymentIntentId: string; authorizedAmountMinor: number } };
      };
    };
    expect(authJson.data.toState).toBe('PreAuthHold');
    expect(authJson.data.replayed).toBe(false);
    expect(authJson.data.session.context.authorizedAmountMinor).toBe(2368);
    const paymentIntentId = authJson.data.session.context.paymentIntentId;

    // Duplicate retry with same Idempotency-Key returns replay with NO duplicate payment intent
    const retryRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      headers: { 'Idempotency-Key': 'idem_auth_1' },
      body: {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: 'pm_visa_4242' },
      },
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.headers.get('X-Idempotency-Replayed')).toBe('true');
    const retryJson = (await retryRes.json()) as { ok: true; data: { replayed: boolean } };
    expect(retryJson.data.replayed).toBe(true);
    expect(harness.payments.listIntents(TENANT_ID)).toHaveLength(1);

    // Stage 3: OPERATOR_ASSIGNED
    const assignRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'operator',
      body: { event: 'OPERATOR_ASSIGNED', payload: { operatorId: 'drv_42' } },
    });
    expect(assignRes.status).toBe(200);
    expect(((await assignRes.json()) as { data: { toState: string } }).data.toState).toBe(
      'DispatchMatch',
    );

    // Operator sends live GPS telemetry ping (customer cannot send telemetry)
    expect(
      (
        await harness.req(`/v1/checkout/sessions/${sessionId}/telemetry`, {
          method: 'POST',
          token: 'customer',
          body: { coordinates: PICKUP },
        })
      ).status,
    ).toBe(403);

    const telemetryRes = await harness.req(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      token: 'operator',
      body: {
        coordinates: { lat: 37.7755, lng: -122.418 },
        heading: 45,
        speedKmh: 38,
        etaSeconds: 180,
      },
    });
    expect(telemetryRes.status).toBe(202);

    // Stage 4: TRIP_STARTED
    const startRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'operator',
      body: { event: 'TRIP_STARTED' },
    });
    expect(startRes.status).toBe(200);
    expect(((await startRes.json()) as { data: { toState: string } }).data.toState).toBe(
      'InProgressMetering',
    );

    // Stage 5: TRIP_COMPLETED with longer actual trip (6 mi, 18 min) + $3.00 tip
    // Base: 350 + (6*175=1050) + (18*35=630) = 2030
    // Surge 1.35x: 2030 * 1.35 = 2740.5 -> half_even 2740
    // Fees: 225 + round(2740 * 0.08 = 219.2 -> 219) = 444
    // Final quote total: 2740 + 444 = 3184
    // Final charge with 300 tip: 3484
    const completeRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'operator',
      body: {
        event: 'TRIP_COMPLETED',
        payload: {
          actualDistanceMiles: 6,
          actualDurationMinutes: 18,
          tipMinor: 300,
        },
      },
    });
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as {
      ok: true;
      data: {
        toState: string;
        session: {
          status: string;
          context: {
            finalTotalMinor: number;
            tipMinor: number;
            finalChargeMinor: number;
            capturedAmountMinor: number;
            paymentStatus: string;
          };
        };
      };
    };
    expect(completeJson.data.toState).toBe('FinalCaptureAndTip');
    expect(completeJson.data.session.status).toBe('completed');
    expect(completeJson.data.session.context.finalTotalMinor).toBe(3184);
    expect(completeJson.data.session.context.tipMinor).toBe(300);
    expect(completeJson.data.session.context.finalChargeMinor).toBe(3484);
    expect(completeJson.data.session.context.capturedAmountMinor).toBe(3484);
    expect(completeJson.data.session.context.paymentStatus).toBe('captured');

    const storedIntent = await harness.payments.getPaymentIntent(TENANT_ID, paymentIntentId);
    expect(storedIntent?.status).toBe('captured');
    expect(storedIntent?.authorizedAmountMinor).toBe(2368);
    expect(storedIntent?.capturedAmountMinor).toBe(3484);

    // Close SSE stream and verify all expected live event types arrived
    abortController.abort();
    await drainPromise;
    const sseEvents = parseSseFrames(sseBuffer);
    const eventTypes = sseEvents.map((e) => e.type);
    expect(eventTypes).toContain('session.snapshot');
    expect(eventTypes).toContain('session.transitioned');
    expect(eventTypes).toContain('dispatch.requested');
    expect(eventTypes).toContain('payment.updated');
    expect(eventTypes).toContain('session.telemetry');
  });

  it('releases payment hold on cancellation and rejects expired quotes', async () => {
    const harness = createTestHarness('2026-12-22T08:00:00Z');
    await harness.req('/v1/admin/products', {
      method: 'POST',
      token: 'admin',
      body: metrorideProduct,
    });
    await harness.req('/v1/admin/rulesets', {
      method: 'POST',
      token: 'admin',
      body: metrorideRuleSet,
    });
    await harness.req('/v1/admin/workflows', {
      method: 'POST',
      token: 'admin',
      body: metrorideWorkflow,
    });

    const quoteRes = await harness.req('/v1/quotes', {
      method: 'POST',
      token: 'customer',
      body: {
        productSlug: 'metroride-standard',
        inputs: {
          origin: PICKUP,
          destination: DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 1,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
        environment: { hourOfDay: 8, geofences: { downtown: GEOFENCE } },
      },
    });
    const quoteId = ((await quoteRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    // Session created before expiry works and releases hold on CANCEL
    const sessRes = await harness.req('/v1/checkout/sessions', {
      method: 'POST',
      token: 'customer',
      body: { quoteId },
    });
    const sessionId = ((await sessRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    const held = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      body: { event: 'AUTHORIZE_PAYMENT', payload: { paymentMethodId: 'pm_card' } },
    });
    const piId = (
      (await held.json()) as { data: { session: { context: { paymentIntentId: string } } } }
    ).data.session.context.paymentIntentId;

    const cancelled = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      body: { event: 'CANCEL' },
    });
    expect(cancelled.status).toBe(200);
    expect((await harness.payments.getPaymentIntent(TENANT_ID, piId))?.status).toBe('released');

    // Advance clock past TTL (600s) and verify session creation rejects expired quote
    harness.setNow('2026-12-22T08:15:00Z');
    const expiredRes = await harness.req('/v1/checkout/sessions', {
      method: 'POST',
      token: 'customer',
      body: { quoteId },
    });
    expect(expiredRes.status).toBe(422);
    expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe(
      'QUOTE_EXPIRED',
    );
  });

  it('supports linear retail checkout with immediate capture (no prior hold)', async () => {
    const harness = createTestHarness();
    const sneaker: PhysicalGood = {
      id: 'prod_sneaker',
      tenantId: TENANT_ID,
      slug: 'runner-sneaker',
      name: 'Runner Sneaker',
      version: 1,
      archetype: 'physical',
      baseCurrency: 'USD',
      defaultWorkflowId: 'wf_retail',
      defaultRuleSetId: 'rs_retail',
      active: true,
      inputSchema: {
        type: 'object',
        required: ['size'],
        properties: { size: { type: 'number', minimum: 5, maximum: 15 } },
      },
      fulfillmentConfig: { requiresShipping: true, inventoryTracking: true },
    };
    const retailRules: RuleSet = {
      id: 'rs_retail',
      tenantId: TENANT_ID,
      name: 'Retail Flat',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'base_price',
          name: 'Sneaker Price',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'ITEM', label: 'Sneaker', amountMinor: 12000 }],
        },
      ],
    };
    const retailWorkflow: CheckoutWorkflow = {
      id: 'wf_retail',
      tenantId: TENANT_ID,
      name: 'Retail Flow',
      version: 1,
      initialState: 'Cart',
      states: {
        Cart: {
          id: 'Cart',
          label: 'Cart',
          terminal: false,
          uiStepSchema: { stepType: 'collect_inputs' },
          transitions: [{ event: 'CHECKOUT', target: 'Pay', allowedActors: ['customer'] }],
        },
        Pay: {
          id: 'Pay',
          label: 'Pay',
          terminal: false,
          uiStepSchema: { stepType: 'payment_authorization' },
          transitions: [
            {
              event: 'SUBMIT_PAYMENT',
              target: 'Receipt',
              allowedActors: ['customer'],
              payloadSchema: {
                type: 'object',
                required: ['paymentMethodId'],
                properties: { paymentMethodId: { type: 'string', minLength: 1 } },
              },
              effects: [{ type: 'RESERVE_INVENTORY' }, { type: 'CAPTURE_PAYMENT' }],
            },
          ],
        },
        Receipt: {
          id: 'Receipt',
          label: 'Receipt',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [],
        },
      },
    };

    await harness.req('/v1/admin/products', { method: 'POST', token: 'admin', body: sneaker });
    await harness.storage.setStockOnHand(TENANT_ID, 'prod_sneaker', 1);
    await harness.req('/v1/admin/rulesets', { method: 'POST', token: 'admin', body: retailRules });
    await harness.req('/v1/admin/workflows', {
      method: 'POST',
      token: 'admin',
      body: retailWorkflow,
    });

    const quoteRes = await harness.req('/v1/quotes', {
      method: 'POST',
      token: 'customer',
      body: { productSlug: 'runner-sneaker', inputs: { size: 10 } },
    });
    const quoteId = ((await quoteRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sessRes = await harness.req('/v1/checkout/sessions', {
      method: 'POST',
      token: 'customer',
      body: { quoteId },
    });
    const sessionId = ((await sessRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      body: { event: 'CHECKOUT' },
    });

    const payRes = await harness.req(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      token: 'customer',
      body: { event: 'SUBMIT_PAYMENT', payload: { paymentMethodId: 'pm_apple_pay' } },
    });
    expect(payRes.status).toBe(200);
    const payJson = (await payRes.json()) as {
      ok: true;
      data: {
        toState: string;
        session: {
          status: string;
          context: {
            inventoryReserved: boolean;
            paymentStatus: string;
            capturedAmountMinor: number;
          };
        };
      };
    };
    expect(payJson.data.toState).toBe('Receipt');
    expect(payJson.data.session.status).toBe('completed');
    expect(payJson.data.session.context.inventoryReserved).toBe(true);
    expect(payJson.data.session.context.paymentStatus).toBe('captured');
    expect(payJson.data.session.context.capturedAmountMinor).toBe(12000);
  });
});
