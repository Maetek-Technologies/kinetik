import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import type { CheckoutWorkflow, GeoPoint, OnDemandService, RuleSet } from '@maetek/kinetik-core';
import { type KinetikAuthContext, createKinetikServer } from '@maetek/kinetik-server';
import { describe, expect, it, vi } from 'vitest';
import {
  type FetchLike,
  KinetikClientError,
  type OfflineQueueBridge,
  type QueuedOperatorCommand,
  classifyOfflineSyncError,
  createKinetikClient,
  createOfflineCommandQueue,
  flushOfflineQueue,
  generateIdempotencyKey,
} from '../src/index';

const TENANT_ID = 'tnt_offline_test';
const PICKUP: GeoPoint = { lat: 37.7749, lng: -122.4194 };
const DROPOFF: GeoPoint = { lat: 37.7897, lng: -122.4014 };

const product: OnDemandService = {
  id: 'prod_offline_ride',
  tenantId: TENANT_ID,
  slug: 'offline-ride',
  name: 'Offline Ride',
  version: 1,
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultWorkflowId: 'wf_offline_ride',
  defaultRuleSetId: 'rs_offline_ride',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['origin', 'destination', 'vehicleTier'],
    properties: {
      origin: { type: 'object', format: 'coordinates', properties: {} },
      destination: { type: 'object', format: 'coordinates', properties: {} },
      vehicleTier: { type: 'string', enum: ['standard'] },
    },
  },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
    serviceTiers: [{ code: 'standard', label: 'Standard', capacity: 4 }],
  },
};

const ruleSet: RuleSet = {
  id: 'rs_offline_ride',
  tenantId: TENANT_ID,
  name: 'Offline Ride Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base_fare',
      name: 'Base fare',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: {},
      actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 1200 }],
    },
  ],
};

const workflow: CheckoutWorkflow = {
  id: 'wf_offline_ride',
  tenantId: TENANT_ID,
  name: 'Offline Ride Workflow',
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
      label: 'Waiting for Driver',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment' },
      transitions: [
        {
          event: 'ACCEPT_DISPATCH',
          target: 'Matched',
          allowedActors: ['operator'],
          effects: [{ type: 'ASSIGN_OPERATOR' }],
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
          event: 'TRIP_STARTED',
          target: 'InProgress',
          allowedActors: ['operator'],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'operator'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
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
          event: 'TRIP_COMPLETED',
          target: 'Completed',
          allowedActors: ['operator'],
          effects: [{ type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    Completed: {
      id: 'Completed',
      label: 'Completed',
      terminal: true,
      uiStepSchema: { stepType: 'post_fulfillment' },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'post_fulfillment' },
      transitions: [
        {
          event: 'REFUND',
          target: 'Refunded',
          allowedActors: ['admin'],
        },
      ],
    },
    Refunded: {
      id: 'Refunded',
      label: 'Refunded',
      terminal: true,
      uiStepSchema: { stepType: 'post_fulfillment' },
      transitions: [],
    },
  },
};

async function createRideHarness() {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    now: () => '2026-12-24T10:00:00Z',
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
    now: () => '2026-12-24T10:00:00Z',
    generateId: (prefix) => `${prefix}_${++seq}`,
    auth: {
      verifyRequest: (req) => {
        const token = req.headers.get('Authorization')?.replace('Bearer ', '');
        return token ? (users[token] ?? null) : null;
      },
    },
  });

  const serverFetch: FetchLike = async (input, init) => server.fetch(new Request(input, init));

  const makeClient = (token: string, customFetch: FetchLike = serverFetch) =>
    createKinetikClient({
      baseUrl: 'https://kinetik.test',
      tenantId: TENANT_ID,
      getAuthToken: () => token,
      fetch: customFetch,
    });

  const admin = makeClient('tok_admin');
  const customer = makeClient('tok_cust');
  const operator = makeClient('tok_op');

  await admin.admin.upsertProduct(product);
  await admin.admin.upsertRuleSet(ruleSet);
  await admin.admin.upsertWorkflow(workflow);

  const createMatchedRide = async () => {
    const { quote } = await customer.createQuote({
      productSlug: 'offline-ride',
      inputs: { origin: PICKUP, destination: DROPOFF, vehicleTier: 'standard' },
    });
    const created = await customer.createSession({ quoteId: quote.id });
    await customer.dispatchEvent(created.session.id, {
      event: 'AUTHORIZE',
      payload: { paymentMethodId: 'pm_card' },
    });
    const matched = await operator.dispatchEvent(created.session.id, {
      event: 'ACCEPT_DISPATCH',
    });
    return matched.session;
  };

  return { customer, operator, makeClient, serverFetch, createMatchedRide };
}

describe('offline command queue sync', () => {
  it('drops permanently rejected command and remaining commands for that session while continuing to flush other sessions', async () => {
    const { customer, operator, createMatchedRide } = await createRideHarness();
    const rideA = await createMatchedRide();
    const rideB = await createMatchedRide();

    // Rider cancels Ride A while operator is offline in a tunnel
    await customer.dispatchEvent(rideA.id, { event: 'CANCEL' });

    const queue = createOfflineCommandQueue();
    await queue.enqueue({
      idempotencyKey: 'idem_a_start',
      sessionId: rideA.id,
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: {},
      createdAt: '2026-12-24T10:01:00Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'idem_a_gps',
      sessionId: rideA.id,
      kind: 'telemetry',
      payload: { coordinates: PICKUP, speedKmh: 28 },
      createdAt: '2026-12-24T10:01:05Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'idem_b_start',
      sessionId: rideB.id,
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: {},
      createdAt: '2026-12-24T10:01:10Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'idem_a_complete',
      sessionId: rideA.id,
      kind: 'transition',
      event: 'TRIP_COMPLETED',
      payload: {},
      createdAt: '2026-12-24T10:01:15Z',
      attempts: 0,
    });

    const result = await flushOfflineQueue(queue, operator);

    expect(result.flushed).toBe(1);
    expect(result.remaining).toBe(0);
    expect(result.error).toBeUndefined();
    expect(result.dropped.map((entry) => entry.command.idempotencyKey)).toEqual([
      'idem_a_start',
      'idem_a_gps',
      'idem_a_complete',
    ]);
    expect(result.dropped.every((entry) => entry.code === 'ILLEGAL_TRANSITION')).toBe(true);
    expect(await queue.list()).toEqual([]);

    const rideBAfter = await operator.getSession(rideB.id);
    expect(rideBAfter.session.currentState).toBe('InProgress');
  });

  it('treats network error, 408, 429, 503, and 409 TRANSITION_IN_PROGRESS/SESSION_CONFLICT as transient and records attempt without dropping', async () => {
    expect(classifyOfflineSyncError(new TypeError('Failed to fetch'))).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({ status: 408, code: 'REQUEST_TIMEOUT', message: 'Timed out' }),
      ),
    ).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({ status: 429, code: 'RATE_LIMITED', message: 'Too many requests' }),
      ),
    ).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Unavailable',
        }),
      ),
    ).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({
          status: 409,
          code: 'TRANSITION_IN_PROGRESS',
          message: 'Transition lock busy',
        }),
      ),
    ).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({
          status: 409,
          code: 'REQUEST_IN_PROGRESS',
          message: 'Idempotent request in flight',
        }),
      ),
    ).toBe('transient');
    expect(
      classifyOfflineSyncError(
        new KinetikClientError({
          status: 409,
          code: 'SESSION_CONFLICT',
          message: 'Concurrent revision conflict',
        }),
      ),
    ).toBe('transient');

    // Permanent classifications
    for (const [status, code] of [
      [400, 'BAD_REQUEST'],
      [403, 'FORBIDDEN'],
      [404, 'SESSION_NOT_FOUND'],
      [409, 'IDEMPOTENCY_CONFLICT'],
      [422, 'ILLEGAL_TRANSITION'],
    ] as const) {
      expect(
        classifyOfflineSyncError(new KinetikClientError({ status, code, message: code })),
      ).toBe('permanent');
    }

    const { makeClient, serverFetch, createMatchedRide } = await createRideHarness();
    const ride = await createMatchedRide();

    const transientResponses: Array<() => Promise<Response>> = [
      async () => {
        throw new TypeError('network unreachable');
      },
      async () =>
        Response.json(
          { ok: false, error: { code: 'REQUEST_TIMEOUT', message: 'Request timed out' } },
          { status: 408 },
        ),
      async () =>
        Response.json(
          { ok: false, error: { code: 'RATE_LIMITED', message: 'Slow down' } },
          { status: 429 },
        ),
      async () =>
        Response.json(
          { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Gateway down' } },
          { status: 503 },
        ),
      async () =>
        Response.json(
          { ok: false, error: { code: 'TRANSITION_IN_PROGRESS', message: 'Busy transition' } },
          { status: 409 },
        ),
      async () =>
        Response.json(
          { ok: false, error: { code: 'REQUEST_IN_PROGRESS', message: 'In flight' } },
          { status: 409 },
        ),
      async () =>
        Response.json(
          { ok: false, error: { code: 'SESSION_CONFLICT', message: 'CAS conflict' } },
          { status: 409 },
        ),
    ];

    let callIndex = 0;
    const flakyOperator = makeClient('tok_op', async (input, init) => {
      const handler = transientResponses[callIndex];
      callIndex += 1;
      if (handler) {
        return handler();
      }
      return serverFetch(input, init);
    });

    const queue = createOfflineCommandQueue();
    await queue.enqueue({
      idempotencyKey: 'idem_transient_1',
      sessionId: ride.id,
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: {},
      createdAt: '2026-12-24T10:02:00Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'idem_transient_2',
      sessionId: ride.id,
      kind: 'transition',
      event: 'TRIP_COMPLETED',
      payload: {},
      createdAt: '2026-12-24T10:02:05Z',
      attempts: 0,
    });

    const expectedErrors = [
      'network unreachable',
      'Request timed out',
      'Slow down',
      'Gateway down',
      'Busy transition',
      'In flight',
      'CAS conflict',
    ];

    for (let i = 0; i < expectedErrors.length; i += 1) {
      const res = await flushOfflineQueue(queue, flakyOperator);
      expect(res.flushed).toBe(0);
      expect(res.remaining).toBe(2);
      expect(res.dropped).toEqual([]);
      expect(res.error).toBe(expectedErrors[i]);

      const listed = await queue.list();
      expect(listed).toHaveLength(2);
      expect(listed[0]?.idempotencyKey).toBe('idem_transient_1');
      expect(listed[0]?.attempts).toBe(i + 1);
      expect(listed[0]?.lastError).toBe(expectedErrors[i]);
      expect(listed[1]?.idempotencyKey).toBe('idem_transient_2');
      expect(listed[1]?.attempts).toBe(0);
    }

    // Once transient failures clear, both commands flush in FIFO order
    const recovered = await flushOfflineQueue(queue, flakyOperator);
    expect(recovered).toEqual({
      flushed: 2,
      remaining: 0,
      dropped: [],
    });
    expect(await queue.list()).toEqual([]);

    const finalRide = await flakyOperator.getSession(ride.id);
    expect(finalRide.session.currentState).toBe('Completed');
  });

  it('respects dropSessionOnPermanentError: false by dropping only the rejected command', async () => {
    const { operator, createMatchedRide } = await createRideHarness();
    const ride = await createMatchedRide();

    const queue = createOfflineCommandQueue();
    // TRIP_COMPLETED is illegal while ride is still in Matched (422 ILLEGAL_TRANSITION)
    await queue.enqueue({
      idempotencyKey: 'idem_premature_complete',
      sessionId: ride.id,
      kind: 'transition',
      event: 'TRIP_COMPLETED',
      payload: {},
      createdAt: '2026-12-24T10:03:00Z',
      attempts: 0,
    });
    // TRIP_STARTED is valid from Matched -> InProgress
    await queue.enqueue({
      idempotencyKey: 'idem_valid_start',
      sessionId: ride.id,
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: {},
      createdAt: '2026-12-24T10:03:05Z',
      attempts: 0,
    });

    const result = await flushOfflineQueue(queue, operator, {
      dropSessionOnPermanentError: false,
    });

    expect(result.flushed).toBe(1);
    expect(result.remaining).toBe(0);
    expect(result.error).toBeUndefined();
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0]?.command.idempotencyKey).toBe('idem_premature_complete');
    expect(result.dropped[0]?.code).toBe('ILLEGAL_TRANSITION');
    expect(await queue.list()).toEqual([]);

    const updatedRide = await operator.getSession(ride.id);
    expect(updatedRide.session.currentState).toBe('InProgress');
  });

  it('delegates all queue operations including recordAttempt to a custom bridge and supports in-memory deduplication', async () => {
    const key = generateIdempotencyKey();
    expect(typeof key).toBe('string');
    expect(key.length).toBeGreaterThan(0);

    // In-memory deduplication, recordAttempt on missing key, and clear
    const memQueue = createOfflineCommandQueue();
    const cmd: QueuedOperatorCommand = {
      idempotencyKey: 'idem_mem_1',
      sessionId: 'sess_1',
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: { a: 1 },
      createdAt: '2026-12-24T10:04:00Z',
      attempts: 0,
    };
    await memQueue.enqueue(cmd);
    const dup = await memQueue.enqueue({ ...cmd, event: 'OTHER' });
    expect(dup.event).toBe('TRIP_STARTED');
    expect(await memQueue.recordAttempt('missing_key', 'boom')).toBeNull();
    const attempted = await memQueue.recordAttempt('idem_mem_1', 'timeout');
    expect(attempted?.attempts).toBe(1);
    expect(attempted?.lastError).toBe('timeout');
    expect(await memQueue.clear()).toBe(1);
    expect(await memQueue.list()).toEqual([]);

    // Custom persistence bridge delegation
    const bridge: OfflineQueueBridge = {
      enqueue: vi.fn(async (c) => c),
      list: vi.fn(async () => [cmd]),
      ack: vi.fn(async () => true),
      recordAttempt: vi.fn(async (idempotencyKey, lastError) => ({
        ...cmd,
        idempotencyKey,
        attempts: 1,
        ...(lastError !== undefined ? { lastError } : {}),
      })),
      clear: vi.fn(async () => 1),
    };

    const bridgedQueue = createOfflineCommandQueue(bridge);
    await bridgedQueue.enqueue(cmd);
    expect(bridge.enqueue).toHaveBeenCalledWith(cmd);
    expect(await bridgedQueue.list()).toEqual([cmd]);
    expect(await bridgedQueue.recordAttempt('idem_mem_1', '503 unavailable')).toMatchObject({
      idempotencyKey: 'idem_mem_1',
      attempts: 1,
      lastError: '503 unavailable',
    });
    expect(bridge.recordAttempt).toHaveBeenCalledWith('idem_mem_1', '503 unavailable');
    expect(await bridgedQueue.ack('idem_mem_1')).toBe(true);
    expect(bridge.ack).toHaveBeenCalledWith('idem_mem_1');
    expect(await bridgedQueue.clear()).toBe(1);
    expect(bridge.clear).toHaveBeenCalledTimes(1);
  });
});
