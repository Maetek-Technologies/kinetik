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
  RuleSet,
} from '@maetek/kinetik-core';
import { type KinetikAuthContext, createKinetikServer } from '@maetek/kinetik-server';
import { describe, expect, it } from 'vitest';
import {
  type FetchLike,
  KinetikClientError,
  type StreamConnectionState,
  createKinetikClient,
  parseSseChunk,
  subscribeToSessionStream,
} from '../src/index';

const TENANT_ID = 'tnt_client_test';
const GEOFENCE: GeoPolygon = [
  { lat: 37.7, lng: -122.52 },
  { lat: 37.7, lng: -122.36 },
  { lat: 37.82, lng: -122.36 },
  { lat: 37.82, lng: -122.52 },
];
const PICKUP: GeoPoint = { lat: 37.7749, lng: -122.4194 };
const DROPOFF: GeoPoint = { lat: 37.7897, lng: -122.4014 };
const OUTSIDE: GeoPoint = { lat: 37.6213, lng: -122.379 };

const product: OnDemandService = {
  id: 'prod_ride',
  tenantId: TENANT_ID,
  slug: 'city-ride',
  name: 'City Ride',
  version: 1,
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultWorkflowId: 'wf_ride',
  defaultRuleSetId: 'rs_ride',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['origin', 'destination', 'vehicleTier'],
    properties: {
      origin: { type: 'object', format: 'coordinates', properties: {} },
      destination: { type: 'object', format: 'coordinates', properties: {} },
      vehicleTier: { type: 'string', enum: ['standard', 'xl'] },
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

const ruleSet: RuleSet = {
  id: 'rs_ride',
  tenantId: TENANT_ID,
  name: 'City Ride Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'elig_pickup',
      name: 'Pickup geofence',
      phase: 'eligibility',
      priority: 1,
      enabled: true,
      conditions: {
        not: { fact: 'inputs.origin', operator: 'within_polygon', value: 'env.geofences.downtown' },
      },
      actions: [{ type: 'reject', code: 'OUT_OF_ZONE', message: 'Outside service zone' }],
    },
    {
      id: 'base_fare',
      name: 'Base fare',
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
  tenantId: TENANT_ID,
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
          target: 'Matched',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CREATE_PAYMENT_HOLD' }, { type: 'EMIT_DISPATCH_EVENT' }],
        },
      ],
    },
    Matched: {
      id: 'Matched',
      label: 'Matched',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment' },
      transitions: [
        {
          event: 'CLAIM',
          target: 'Matched',
          allowedActors: ['operator'],
          effects: [{ type: 'ASSIGN_OPERATOR' }],
        },
        {
          event: 'COMPLETE',
          target: 'Done',
          allowedActors: ['operator'],
          effects: [
            { type: 'ASSIGN_OPERATOR' },
            { type: 'RECALCULATE_FINAL_QUOTE' },
            { type: 'CAPTURE_PAYMENT' },
          ],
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

function createHarness() {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    now: () => '2026-12-22T08:00:00Z',
    autoIncrementAuthorization: true,
  });
  const eventBus = new MemoryEventBusAdapter();
  const users: Record<string, KinetikAuthContext> = {
    tok_admin: { userId: 'u_admin', role: 'admin', tenantId: TENANT_ID },
    tok_cust: { userId: 'u_cust', role: 'customer', tenantId: TENANT_ID },
    tok_op: { userId: 'u_op', role: 'operator', tenantId: TENANT_ID },
  };
  let seq = 0;

  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => '2026-12-22T08:00:00Z',
    generateId: (prefix) => `${prefix}_${++seq}`,
    allowClientPricingContext: true,
    auth: {
      verifyRequest: (req) => {
        const token = req.headers.get('Authorization')?.replace('Bearer ', '');
        return token ? (users[token] ?? null) : null;
      },
    },
  });

  const serverFetch: FetchLike = async (input, init) => server.fetch(new Request(input, init));

  const makeClient = (token?: string) =>
    createKinetikClient({
      baseUrl: 'https://kinetik.test/',
      tenantId: TENANT_ID,
      getAuthToken: () => token,
      fetch: serverFetch,
    });

  return { makeClient, payments, serverFetch };
}

describe('@maetek/kinetik-client', () => {
  it('parses chunked SSE streams with CRLF, comments, and multi-line data', () => {
    const first = parseSseChunk(
      '',
      ': heartbeat\r\nid: evt_1\r\nevent: session.snapshot\r\ndata: {"a":',
    );
    expect(first.frames).toHaveLength(0);

    const second = parseSseChunk(
      first.remainder,
      '1}\r\n\r\nid: evt_2\ndata: line1\ndata: line2\n\n',
    );
    expect(second.remainder).toBe('');
    expect(second.frames).toEqual([
      { id: 'evt_1', event: 'session.snapshot', data: '{"a":1}' },
      { id: 'evt_2', event: undefined, data: 'line1\nline2' },
    ]);
  });

  it('drives admin, catalog, quotes, idempotent transitions, telemetry, and live SSE', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    expect((await customer.health()).status).toBe('ok');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);
    expect(await admin.admin.listProducts()).toHaveLength(1);
    expect(await admin.admin.listRuleSets()).toHaveLength(1);
    expect(await admin.admin.listWorkflows()).toHaveLength(1);

    const catalog = await customer.getProduct('city-ride');
    expect(catalog.product.slug).toBe('city-ride');
    expect(catalog.workflow?.id).toBe('wf_ride');

    // Ineligible quote throws typed KinetikClientError
    await expect(
      customer.createQuote({
        productSlug: 'city-ride',
        inputs: { origin: OUTSIDE, destination: DROPOFF, vehicleTier: 'standard' },
        metrics: { distanceMiles: 3 },
        environment: { geofences: { downtown: GEOFENCE } },
      }),
    ).rejects.toMatchObject({
      name: 'KinetikClientError',
      status: 422,
      code: 'QUOTE_INELIGIBLE',
    });

    // Eligible quote: 400 + 3*200 = 1000
    const { quote } = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    expect(quote.result.totalMinor).toBe(1000);

    const { session } = await customer.createSession({ quoteId: quote.id });
    const receivedEvents: KinetikStreamEvent[] = [];
    const states: StreamConnectionState[] = [];

    const subscription = customer.subscribeSession(session.id, {
      onEvent: (event) => receivedEvents.push(event),
      onStateChange: (state) => states.push(state),
    });

    // Allow snapshot to arrive
    await new Promise((r) => setTimeout(r, 15));

    const firstAuth = await customer.dispatchEvent(
      session.id,
      { event: 'AUTHORIZE', payload: { paymentMethodId: 'pm_card' } },
      { idempotencyKey: 'idem_client_auth' },
    );
    expect(firstAuth.toState).toBe('Matched');
    expect(firstAuth.replayed).toBe(false);

    const replayAuth = await customer.dispatchEvent(
      session.id,
      { event: 'AUTHORIZE', payload: { paymentMethodId: 'pm_card' } },
      { idempotencyKey: 'idem_client_auth' },
    );
    expect(replayAuth.replayed).toBe(true);
    expect(harness.payments.listIntents(TENANT_ID)).toHaveLength(1);

    await operator.dispatchEvent(session.id, { event: 'CLAIM' });
    await operator.publishTelemetry(session.id, {
      coordinates: PICKUP,
      heading: 90,
      speedKmh: 30,
      etaSeconds: 120,
    });

    // Actual distance 5 miles -> 400 + 5*200 = 1400 + 200 tip = 1600
    const completed = await operator.dispatchEvent(session.id, {
      event: 'COMPLETE',
      payload: { actualDistanceMiles: 5, tipMinor: 200 },
    });
    expect(completed.toState).toBe('Done');
    expect(completed.session.context.capturedAmountMinor).toBe(1600);

    const fetched = await customer.getSession(session.id);
    expect(fetched.session.status).toBe('completed');

    subscription.close();
    await subscription.done;

    const types = receivedEvents.map((e) => e.type);
    expect(types).toContain('session.snapshot');
    expect(types).toContain('payment.updated');
    expect(types).toContain('dispatch.requested');
    expect(types).toContain('session.transitioned');
    expect(types).toContain('session.telemetry');
    expect(states[0]).toBe('connecting');
    expect(states).toContain('open');
    expect(states[states.length - 1]).toBe('closed');
  });

  it('reconnects SSE automatically with Last-Event-ID after a dropped stream', async () => {
    const encoder = new TextEncoder();
    const seenLastEventIds: Array<string | null> = [];
    const received: string[] = [];
    const states: StreamConnectionState[] = [];
    let attempt = 0;

    const mockFetch: FetchLike = async (_input, init) => {
      attempt += 1;
      const reqHeaders = new Headers(init?.headers);
      seenLastEventIds.push(reqHeaders.get('Last-Event-ID'));

      if (attempt === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `id: evt_1\nevent: session.snapshot\ndata: ${JSON.stringify({
                  id: 'evt_1',
                  type: 'session.snapshot',
                  tenantId: 'tnt',
                  sessionId: 'sess_1',
                  timestamp: '2026-12-22T08:00:00Z',
                  data: {},
                })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `id: evt_2\nevent: session.transitioned\ndata: ${JSON.stringify({
                id: 'evt_2',
                type: 'session.transitioned',
                tenantId: 'tnt',
                sessionId: 'sess_1',
                timestamp: '2026-12-22T08:00:01Z',
                data: {},
              })}\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const sub = subscribeToSessionStream({
      url: 'https://kinetik.test/v1/checkout/sessions/sess_1/stream',
      fetchImpl: mockFetch,
      buildHeaders: async () => ({ Authorization: 'Bearer tok_cust' }),
      options: {
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 10,
        maxRetries: 1,
        onEvent: (event) => received.push(event.id),
        onStateChange: (state) => states.push(state),
      },
    });

    await sub.done;

    expect(attempt).toBe(2);
    expect(seenLastEventIds).toEqual([null, 'evt_1']);
    expect(received).toEqual(['evt_1', 'evt_2']);
    expect(states).toContain('reconnecting');
    expect(states[states.length - 1]).toBe('closed');
  });

  it('surfaces network/HTTP errors as KinetikClientError', async () => {
    const harness = createHarness();
    const anon = harness.makeClient();
    try {
      await anon.getProduct('city-ride');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(KinetikClientError);
      expect((err as KinetikClientError).status).toBe(401);
      expect((err as KinetikClientError).code).toBe('UNAUTHORIZED');
    }
  });

  it('retries confirmPayment while a webhook is finishing the same payment', async () => {
    const codes = ['TRANSITION_IN_PROGRESS', 'SESSION_CONFLICT'];
    let calls = 0;
    const client = createKinetikClient({
      baseUrl: 'https://kinetik.test',
      fetch: async () => {
        const code = codes[calls];
        calls += 1;
        return code
          ? Response.json({ ok: false, error: { code, message: code } }, { status: 409 })
          : Response.json({ ok: true, data: { pendingPayment: null } });
      },
    });
    expect((await client.confirmPayment('sess_1')).pendingPayment).toBeNull();
    expect(calls).toBe(3);
  });

  it('manages stock as an admin', async () => {
    const { admin } = createHarness().makeClient('tok_admin');
    await expect(admin.getStock('A/1')).rejects.toMatchObject({ code: 'STOCK_NOT_FOUND' });
    expect(await admin.setStock('A/1', 5)).toEqual({
      sku: 'A/1',
      onHand: 5,
      reserved: 0,
      available: 5,
    });
    expect((await admin.adjustStock('A/1', -2)).onHand).toBe(3);
    await expect(admin.adjustStock('A/1', -4)).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    await expect(admin.setStock('A/1', -1)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await admin.listStock()).map((stock) => stock.sku)).toEqual(['A/1']);
  });

  it('supports customer self-service and admin multi-IdP identity linking', async () => {
    const harness = createHarness();
    const customerClient = harness.makeClient('tok_cust');
    const adminClient = harness.makeClient('tok_admin');

    const me = await customerClient.getMe();
    expect(me.customer.id).toBe('u_cust');

    const updated = await customerClient.updateMe({
      profile: { displayName: 'Alex Rivera', email: 'alex@example.com' },
      savedAddresses: [
        { id: 'home', label: 'Home', coordinates: { lat: 37.7599, lng: -122.4148 } },
      ],
    });
    expect(updated.customer.profile.displayName).toBe('Alex Rivera');
    expect(updated.customer.savedAddresses).toHaveLength(1);

    const linked = await adminClient.admin.linkCustomerIdentity('u_cust', {
      provider: 'clerk',
      subject: 'clerk_123',
    });
    expect(linked.identities.some((id) => id.provider === 'clerk')).toBe(true);

    const listed = await adminClient.admin.listCustomers({ provider: 'clerk' });
    expect(listed.customers.map((c) => c.id)).toEqual(['u_cust']);
    expect(listed.nextCursor).toBeNull();

    const unlinked = await adminClient.admin.unlinkCustomerIdentity('u_cust', 'clerk', 'clerk_123');
    expect(unlinked.identities.some((id) => id.provider === 'clerk')).toBe(false);

    const ensuredSelf = await customerClient.ensurePaymentCustomer();
    expect(ensuredSelf.provider).toBe('memory');
    expect(ensuredSelf.paymentCustomerId).toBe(`cus_mem_${TENANT_ID}_u_cust`);
    expect(ensuredSelf.customer.paymentCustomers).toEqual({
      memory: `cus_mem_${TENANT_ID}_u_cust`,
    });

    const ensuredAdmin = await adminClient.admin.ensurePaymentCustomer('u_cust');
    expect(ensuredAdmin.paymentCustomerId).toBe(ensuredSelf.paymentCustomerId);
  });

  it('estimates quotes without auth token or when getAuthToken returns null', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);

    const noTokenClient = createKinetikClient({
      baseUrl: 'https://kinetik.test/',
      tenantId: TENANT_ID,
      fetch: harness.serverFetch,
    });
    const nullTokenClient = createKinetikClient({
      baseUrl: 'https://kinetik.test/',
      tenantId: TENANT_ID,
      getAuthToken: () => null,
      fetch: harness.serverFetch,
    });

    const first = await noTokenClient.estimateQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    expect(first.estimate.totalMinor).toBe(1000);
    expect(first.productId).toBe('prod_ride');
    expect(first.productSlug).toBe('city-ride');
    expect(first.ruleSetId).toBe('rs_ride');
    expect(first.ruleSetVersion).toBe(1);

    const second = await nullTokenClient.estimateQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 4 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    expect(second.estimate.totalMinor).toBe(1200);
  });

  it('calls POST /v1/admin/sweep via admin.sweep()', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const report = await admin.admin.sweep({ dryRun: true });
    expect(report.tenantId).toBe(TENANT_ID);
    expect(report.dryRun).toBe(true);
    expect(report.summary.scannedTimeoutCount).toBe(0);
    expect(report.reconciliation?.dryRun).toBe(true);
  });

  it('streams tenant-wide events across sessions via subscribeTenantEvents with optional types filter', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const allTenantEvents: KinetikStreamEvent[] = [];
    const dispatchOnlyEvents: KinetikStreamEvent[] = [];

    const allSub = admin.subscribeTenantEvents({
      onEvent: (event) => allTenantEvents.push(event),
    });
    const dispatchSub = admin.subscribeTenantEvents({
      types: ['dispatch.requested'],
      onEvent: (event) => dispatchOnlyEvents.push(event),
    });

    await new Promise((r) => setTimeout(r, 15));

    const q1 = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 2 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const s1 = await customer.createSession({ quoteId: q1.quote.id });

    const q2 = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 4 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const s2 = await customer.createSession({ quoteId: q2.quote.id });

    await customer.dispatchEvent(s1.session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card_1' },
    });
    await customer.dispatchEvent(s2.session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card_2' },
    });
    await operator.dispatchEvent(s1.session.id, { event: 'CLAIM' });
    await operator.publishTelemetry(s1.session.id, {
      coordinates: PICKUP,
      speedKmh: 25,
    });

    await new Promise((r) => setTimeout(r, 15));

    allSub.close();
    dispatchSub.close();
    await Promise.all([allSub.done, dispatchSub.done]);

    expect(allTenantEvents[0]?.type).toBe('tenant.snapshot');
    const liveTenantEvents = allTenantEvents.filter((e) => e.type !== 'tenant.snapshot');
    expect(new Set(liveTenantEvents.map((e) => e.sessionId))).toEqual(
      new Set([s1.session.id, s2.session.id]),
    );
    expect(liveTenantEvents.map((e) => e.type)).toContain('payment.updated');
    expect(liveTenantEvents.map((e) => e.type)).toContain('dispatch.requested');
    expect(liveTenantEvents.map((e) => e.type)).toContain('session.transitioned');
    expect(liveTenantEvents.map((e) => e.type)).toContain('session.telemetry');

    expect(dispatchOnlyEvents[0]?.type).toBe('tenant.snapshot');
    const liveDispatchEvents = dispatchOnlyEvents.filter((e) => e.type !== 'tenant.snapshot');
    expect(liveDispatchEvents).toHaveLength(2);
    expect(liveDispatchEvents.map((e) => e.sessionId)).toEqual([s1.session.id, s2.session.id]);
    expect(liveDispatchEvents.every((e) => e.type === 'dispatch.requested')).toBe(true);

    // Non-admin callers receive 403 error callback on subscribeTenantEvents
    const customerErrors: unknown[] = [];
    const forbiddenSub = customer.subscribeTenantEvents({
      maxRetries: 0,
      onEvent: () => {},
      onError: (err) => customerErrors.push(err),
    });
    await forbiddenSub.done;
    expect(customerErrors).toHaveLength(1);
    expect(customerErrors[0]).toBeInstanceOf(KinetikClientError);
    expect((customerErrors[0] as KinetikClientError).status).toBe(403);
  });

  it('streams isolated operator events and redacted session.unavailable via subscribeOperatorEvents', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const operatorEvents: KinetikStreamEvent[] = [];
    const opSub = operator.subscribeOperatorEvents({
      onEvent: (event) => operatorEvents.push(event),
    });

    await new Promise((r) => setTimeout(r, 15));

    const q1 = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 2 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const s1 = await customer.createSession({ quoteId: q1.quote.id });
    await customer.dispatchEvent(s1.session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card_1' },
    });

    // Another operator (admin simulating rival assignment via workflow) or claim by operator
    await operator.dispatchEvent(s1.session.id, { event: 'CLAIM' });
    await operator.publishTelemetry(s1.session.id, {
      coordinates: PICKUP,
      speedKmh: 30,
    });

    await new Promise((r) => setTimeout(r, 30));
    opSub.close();
    await opSub.done;

    expect(operatorEvents[0]?.type).toBe('tenant.snapshot');
    expect(
      operatorEvents.some((e) => e.type === 'dispatch.requested' && e.sessionId === s1.session.id),
    ).toBe(true);
    expect(
      operatorEvents.some((e) => e.type === 'session.telemetry' && e.sessionId === s1.session.id),
    ).toBe(true);

    // Customers receive 403 on subscribeOperatorEvents
    const customerErrors: unknown[] = [];
    const forbiddenSub = customer.subscribeOperatorEvents({
      maxRetries: 0,
      onEvent: () => {},
      onError: (err) => customerErrors.push(err),
    });
    await forbiddenSub.done;
    expect(customerErrors).toHaveLength(1);
    expect(customerErrors[0]).toBeInstanceOf(KinetikClientError);
    expect((customerErrors[0] as KinetikClientError).status).toBe(403);
  });

  it('retrieves stored quotes via getQuote and exposes quoteSummary on createSession and getSession', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const quoteInputs = { origin: PICKUP, destination: DROPOFF, vehicleTier: 'xl' };
    const { quote } = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: quoteInputs,
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });

    const fetchedQuote = await customer.getQuote(quote.id);
    expect(fetchedQuote.quote.id).toBe(quote.id);
    expect(fetchedQuote.quote.cartContext.inputs).toEqual(quoteInputs);

    // Unassigned operator before session exists gets 404 QUOTE_NOT_FOUND
    await expect(operator.getQuote(quote.id)).rejects.toMatchObject({
      status: 404,
      code: 'QUOTE_NOT_FOUND',
    });

    const created = await customer.createSession({ quoteId: quote.id });
    expect(created.quoteSummary).toEqual({
      id: quote.id,
      productSlug: 'city-ride',
      inputs: quoteInputs,
      metrics: { distanceMiles: 3 },
      subtotalMinor: 1000,
      totalMinor: 1000,
      currency: 'USD',
    });

    const fetchedSession = await customer.getSession(created.session.id);
    expect(fetchedSession.quoteSummary).toEqual(created.quoteSummary);
  });

  it('forwards expectedVersion and allowAutoIncrement on admin definition upserts', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');

    const p1 = await admin.admin.upsertProduct(product, { expectedVersion: null });
    expect(p1.version).toBe(1);
    const rs1 = await admin.admin.upsertRuleSet(ruleSet, { expectedVersion: null });
    expect(rs1.version).toBe(1);
    const wf1 = await admin.admin.upsertWorkflow(workflow, { expectedVersion: null });
    expect(wf1.version).toBe(1);

    const p2 = await admin.admin.upsertProduct(
      { ...p1, name: 'City Ride v2' },
      { expectedVersion: 1 },
    );
    expect(p2.version).toBe(2);

    await expect(
      admin.admin.upsertProduct({ ...p1, name: 'Stale Ride' }, { expectedVersion: 1 }),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    const rs2 = await admin.admin.upsertRuleSet(
      { ...rs1, name: 'City Ride Pricing v2' },
      { expectedVersion: 1 },
    );
    expect(rs2.version).toBe(2);
    await expect(
      admin.admin.upsertRuleSet({ ...rs1, name: 'Stale Pricing' }, { expectedVersion: 1 }),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    const wf2 = await admin.admin.upsertWorkflow(
      { ...wf1, name: 'Ride Flow v2' },
      { allowAutoIncrement: true },
    );
    expect(wf2.version).toBe(2);

    const rsVersions = await admin.admin.listRuleSetVersions(rs1.id);
    expect(rsVersions.map((v) => v.version)).toEqual([2, 1]);
    expect((await admin.admin.getRuleSetVersion(rs1.id, 1)).name).toBe(rs1.name);
    expect((await admin.admin.getRuleSetVersion(rs1.id, 2)).name).toBe('City Ride Pricing v2');

    const wfVersions = await admin.admin.listWorkflowVersions(wf1.id);
    expect(wfVersions.map((v) => v.version)).toEqual([2, 1]);
    expect((await admin.admin.getWorkflowVersion(wf1.id, 1)).name).toBe(wf1.name);
    expect((await admin.admin.getWorkflowVersion(wf1.id, 2)).name).toBe('Ride Flow v2');

    await expect(admin.admin.getRuleSetVersion(rs1.id, 0)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_VERSION',
    });
    await expect(admin.admin.listWorkflowVersions('wf_missing')).rejects.toMatchObject({
      status: 404,
      code: 'WORKFLOW_NOT_FOUND',
    });
  });

  it('paginates listSessions with cursor and nextCursor and surfaces 400 INVALID_CURSOR', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const createdIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { quote } = await customer.createQuote({
        productSlug: 'city-ride',
        inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
        metrics: { distanceMiles: 2 + i },
        environment: { geofences: { downtown: GEOFENCE } },
      });
      const { session } = await customer.createSession({ quoteId: quote.id });
      createdIds.push(session.id);
    }

    const collected: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await customer.listSessions({ limit: 2, cursor });
      collected.push(...page.sessions.map((s) => s.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(collected).toHaveLength(5);
    expect(new Set(collected)).toEqual(new Set(createdIds));

    await expect(customer.listSessions({ cursor: '%%%bad%%%' })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CURSOR',
    });
  });

  it('paginates and searches admin.listCustomers with cursor, query, and 400 INVALID_CURSOR', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');

    const createdIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const cust = await admin.admin.upsertCustomer({
        id: `cust_paged_${i}`,
        profile: {
          displayName: i === 2 ? 'Promo 100% Winner' : `Customer ${i}`,
          email: `c${i}@example.com`,
        },
        createdAt: `2026-12-24T09:0${i}:00.000Z`,
        updatedAt: `2026-12-24T09:0${i}:00.000Z`,
      });
      createdIds.push(cust.id);
    }

    const collected: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await admin.admin.listCustomers({ limit: 2, cursor });
      collected.push(...page.customers.map((c) => c.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(collected).toHaveLength(5);
    expect(new Set(collected)).toEqual(new Set(createdIds));

    const searched = await admin.admin.listCustomers({ query: '100%' });
    expect(searched.customers.map((c) => c.id)).toEqual(['cust_paged_2']);
    expect(searched.nextCursor).toBeNull();

    await expect(admin.admin.listCustomers({ cursor: '%%%bad%%%' })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CURSOR',
    });
  });

  it('forwards reporting filters and sortBy on listSessions and admin.getSessionReport', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const { quote } = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const { session } = await customer.createSession({ quoteId: quote.id });

    const filtered = await admin.listSessions({
      states: ['Quote', 'Matched'],
      productId: product.id,
      createdAfter: '2026-12-22T00:00:00.000Z',
      createdBefore: '2026-12-22T23:59:59.000Z',
      updatedAfter: '2026-12-22T00:00:00.000Z',
      updatedBefore: '2026-12-22T23:59:59.000Z',
      sortBy: 'createdAt',
      limit: 10,
    });
    expect(filtered.sessions.map((s) => s.id)).toEqual([session.id]);
    expect(filtered.sessions[0]?.quoteSummary?.id).toBe(quote.id);

    const report = await admin.admin.getSessionReport({
      states: ['Quote'],
      productId: product.id,
      createdAfter: '2026-12-22T00:00:00.000Z',
      groupBy: 'productId',
    });
    expect(report.count).toBe(1);
    expect(report.byState.Quote).toBe(1);
    expect(report.byCurrency.USD?.quotedTotalMinor).toBe(quote.result.totalMinor);
    expect(report.groupBy).toBe('productId');
    expect(report.groups?.[product.id]?.count).toBe(1);

    await expect(customer.admin.getSessionReport()).rejects.toMatchObject({
      status: 403,
      code: 'ADMIN_REQUIRED',
    });
  });

  it('supports client.getOperatorSessionReport with operator scoping and tipMinor totals', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const { quote } = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const { session } = await customer.createSession({ quoteId: quote.id });
    await customer.dispatchEvent(session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card' },
    });
    await operator.dispatchEvent(session.id, { event: 'CLAIM' });
    await operator.dispatchEvent(session.id, {
      event: 'COMPLETE',
      payload: { actualDistanceMiles: 5, tipMinor: 250 },
    });

    const opReport = await operator.getOperatorSessionReport({ groupBy: 'productId' });
    expect(opReport.count).toBe(1);
    expect(opReport.byCurrency.USD).toMatchObject({
      sessionCount: 1,
      tipMinor: 250,
      capturedMinor: 1650,
      netCapturedMinor: 1650,
    });
    expect(opReport.groupBy).toBe('productId');
    expect(opReport.groups?.[product.id]?.count).toBe(1);

    await expect(
      operator.getOperatorSessionReport({ operatorId: 'other_op' }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(operator.getOperatorSessionReport({ customerId: 'cust_1' })).rejects.toMatchObject(
      {
        status: 403,
        code: 'FORBIDDEN',
      },
    );
    await expect(customer.getOperatorSessionReport()).rejects.toMatchObject({
      status: 403,
      code: 'OPERATOR_REQUIRED',
    });

    const adminOpReport = await admin.getOperatorSessionReport({ operatorId: 'u_op' });
    expect(adminOpReport.count).toBe(1);
    expect(adminOpReport.byCurrency.USD?.tipMinor).toBe(250);
  });

  it('stops reconnecting SSE on genuine Kinetik 403/404 envelopes while retrying proxy HTML 404 and transient errors', async () => {
    const encoder = new TextEncoder();

    // 1. Genuine Kinetik 404 SESSION_NOT_FOUND stops immediately without retrying
    let notFoundAttempts = 0;
    const notFoundErrors: unknown[] = [];
    const notFoundStates: StreamConnectionState[] = [];
    const notFoundSub = subscribeToSessionStream({
      url: 'https://kinetik.test/v1/checkout/sessions/sess_missing/stream',
      fetchImpl: async () => {
        notFoundAttempts += 1;
        return Response.json(
          { ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Not found' } },
          { status: 404 },
        );
      },
      buildHeaders: async () => ({ Authorization: 'Bearer tok_op' }),
      options: {
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 10,
        maxRetries: 3,
        onEvent: () => {},
        onError: (err) => notFoundErrors.push(err),
        onStateChange: (state) => notFoundStates.push(state),
      },
    });
    await notFoundSub.done;
    expect(notFoundAttempts).toBe(1);
    expect(notFoundErrors).toHaveLength(1);
    expect(notFoundErrors[0]).toMatchObject({
      name: 'KinetikClientError',
      status: 404,
      code: 'SESSION_NOT_FOUND',
    });
    expect(notFoundStates).not.toContain('reconnecting');
    expect(notFoundStates.at(-1)).toBe('closed');

    // 2. Genuine Kinetik 403 stops immediately without retrying
    let forbiddenAttempts = 0;
    const forbiddenStates: StreamConnectionState[] = [];
    const forbiddenSub = subscribeToSessionStream({
      url: 'https://kinetik.test/v1/operator/events/stream',
      fetchImpl: async () => {
        forbiddenAttempts += 1;
        return Response.json(
          { ok: false, error: { code: 'OPERATOR_REQUIRED', message: 'Forbidden' } },
          { status: 403 },
        );
      },
      buildHeaders: async () => ({ Authorization: 'Bearer tok_cust' }),
      options: {
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 10,
        maxRetries: 3,
        onEvent: () => {},
        onStateChange: (state) => forbiddenStates.push(state),
      },
    });
    await forbiddenSub.done;
    expect(forbiddenAttempts).toBe(1);
    expect(forbiddenStates).not.toContain('reconnecting');
    expect(forbiddenStates.at(-1)).toBe('closed');

    // 3. Proxy HTML 404 (code: STREAM_ERROR) still retries and recovers
    let proxyAttempts = 0;
    const receivedIds: string[] = [];
    const proxyStates: StreamConnectionState[] = [];
    const proxySub = subscribeToSessionStream({
      url: 'https://kinetik.test/v1/checkout/sessions/sess_1/stream',
      fetchImpl: async () => {
        proxyAttempts += 1;
        if (proxyAttempts === 1) {
          return new Response('<html><body>404 Bad Gateway</body></html>', {
            status: 404,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (proxyAttempts === 2) {
          throw new KinetikClientError({
            status: 404,
            code: 'INVALID_RESPONSE',
            message: 'proxy error',
          });
        }
        if (proxyAttempts === 3) {
          throw new KinetikClientError({
            status: 404,
            code: 'REQUEST_FAILED',
            message: 'transient error',
          });
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `id: evt_recovered\nevent: session.snapshot\ndata: ${JSON.stringify({
                  id: 'evt_recovered',
                  type: 'session.snapshot',
                  tenantId: 'tnt',
                  sessionId: 'sess_1',
                  timestamp: '2026-12-22T08:00:00Z',
                  data: {},
                })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
      buildHeaders: async () => ({ Authorization: 'Bearer tok_op' }),
      options: {
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 10,
        maxRetries: 3,
        onEvent: (event) => receivedIds.push(event.id),
        onStateChange: (state) => proxyStates.push(state),
      },
    });
    await proxySub.done;
    expect(proxyAttempts).toBe(4);
    expect(receivedIds).toEqual(['evt_recovered']);
    expect(proxyStates).toContain('reconnecting');
    expect(proxyStates.at(-1)).toBe('closed');
  });

  it('sends session metadata and serializes metadata/excludeMetadata filters and expanded groupBy', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    // Customer cannot set metadata
    await expect(
      customer.createSession({
        productId: product.id,
        metadata: { synthetic: true },
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Admin creates a seeded ride with metadata
    const qSynth = await admin.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 4 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const synth = await admin.createSession({
      quoteId: qSynth.quote.id,
      metadata: { synthetic: true, batch: 3, tag: 'seed' },
    });
    expect(synth.session.metadata).toEqual({ synthetic: true, batch: 3, tag: 'seed' });

    // Customer creates a real ride with no metadata and completes it with a tip
    const qReal = await customer.createQuote({
      productSlug: 'city-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
      metrics: { distanceMiles: 3 },
      environment: { geofences: { downtown: GEOFENCE } },
    });
    const real = await customer.createSession({ quoteId: qReal.quote.id });
    expect(real.session.metadata).toBeUndefined();
    await customer.dispatchEvent(real.session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card' },
    });
    await operator.dispatchEvent(real.session.id, { event: 'CLAIM' });
    await operator.dispatchEvent(real.session.id, {
      event: 'COMPLETE',
      payload: { actualDistanceMiles: 5, tipMinor: 150 },
    });

    const onlySynth = await admin.listSessions({ metadata: { synthetic: true, batch: 3 } });
    expect(onlySynth.sessions.map((s) => s.id)).toEqual([synth.session.id]);

    const onlyReal = await admin.listSessions({ excludeMetadata: { synthetic: true } });
    expect(onlyReal.sessions.map((s) => s.id)).toEqual([real.session.id]);

    const dayReport = await admin.admin.getSessionReport({
      excludeMetadata: { synthetic: true },
      groupBy: 'day',
    });
    expect(dayReport.count).toBe(1);
    expect(dayReport.groupBy).toBe('day');
    expect(dayReport.groups?.['2026-12-22']?.byCurrency.USD?.tipMinor).toBe(150);

    const statusReport = await admin.admin.getSessionReport({ groupBy: 'status' });
    expect(statusReport.groupBy).toBe('status');
    expect(statusReport.groups?.active?.count).toBe(1);
    expect(statusReport.groups?.completed?.count).toBe(1);

    const opStateReport = await operator.getOperatorSessionReport({
      excludeMetadata: { synthetic: true },
      groupBy: 'state',
    });
    expect(opStateReport.groupBy).toBe('state');
    expect(opStateReport.groups?.Done?.count).toBe(1);

    // Serializes timeZone on both admin and operator report endpoints (2026-12-22T08:00:00Z is 2026-12-21T22:00:00-10:00 in Pacific/Honolulu)
    const adminHstReport = await admin.admin.getSessionReport({
      excludeMetadata: { synthetic: true },
      groupBy: 'day',
      timeZone: 'Pacific/Honolulu',
    });
    expect(adminHstReport.count).toBe(1);
    expect(Object.keys(adminHstReport.groups ?? {})).toEqual(['2026-12-21']);

    const opHstReport = await operator.getOperatorSessionReport({
      excludeMetadata: { synthetic: true },
      groupBy: 'day',
      timeZone: 'Pacific/Honolulu',
    });
    expect(opHstReport.count).toBe(1);
    expect(Object.keys(opHstReport.groups ?? {})).toEqual(['2026-12-21']);

    await expect(
      admin.admin.getSessionReport({ groupBy: 'day', timeZone: 'Mars/Olympus' }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_QUERY' });
  });

  it('updates session metadata via admin.updateSessionMetadata with merge, delete, and replace', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');
    const customer = harness.makeClient('tok_cust');
    const operator = harness.makeClient('tok_op');

    await admin.admin.upsertProduct(product);
    await admin.admin.upsertRuleSet(ruleSet);
    await admin.admin.upsertWorkflow(workflow);

    const { session } = await customer.createSession({ productId: product.id });

    await expect(
      customer.admin.updateSessionMetadata(session.id, { metadata: { synthetic: true } }),
    ).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    await expect(
      operator.admin.updateSessionMetadata(session.id, { metadata: { synthetic: true } }),
    ).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });

    const merged = await admin.admin.updateSessionMetadata(session.id, {
      metadata: { testAccount: true, batch: 4 },
    });
    expect(merged.metadata).toEqual({ testAccount: true, batch: 4 });

    const deleted = await admin.admin.updateSessionMetadata(session.id, {
      metadata: { batch: null, note: 'manual' },
      mode: 'merge',
    });
    expect(deleted.metadata).toEqual({ testAccount: true, note: 'manual' });

    const replaced = await admin.admin.updateSessionMetadata(session.id, {
      metadata: { final: true },
      mode: 'replace',
    });
    expect(replaced.metadata).toEqual({ final: true });
  });

  it('publishes definitions atomically via admin.publishDefinitions and surfaces conflict details', async () => {
    const harness = createHarness();
    const admin = harness.makeClient('tok_admin');

    const created = await admin.admin.publishDefinitions({
      products: [{ product, options: { expectedVersion: null } }],
      ruleSet: { ruleSet, options: { expectedVersion: null } },
      workflow: { workflow, options: { expectedVersion: null } },
    });
    expect(created.products[0]?.version).toBe(1);
    expect(created.ruleSet?.version).toBe(1);
    expect(created.workflow?.version).toBe(1);

    await admin.admin.upsertRuleSet(
      { ...ruleSet, name: 'City Ride Pricing v2' },
      { expectedVersion: 1 },
    );

    await expect(
      admin.admin.publishDefinitions({
        products: [
          { product: { ...product, name: 'Should Rollback' }, options: { expectedVersion: 1 } },
        ],
        ruleSet: { ruleSet: { ...ruleSet, name: 'Stale RS' }, options: { expectedVersion: 1 } },
        workflow: { workflow, options: { expectedVersion: 1 } },
      }),
    ).rejects.toMatchObject({
      name: 'KinetikClientError',
      status: 409,
      code: 'VERSION_CONFLICT',
      details: expect.objectContaining({ artifactKind: 'ruleSet', artifactId: ruleSet.id }),
    });

    expect((await admin.admin.listProducts())[0]?.name).toBe('City Ride');
  });
});
