import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  CheckoutSessionSchema,
  type GeoPoint,
  type KinetikStreamEvent,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it, vi } from 'vitest';
import { type KinetikAuthContext, type KinetikServerConfig, createKinetikServer } from '../src';

const TENANT = 'tnt_rides';
const OTHER_TENANT = 'tnt_other';
const ORIGIN: GeoPoint = { lat: 37.7749, lng: -122.4194 };
const DESTINATION: GeoPoint = { lat: 37.7897, lng: -122.4014 };

interface ParsedFrame {
  id: string;
  event: string;
  data: KinetikStreamEvent;
}

function parseSseFrames(text: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
  for (const block of text.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) {
      continue;
    }
    let id = '';
    let event = '';
    let rawData = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('id: ')) {
        id = line.slice(4);
      } else if (line.startsWith('event: ')) {
        event = line.slice(7);
      } else if (line.startsWith('data: ')) {
        rawData = line.slice(6);
      }
    }
    if (event && rawData) {
      frames.push({ id, event, data: JSON.parse(rawData) as KinetikStreamEvent });
    }
  }
  return frames;
}

async function readSnapshotFrame(response: Response): Promise<ParsedFrame> {
  const controller = new AbortController();
  const reader = response.body?.getReader();
  expect(reader).toBeDefined();
  const decoder = new TextDecoder();
  let buffer = '';
  while (parseSseFrames(buffer).length < 1) {
    const chunk = await reader?.read();
    if (!chunk || chunk.done) {
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
  }
  await reader?.cancel();
  controller.abort();
  const frames = parseSseFrames(buffer);
  expect(frames.length).toBeGreaterThanOrEqual(1);
  return frames[0] as ParsedFrame;
}

async function createFixture(
  overrides: Partial<KinetikServerConfig> = {},
  options: { wrapStorage?: (storage: MemoryStorageAdapter) => KinetikServerConfig['storage'] } = {},
) {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter();
  const eventBus = new MemoryEventBusAdapter();
  let nowMs = Date.parse('2026-12-24T15:00:00.000Z');

  for (const tid of [TENANT, OTHER_TENANT]) {
    await storage.saveRuleSet(
      tid,
      validateRuleSet({
        id: 'rs_ride',
        tenantId: tid,
        name: 'Ride Pricing',
        version: 1,
        currency: 'USD',
        roundingMode: 'half_even',
        rules: [
          {
            id: 'base',
            name: 'Base',
            phase: 'base_rate',
            priority: 1,
            enabled: true,
            conditions: {},
            actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 1800 }],
          },
        ],
      }),
    );

    await storage.saveProduct(
      tid,
      validateProduct({
        id: 'prod_ride',
        tenantId: tid,
        slug: 'ride',
        name: 'MetroRide',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_ride',
        defaultWorkflowId: 'wf_ride',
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
      }),
    );

    await storage.saveWorkflow(
      tid,
      validateWorkflow({
        id: 'wf_ride',
        tenantId: tid,
        name: 'Ride Workflow',
        version: 1,
        initialState: 'Quote',
        states: {
          Quote: {
            id: 'Quote',
            label: 'Quote',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'REQUEST_RIDE',
                target: 'Searching',
                allowedActors: ['customer'],
                effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
              },
            ],
          },
          Searching: {
            id: 'Searching',
            label: 'Searching',
            uiStepSchema: { stepType: 'awaiting_assignment' },
            transitions: [
              {
                event: 'ACCEPT_RIDE',
                target: 'Active',
                allowedActors: ['operator'],
                effects: [{ type: 'ASSIGN_OPERATOR' }],
              },
            ],
          },
          Active: {
            id: 'Active',
            label: 'Active',
            uiStepSchema: { stepType: 'live_fulfillment' },
            transitions: [
              {
                event: 'SLOW_CHECKPOINT',
                target: 'EnRoute',
                allowedActors: ['operator'],
                effects: [{ type: 'CUSTOM', params: { name: 'slowCheckpoint' } }],
              },
              {
                event: 'RELEASE_RIDE',
                target: 'Searching',
                allowedActors: ['operator', 'admin'],
                effects: [{ type: 'UNASSIGN_OPERATOR' }],
              },
              {
                event: 'REASSIGN_RIDE',
                target: 'Active',
                allowedActors: ['admin'],
                effects: [{ type: 'ASSIGN_OPERATOR' }],
              },
              {
                event: 'COMPLETE_RIDE',
                target: 'Completed',
                allowedActors: ['operator'],
                effects: [{ type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          EnRoute: {
            id: 'EnRoute',
            label: 'En Route',
            uiStepSchema: { stepType: 'live_fulfillment' },
            transitions: [
              {
                event: 'COMPLETE_RIDE',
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
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );
  }

  const tokens: Record<string, KinetikAuthContext> = {
    'Bearer admin': { userId: 'u_admin', role: 'admin', tenantId: TENANT },
    'Bearer system': { userId: 'u_system', role: 'system', tenantId: TENANT },
    'Bearer rider1': { userId: 'u_rider_1', role: 'customer', tenantId: TENANT },
    'Bearer rider2': { userId: 'u_rider_2', role: 'customer', tenantId: TENANT },
    'Bearer driver1': { userId: 'u_driver_1', role: 'operator', tenantId: TENANT },
    'Bearer driver2': { userId: 'u_driver_2', role: 'operator', tenantId: TENANT },
    'Bearer other_admin': { userId: 'u_other_admin', role: 'admin', tenantId: OTHER_TENANT },
  };

  let seq = 0;
  const server = createKinetikServer({
    storage: options.wrapStorage ? options.wrapStorage(storage) : storage,
    payments,
    eventBus,
    sseKeepAliveMs: 0,
    now: () => new Date(nowMs).toISOString(),
    generateId: (prefix) => `${prefix}_${++seq}`,
    auth: {
      verifyRequest: (req) => tokens[req.headers.get('Authorization') ?? ''] ?? null,
    },
    ...overrides,
  });

  function advanceSeconds(seconds: number): void {
    nowMs += seconds * 1000;
  }

  return { server, storage, payments, eventBus, advanceSeconds };
}

describe('Telemetry snapshots & quote retrieval', () => {
  it('persists latestTelemetry on session and delivers it in GET session and SSE session.snapshot', async () => {
    const { server, storage, advanceSeconds } = await createFixture();

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    expect(qRes.status).toBe(201);
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    expect(sRes.status).toBe(201);
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    // First telemetry ping at T+30s
    advanceSeconds(30);
    const tel1Res = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.776, lng: -122.418 },
        heading: 45,
        speedKmh: 32,
        etaSeconds: 240,
      }),
    });
    expect(tel1Res.status).toBe(202);

    // Second telemetry ping at T+60s overwrites latestTelemetry
    advanceSeconds(30);
    const latestCoords = { lat: 37.781, lng: -122.412 };
    const tel2Res = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: latestCoords,
        heading: 60,
        speedKmh: 40,
        etaSeconds: 120,
      }),
    });
    expect(tel2Res.status).toBe(202);

    const expectedLatest = {
      timestamp: '2026-12-24T15:01:00.000Z',
      data: {
        coordinates: latestCoords,
        actorId: 'u_driver_1',
        actorRole: 'operator',
        heading: 60,
        speedKmh: 40,
        etaSeconds: 120,
      },
    };

    // Stored session validates against CheckoutSessionSchema and contains latestTelemetry
    const stored = await storage.getSessionById(TENANT, sessionId);
    expect(stored).not.toBeNull();
    const schemaCheck = CheckoutSessionSchema.safeParse(stored);
    expect(schemaCheck.success).toBe(true);
    expect(stored?.latestTelemetry).toEqual(expectedLatest);

    // GET /v1/checkout/sessions/:sessionId delivers latestTelemetry
    const getRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      data: { session: { latestTelemetry?: unknown } };
    };
    expect(getBody.data.session.latestTelemetry).toEqual(expectedLatest);

    // SSE session.snapshot delivers latestTelemetry immediately on connect/reconnect
    const streamRes = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider1' },
      }),
    );
    expect(streamRes.status).toBe(200);
    const snapshotFrame = await readSnapshotFrame(streamRes);
    expect(snapshotFrame.event).toBe('session.snapshot');
    expect(
      (snapshotFrame.data.data.session as { latestTelemetry?: unknown }).latestTelemetry,
    ).toEqual(expectedLatest);

    // Subsequent transition preserves latestTelemetry across commit
    advanceSeconds(60);
    const completeRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'COMPLETE_RIDE', payload: {} }),
    });
    expect(completeRes.status).toBe(200);
    const completedGet = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    const completedBody = (await completedGet.json()) as {
      data: { session: { currentState: string; latestTelemetry?: unknown } };
    };
    expect(completedBody.data.session.currentState).toBe('Completed');
    expect(completedBody.data.session.latestTelemetry).toEqual(expectedLatest);
  });

  it('persists telemetry in isolated storage during an active transition lease without touching revision and isolates write failures', async () => {
    let releaseCheckpoint!: () => void;
    let markEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const blockPromise = new Promise<void>((resolve) => {
      releaseCheckpoint = resolve;
    });

    const { server, storage, eventBus, advanceSeconds } = await createFixture({
      customEffectHandlers: {
        slowCheckpoint: async () => {
          markEntered();
          await blockPromise;
          return { checkpoint: 'ok' };
        },
      },
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    const liveTelemetryEvents: KinetikStreamEvent[] = [];
    const unsub = eventBus.subscribe(TENANT, sessionId, (evt) => {
      if (evt.type === 'session.telemetry') {
        liveTelemetryEvents.push(evt);
      }
    });

    // Start a transition that holds an active pendingTransition lease
    const transitionPromise = server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'SLOW_CHECKPOINT', payload: {} }),
    });

    await enteredPromise;

    const leasedBeforeTelemetry = await storage.getSessionById(TENANT, sessionId);
    expect(leasedBeforeTelemetry?.pendingTransition).toBeDefined();
    const leasedRevision = leasedBeforeTelemetry?.revision;

    // Publish telemetry while transition lease is active
    advanceSeconds(15);
    const telRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.779, lng: -122.415 },
        speedKmh: 28,
      }),
    });
    expect(telRes.status).toBe(202);
    expect(liveTelemetryEvents).toHaveLength(1);
    expect(liveTelemetryEvents[0]?.data.coordinates).toEqual({ lat: 37.779, lng: -122.415 });

    // Telemetry persists in isolated storage without touching revision or pendingTransition
    const leasedAfterTelemetry = await storage.getSessionById(TENANT, sessionId);
    expect(leasedAfterTelemetry?.revision).toBe(leasedRevision);
    expect(leasedAfterTelemetry?.pendingTransition).toBeDefined();
    expect(leasedAfterTelemetry?.latestTelemetry).toEqual({
      timestamp: '2026-12-24T15:00:15.000Z',
      data: {
        coordinates: { lat: 37.779, lng: -122.415 },
        actorId: 'u_driver_1',
        actorRole: 'operator',
        speedKmh: 28,
      },
    });

    releaseCheckpoint();
    const transitionRes = await transitionPromise;
    expect(transitionRes.status).toBe(200);

    // Telemetry recorded during the lease survives the transition commit
    const afterTransition = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    const afterBody = (await afterTransition.json()) as {
      data: {
        session: { currentState: string; latestTelemetry?: { data: { speedKmh?: number } } };
      };
    };
    expect(afterBody.data.session.currentState).toBe('EnRoute');
    expect(afterBody.data.session.latestTelemetry?.data.speedKmh).toBe(28);

    // Best-effort failure isolation when saveSessionTelemetry throws
    let forcedThrow = false;
    storage.saveSessionTelemetry = async () => {
      forcedThrow = true;
      throw new Error('telemetry store unavailable');
    };

    const throwingTelRes = await server.app.request(
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coordinates: { lat: 37.782, lng: -122.411 },
          etaSeconds: 60,
        }),
      },
    );
    expect(throwingTelRes.status).toBe(202);
    expect(forcedThrow).toBe(true);
    expect(liveTelemetryEvents).toHaveLength(2);

    unsub();
  });

  it('falls back to compareAndSaveSession when storage adapter omits saveSessionTelemetry', async () => {
    let releaseCheckpoint!: () => void;
    let markEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const blockPromise = new Promise<void>((resolve) => {
      releaseCheckpoint = resolve;
    });

    const {
      server,
      storage: backingStorage,
      eventBus,
      advanceSeconds,
    } = await createFixture(
      {
        customEffectHandlers: {
          slowCheckpoint: async () => {
            markEntered();
            await blockPromise;
            return { checkpoint: 'ok' };
          },
        },
      },
      {
        wrapStorage: (inner) =>
          new Proxy(inner, {
            has(target, prop) {
              if (prop === 'saveSessionTelemetry') {
                return false;
              }
              return Reflect.has(target, prop);
            },
            get(target, prop, receiver) {
              if (prop === 'saveSessionTelemetry') {
                return undefined;
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
      },
    );

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    const liveTelemetryEvents: KinetikStreamEvent[] = [];
    const unsub = eventBus.subscribe(TENANT, sessionId, (evt) => {
      if (evt.type === 'session.telemetry') {
        liveTelemetryEvents.push(evt);
      }
    });

    // Without active lease, fallback CAS persists telemetry and bumps revision
    const beforeNormal = await backingStorage.getSessionById(TENANT, sessionId);
    advanceSeconds(10);
    const normalRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 37.777, lng: -122.417 }, speedKmh: 20 }),
    });
    expect(normalRes.status).toBe(202);
    const afterNormal = await backingStorage.getSessionById(TENANT, sessionId);
    expect(afterNormal?.revision).toBe((beforeNormal?.revision ?? 0) + 1);
    expect(afterNormal?.latestTelemetry?.data.speedKmh).toBe(20);

    // During active lease, fallback path skips persistence without touching revision or pendingTransition
    const transitionPromise = server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'SLOW_CHECKPOINT', payload: {} }),
    });
    await enteredPromise;

    const leasedBefore = await backingStorage.getSessionById(TENANT, sessionId);
    advanceSeconds(10);
    const leasedTelRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 37.779, lng: -122.415 }, speedKmh: 99 }),
    });
    expect(leasedTelRes.status).toBe(202);
    const leasedAfter = await backingStorage.getSessionById(TENANT, sessionId);
    expect(leasedAfter?.revision).toBe(leasedBefore?.revision);
    expect(leasedAfter?.pendingTransition).toBeDefined();
    expect(leasedAfter?.latestTelemetry?.data.speedKmh).toBe(20);

    releaseCheckpoint();
    expect((await transitionPromise).status).toBe(200);

    // Best-effort CAS false return still publishes live event and returns 202
    const origCompareAndSave = backingStorage.compareAndSaveSession.bind(backingStorage);
    let forcedConflict = false;
    backingStorage.compareAndSaveSession = async (tid, sess, expectedRev, opts) => {
      if (!forcedConflict) {
        forcedConflict = true;
        return false;
      }
      return origCompareAndSave(tid, sess, expectedRev, opts);
    };

    const conflictRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 37.782, lng: -122.411 }, etaSeconds: 60 }),
    });
    expect(conflictRes.status).toBe(202);
    expect(forcedConflict).toBe(true);
    expect(liveTelemetryEvents).toHaveLength(3);

    unsub();
  });

  it('handles concurrent telemetry pings and state transitions with zero SESSION_CONFLICT errors on MemoryStorageAdapter', async () => {
    const { server, storage, advanceSeconds } = await createFixture({
      customEffectHandlers: {
        slowCheckpoint: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { checkpoint: 'ok' };
        },
      },
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    const baselineRevision = (await storage.getSessionById(TENANT, sessionId))?.revision ?? 0;

    const telemetryTasks = Array.from({ length: 20 }, (_, idx) => {
      advanceSeconds(1);
      return server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coordinates: { lat: 37.775 + idx * 0.001, lng: -122.415 },
          speedKmh: idx + 1,
        }),
      });
    });

    const transitions = (async () => {
      const first = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'SLOW_CHECKPOINT', payload: {} }),
      });
      const second = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'COMPLETE_RIDE', payload: {} }),
      });
      return [first, second];
    })();

    const [telResponses, transResponses] = await Promise.all([
      Promise.all(telemetryTasks),
      transitions,
    ]);

    for (const res of telResponses) {
      expect(res.status).toBe(202);
    }
    for (const res of transResponses) {
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; error?: { code: string } };
      expect(body.ok).toBe(true);
      expect(body.error?.code).not.toBe('SESSION_CONFLICT');
    }

    const finalSession = await storage.getSessionById(TENANT, sessionId);
    expect(finalSession?.currentState).toBe('Completed');
    // SLOW_CHECKPOINT (lease + commit = +2) + COMPLETE_RIDE (lease + payment customer + commit = +3) = +5; 0 bumps from telemetry
    expect(finalSession?.revision).toBe(baselineRevision + 5);
    expect(finalSession?.latestTelemetry?.data.speedKmh).toBe(20);
  });

  it('returns quote inputs on GET /v1/quotes/:quoteId and session quoteSummary for authorized customer and assigned operator', async () => {
    const { server } = await createFixture();

    const quoteInputs = {
      origin: ORIGIN,
      destination: DESTINATION,
      vehicleTier: 'xl',
    };

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: quoteInputs,
      }),
    });
    expect(qRes.status).toBe(201);
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    // Owning customer, admin, and system can fetch GET /v1/quotes/:quoteId immediately
    for (const token of ['Bearer rider1', 'Bearer admin', 'Bearer system']) {
      const res = await server.app.request(`/v1/quotes/${quoteId}`, {
        headers: { Authorization: token },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { quote: { id: string; cartContext: { inputs: Record<string, unknown> } } };
      };
      expect(body.data.quote.id).toBe(quoteId);
      expect(body.data.quote.cartContext.inputs).toEqual(quoteInputs);
    }

    // Unrelated customer, unassigned operator (no session yet), cross-tenant admin, and missing quote all get 404 QUOTE_NOT_FOUND
    for (const [token, id] of [
      ['Bearer rider2', quoteId],
      ['Bearer driver1', quoteId],
      ['Bearer other_admin', quoteId],
      ['Bearer admin', 'qt_nonexistent'],
    ] as const) {
      const res = await server.app.request(`/v1/quotes/${id}`, {
        headers: { Authorization: token },
      });
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('QUOTE_NOT_FOUND');
    }

    // Create checkout session -> CreateSessionResponse includes quoteSummary
    const createRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    expect(createRes.status).toBe(201);
    const expectedSummary = {
      id: quoteId,
      productSlug: 'ride',
      inputs: quoteInputs,
      subtotalMinor: 1800,
      totalMinor: 1800,
      currency: 'USD',
    };
    const createBody = (await createRes.json()) as {
      data: { session: { id: string }; quoteSummary: unknown };
    };
    expect(createBody.data.quoteSummary).toEqual(expectedSummary);
    const sessionId = createBody.data.session.id;

    // Session is in Quote state (not claimable by operator yet) -> driver1 still receives 404 QUOTE_NOT_FOUND
    const driverBeforeSearch = await server.app.request(`/v1/quotes/${quoteId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(driverBeforeSearch.status).toBe(404);
    expect(((await driverBeforeSearch.json()) as { error: { code: string } }).error.code).toBe(
      'QUOTE_NOT_FOUND',
    );

    // Rider requests ride -> Searching state exposes operator self-claim (ASSIGN_OPERATOR), so operators in pool can view quote & session
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });

    const driverDuringSearch = await server.app.request(`/v1/quotes/${quoteId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(driverDuringSearch.status).toBe(200);

    // Driver 1 accepts ride -> Driver 1 is assigned; Driver 2 is excluded
    const acceptRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });
    expect(acceptRes.status).toBe(200);

    const assignedQuoteRes = await server.app.request(`/v1/quotes/${quoteId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(assignedQuoteRes.status).toBe(200);
    expect(
      (
        (await assignedQuoteRes.json()) as {
          data: { quote: { cartContext: { inputs: Record<string, unknown> } } };
        }
      ).data.quote.cartContext.inputs,
    ).toEqual(quoteInputs);

    const assignedSessionRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(assignedSessionRes.status).toBe(200);
    expect(
      ((await assignedSessionRes.json()) as { data: { quoteSummary: unknown } }).data.quoteSummary,
    ).toEqual(expectedSummary);

    const riderSessionRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(riderSessionRes.status).toBe(200);
    expect(
      ((await riderSessionRes.json()) as { data: { quoteSummary: unknown } }).data.quoteSummary,
    ).toEqual(expectedSummary);

    // Unassigned operator driver2 and unrelated customer rider2 receive 404 QUOTE_NOT_FOUND
    for (const token of ['Bearer driver2', 'Bearer rider2']) {
      const deniedRes = await server.app.request(`/v1/quotes/${quoteId}`, {
        headers: { Authorization: token },
      });
      expect(deniedRes.status).toBe(404);
      expect(((await deniedRes.json()) as { error: { code: string } }).error.code).toBe(
        'QUOTE_NOT_FOUND',
      );
    }

    // Session created without quoteId returns quoteSummary: null
    const noQuoteSessionRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'prod_ride', customerId: 'u_rider_1' }),
    });
    expect(noQuoteSessionRes.status).toBe(201);
    const noQuoteBody = (await noQuoteSessionRes.json()) as {
      data: { session: { id: string }; quoteSummary: unknown };
    };
    expect(noQuoteBody.data.quoteSummary).toBeNull();

    // Custom authorizeSession denying operator read also blocks GET /v1/quotes/:quoteId with 404
    const restricted = await createFixture({
      operatorSessionAccess: 'tenant_wide',
      authorizeSession: ({ auth: caller, action }) =>
        !(caller.role === 'operator' && action === 'read'),
    });
    const rqRes = await restricted.server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productSlug: 'ride', inputs: quoteInputs }),
    });
    const rQuoteId = ((await rqRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    await restricted.server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId: rQuoteId }),
    });
    const deniedByHook = await restricted.server.app.request(`/v1/quotes/${rQuoteId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(deniedByHook.status).toBe(404);
    expect(((await deniedByHook.json()) as { error: { code: string } }).error.code).toBe(
      'QUOTE_NOT_FOUND',
    );
  });

  it('preserves valid clientTimestamp on events and telemetry while keeping server receipt time authoritative, and rejects malformed clientTimestamp with 400 VALIDATION_ERROR', async () => {
    const { server, advanceSeconds } = await createFixture();

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    // Malformed clientTimestamp on /events returns 400 VALIDATION_ERROR
    for (const invalidTs of ['not-a-date', '2026-12-24', '2026-12-24T10:00:00', '', 123, null]) {
      const badEventRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'COMPLETE_RIDE',
          payload: {},
          clientTimestamp: invalidTs,
        }),
      });
      expect(badEventRes.status).toBe(400);
      const badBody = (await badEventRes.json()) as { error: { code: string } };
      expect(badBody.error.code).toBe('VALIDATION_ERROR');
    }

    // Malformed clientTimestamp on /telemetry returns 400 VALIDATION_ERROR
    for (const invalidTs of ['bad', '2026-02-30T10:00:00Z', '2026-12-24T10:00:00', null]) {
      const badTelRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coordinates: { lat: 37.78, lng: -122.41 },
          clientTimestamp: invalidTs,
        }),
      });
      expect(badTelRes.status).toBe(400);
      const badBody = (await badTelRes.json()) as { error: { code: string } };
      expect(badBody.error.code).toBe('VALIDATION_ERROR');
    }

    // Valid clientTimestamp on telemetry & event is stored alongside server receipt timestamp
    advanceSeconds(120);
    const telRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.781, lng: -122.412 },
        speedKmh: 35,
        clientTimestamp: '2026-12-24T15:00:45+00:00',
      }),
    });
    expect(telRes.status).toBe(202);

    const completeRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE_RIDE',
        payload: {},
        clientTimestamp: '2026-12-24T15:01:10.000Z',
      }),
    });
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      data: {
        session: {
          updatedAt: string;
          stateEnteredAt?: string;
          latestTelemetry?: { timestamp: string; clientTimestamp?: string };
          history: Array<{ event: string; timestamp: string; clientTimestamp?: string }>;
        };
      };
    };

    const serverReceiptTime = '2026-12-24T15:02:00.000Z';
    expect(completeBody.data.session.updatedAt).toBe(serverReceiptTime);
    expect(completeBody.data.session.stateEnteredAt).toBe(serverReceiptTime);
    expect(completeBody.data.session.latestTelemetry?.timestamp).toBe(serverReceiptTime);
    expect(completeBody.data.session.latestTelemetry?.clientTimestamp).toBe(
      '2026-12-24T15:00:45+00:00',
    );
    const lastHistory =
      completeBody.data.session.history[completeBody.data.session.history.length - 1];
    expect(lastHistory?.event).toBe('COMPLETE_RIDE');
    expect(lastHistory?.timestamp).toBe(serverReceiptTime);
    expect(lastHistory?.clientTimestamp).toBe('2026-12-24T15:01:10.000Z');
    expect(lastHistory).not.toHaveProperty('clientTimestampSkewed');
    expect(completeBody.data.session.latestTelemetry).not.toHaveProperty('clientTimestampSkewed');
  });

  it('flags future-skewed clientTimestamp by default (300s) without rejecting offline steps, and omits flag within tolerance', async () => {
    const { server, advanceSeconds } = await createFixture();

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    // Past timestamp -> not skewed
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'REQUEST_RIDE',
        payload: { paymentMethodId: 'pm_card' },
        clientTimestamp: '2026-12-24T14:59:00.000Z',
      }),
    });

    // Exactly +300s (boundary) -> within tolerance, not skewed
    const acceptRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'ACCEPT_RIDE',
        payload: {},
        clientTimestamp: '2026-12-24T15:05:00.000Z',
      }),
    });
    expect(acceptRes.status).toBe(200);
    const acceptBody = (await acceptRes.json()) as {
      data: {
        session: {
          history: Array<{
            event: string;
            clientTimestamp?: string;
            clientTimestampSkewed?: boolean;
          }>;
        };
      };
    };
    expect(acceptBody.data.session.history[0]?.clientTimestampSkewed).toBeUndefined();
    expect(acceptBody.data.session.history[1]?.clientTimestamp).toBe('2026-12-24T15:05:00.000Z');
    expect(acceptBody.data.session.history[1]?.clientTimestampSkewed).toBeUndefined();

    // Telemetry with 2099-01-01T00:00:00Z -> accepted (202) and flagged
    advanceSeconds(10);
    const skewedTelRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.781, lng: -122.412 },
        clientTimestamp: '2099-01-01T00:00:00Z',
      }),
    });
    expect(skewedTelRes.status).toBe(202);

    // Event with 2099-01-01T00:00:00Z -> accepted (200) and flagged
    const skewedEventRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'COMPLETE_RIDE',
        payload: {},
        clientTimestamp: '2099-01-01T00:00:00Z',
      }),
    });
    expect(skewedEventRes.status).toBe(200);

    const getRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      data: {
        session: {
          latestTelemetry?: {
            timestamp: string;
            clientTimestamp?: string;
            clientTimestampSkewed?: boolean;
          };
          history: Array<{
            event: string;
            timestamp: string;
            clientTimestamp?: string;
            clientTimestampSkewed?: boolean;
          }>;
        };
      };
    };
    expect(getBody.data.session.latestTelemetry?.timestamp).toBe('2026-12-24T15:00:10.000Z');
    expect(getBody.data.session.latestTelemetry?.clientTimestamp).toBe('2099-01-01T00:00:00Z');
    expect(getBody.data.session.latestTelemetry?.clientTimestampSkewed).toBe(true);

    const lastEntry = getBody.data.session.history[getBody.data.session.history.length - 1];
    expect(lastEntry?.event).toBe('COMPLETE_RIDE');
    expect(lastEntry?.timestamp).toBe('2026-12-24T15:00:10.000Z');
    expect(lastEntry?.clientTimestamp).toBe('2099-01-01T00:00:00Z');
    expect(lastEntry?.clientTimestampSkewed).toBe(true);
  });

  it('flags clientTimestampSkewed on telemetry fallback compareAndSaveSession when saveSessionTelemetry is absent', async () => {
    const { server } = await createFixture(
      {},
      {
        wrapStorage: (inner) =>
          new Proxy(inner, {
            get(target, prop, receiver) {
              if (prop === 'saveSessionTelemetry') {
                return undefined;
              }
              return Reflect.get(target, prop, receiver);
            },
          }),
      },
    );

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    const telRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.781, lng: -122.412 },
        clientTimestamp: '2099-01-01T00:00:00Z',
      }),
    });
    expect(telRes.status).toBe(202);

    const getRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer driver1' },
    });
    const getBody = (await getRes.json()) as {
      data: {
        session: {
          latestTelemetry?: { clientTimestamp?: string; clientTimestampSkewed?: boolean };
        };
      };
    };
    expect(getBody.data.session.latestTelemetry?.clientTimestamp).toBe('2099-01-01T00:00:00Z');
    expect(getBody.data.session.latestTelemetry?.clientTimestampSkewed).toBe(true);
  });

  it('rejects future-skewed clientTimestamp with 400 VALIDATION_ERROR under reject policy while accepting within skew and keeping createdBefore=2099 working', async () => {
    const { server } = await createFixture({
      maxClientTimestampFutureSkewSeconds: 60,
      clientTimestampFuturePolicy: 'reject',
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    // 2099-01-01T00:00:00Z on /events -> 400 VALIDATION_ERROR
    const rejectedFarFutureEvent = await server.app.request(
      `/v1/checkout/sessions/${sessionId}/events`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'REQUEST_RIDE',
          payload: { paymentMethodId: 'pm_card' },
          clientTimestamp: '2099-01-01T00:00:00Z',
        }),
      },
    );
    expect(rejectedFarFutureEvent.status).toBe(400);
    expect(((await rejectedFarFutureEvent.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // +61s exceeds 60s skew -> 400 VALIDATION_ERROR
    const rejectedSlightlyOverEvent = await server.app.request(
      `/v1/checkout/sessions/${sessionId}/events`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'REQUEST_RIDE',
          payload: { paymentMethodId: 'pm_card' },
          clientTimestamp: '2026-12-24T15:01:01.000Z',
        }),
      },
    );
    expect(rejectedSlightlyOverEvent.status).toBe(400);
    expect(
      ((await rejectedSlightlyOverEvent.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    // Exactly +60s is within tolerance -> accepted
    const acceptedWithinSkew = await server.app.request(
      `/v1/checkout/sessions/${sessionId}/events`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'REQUEST_RIDE',
          payload: { paymentMethodId: 'pm_card' },
          clientTimestamp: '2026-12-24T15:01:00.000Z',
        }),
      },
    );
    expect(acceptedWithinSkew.status).toBe(200);
    const acceptedBody = (await acceptedWithinSkew.json()) as {
      data: {
        session: {
          history: Array<{ clientTimestamp?: string; clientTimestampSkewed?: boolean }>;
        };
      };
    };
    expect(acceptedBody.data.session.history[0]?.clientTimestamp).toBe('2026-12-24T15:01:00.000Z');
    expect(acceptedBody.data.session.history[0]?.clientTimestampSkewed).toBeUndefined();

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    // 2099-01-01T00:00:00Z on /telemetry -> 400 VALIDATION_ERROR
    const rejectedTel = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.781, lng: -122.412 },
        clientTimestamp: '2099-01-01T00:00:00Z',
      }),
    });
    expect(rejectedTel.status).toBe(400);
    expect(((await rejectedTel.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Within skew on /telemetry -> 202
    const acceptedTel = await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.781, lng: -122.412 },
        clientTimestamp: '2026-12-24T15:01:00.000Z',
      }),
    });
    expect(acceptedTel.status).toBe(202);

    // createdBefore=2099-01-01T00:00:00Z query still succeeds even under 'reject' policy
    const listRes = await server.app.request(
      '/v1/checkout/sessions?createdBefore=2099-01-01T00:00:00Z',
      {
        headers: { Authorization: 'Bearer admin' },
      },
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: { sessions: Array<{ id: string }> } };
    expect(listBody.data.sessions.some((s) => s.id === sessionId)).toBe(true);
  });

  it('supports Infinity skew allowance and validates clientTimestamp skew config at startup', async () => {
    const { server } = await createFixture({
      maxClientTimestampFutureSkewSeconds: Number.POSITIVE_INFINITY,
      clientTimestampFuturePolicy: 'reject',
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    const farFutureRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'REQUEST_RIDE',
        payload: { paymentMethodId: 'pm_card' },
        clientTimestamp: '2099-01-01T00:00:00Z',
      }),
    });
    expect(farFutureRes.status).toBe(200);
    const farFutureBody = (await farFutureRes.json()) as {
      data: {
        session: {
          history: Array<{ clientTimestamp?: string; clientTimestampSkewed?: boolean }>;
        };
      };
    };
    expect(farFutureBody.data.session.history[0]?.clientTimestamp).toBe('2099-01-01T00:00:00Z');
    expect(farFutureBody.data.session.history[0]?.clientTimestampSkewed).toBeUndefined();

    // Invalid config throws INVALID_CONFIG at startup
    for (const invalidOverrides of [
      { maxClientTimestampFutureSkewSeconds: -1 },
      { maxClientTimestampFutureSkewSeconds: Number.NaN },
      { maxClientTimestampFutureSkewSeconds: Number.NEGATIVE_INFINITY },
      {
        clientTimestampFuturePolicy:
          'drop' as unknown as KinetikServerConfig['clientTimestampFuturePolicy'],
      },
    ]) {
      await expect(createFixture(invalidOverrides)).rejects.toMatchObject({
        code: 'INVALID_CONFIG',
      });
    }
  });

  it('clears operator telemetry on UNASSIGN_OPERATOR and blocks former-driver telemetry leaks', async () => {
    const { server, storage, advanceSeconds } = await createFixture();

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    advanceSeconds(15);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            coordinates: { lat: 37.777, lng: -122.417 },
            speedKmh: 42,
          }),
        })
      ).status,
    ).toBe(202);
    expect((await storage.getSessionById(TENANT, sessionId))?.latestTelemetry).toBeDefined();

    // Driver 1 gives up the ride (UNASSIGN_OPERATOR)
    advanceSeconds(15);
    const releaseRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'RELEASE_RIDE', payload: {} }),
    });
    expect(releaseRes.status).toBe(200);
    const releaseBody = (await releaseRes.json()) as {
      data: { session: { latestTelemetry?: unknown; operatorId?: string } };
    };
    expect(releaseBody.data.session.operatorId).toBeUndefined();
    expect(releaseBody.data.session.latestTelemetry).toBeUndefined();

    // Raw storage also has no isolated telemetry left
    expect((await storage.getSessionById(TENANT, sessionId))?.latestTelemetry).toBeUndefined();

    // Driver 2 listing open rides, Driver 2 opening ride, Rider opening ride, and SSE snapshots see no telemetry
    const listRes = await server.app.request('/v1/checkout/sessions?state=Searching', {
      headers: { Authorization: 'Bearer driver2' },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: { sessions: Array<{ id: string; latestTelemetry?: unknown }> };
    };
    const listedSession = listBody.data.sessions.find((s) => s.id === sessionId);
    expect(listedSession).toBeDefined();
    expect(listedSession?.latestTelemetry).toBeUndefined();
    expect(JSON.stringify(listedSession)).not.toContain('latestTelemetry');
    expect(JSON.stringify(listedSession)).not.toContain('37.777');
    expect(JSON.stringify(listedSession)).not.toContain('-122.417');

    for (const token of ['Bearer driver2', 'Bearer rider1']) {
      const getRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
        headers: { Authorization: token },
      });
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        data: { session: { latestTelemetry?: unknown } };
      };
      expect(getBody.data.session.latestTelemetry).toBeUndefined();
    }

    const sessionStreamRes = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider1' },
      }),
    );
    const sessionSnap = await readSnapshotFrame(sessionStreamRes);
    expect(
      (sessionSnap.data.data.session as { latestTelemetry?: unknown }).latestTelemetry,
    ).toBeUndefined();

    const tenantStreamRes = await server.fetch(
      new Request('http://localhost/v1/operator/events/stream', {
        headers: { Authorization: 'Bearer driver2' },
      }),
    );
    const tenantSnap = await readSnapshotFrame(tenantStreamRes);
    const compactList = tenantSnap.data.data.sessions as Array<{
      id: string;
      latestTelemetry?: unknown;
    }>;
    const compactMatch = compactList.find((s) => s.id === sessionId);
    expect(compactMatch).toBeDefined();
    expect(compactMatch?.latestTelemetry).toBeUndefined();
    expect(JSON.stringify(compactMatch)).not.toContain('u_driver_1');
  });

  it('clears operator telemetry on reassign (ASSIGN_OPERATOR to new driver) and preserves on same-driver self-assign', async () => {
    const { server, storage, advanceSeconds } = await createFixture();

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    advanceSeconds(10);
    await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 37.771, lng: -122.411 }, speedKmh: 25 }),
    });

    // Self-reassign to driver1 preserves driver1's telemetry
    advanceSeconds(10);
    const sameRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REASSIGN_RIDE', payload: { operatorId: 'u_driver_1' } }),
    });
    expect(sameRes.status).toBe(200);
    const sameBody = (await sameRes.json()) as {
      data: { session: { latestTelemetry?: { data: { actorId?: string } } } };
    };
    expect(sameBody.data.session.latestTelemetry?.data.actorId).toBe('u_driver_1');

    // Reassign to driver2 clears driver1's telemetry everywhere
    advanceSeconds(10);
    const reassignRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REASSIGN_RIDE', payload: { operatorId: 'u_driver_2' } }),
    });
    expect(reassignRes.status).toBe(200);
    const reassignBody = (await reassignRes.json()) as {
      data: { session: { operatorId?: string; latestTelemetry?: unknown } };
    };
    expect(reassignBody.data.session.operatorId).toBe('u_driver_2');
    expect(reassignBody.data.session.latestTelemetry).toBeUndefined();

    // Late in-flight write from former driver1 is ignored by saveSessionTelemetry guard
    advanceSeconds(5);
    await storage.saveSessionTelemetry?.(TENANT, sessionId, {
      timestamp: '2026-12-24T15:00:35.000Z',
      data: {
        coordinates: { lat: 37.999, lng: -122.999 },
        actorId: 'u_driver_1',
        actorRole: 'operator',
      },
    });

    for (const token of ['Bearer rider1', 'Bearer driver2']) {
      const getRes = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
        headers: { Authorization: token },
      });
      const getBody = (await getRes.json()) as {
        data: { session: { latestTelemetry?: unknown } };
      };
      expect(getBody.data.session.latestTelemetry).toBeUndefined();
    }

    // Driver 2's own telemetry ping appears cleanly
    advanceSeconds(5);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver2', 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: { lat: 37.785, lng: -122.405 }, speedKmh: 38 }),
        })
      ).status,
    ).toBe(202);
    const afterDriver2Get = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    const afterDriver2Body = (await afterDriver2Get.json()) as {
      data: {
        session: {
          latestTelemetry?: { data: { actorId?: string; coordinates?: GeoPoint } };
        };
      };
    };
    expect(afterDriver2Body.data.session.latestTelemetry?.data.actorId).toBe('u_driver_2');
    expect(afterDriver2Body.data.session.latestTelemetry?.data.coordinates).toEqual({
      lat: 37.785,
      lng: -122.405,
    });
  });

  it('strips legacy mismatched operator telemetry on read/list/snapshot while preserving admin/system telemetry', async () => {
    const { server, storage } = await createFixture();

    const makeActiveSession = async (driverBearer: 'Bearer driver1' | 'Bearer driver2') => {
      const qRes = await server.app.request('/v1/quotes', {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productSlug: 'ride',
          inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
        }),
      });
      const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
      const sRes = await server.app.request('/v1/checkout/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ quoteId }),
      });
      const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
        .id;
      await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
      });
      await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: driverBearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
      });
      return sessionId;
    };

    const legacyAssignedId = await makeActiveSession('Bearer driver2');
    const storedAssigned = await storage.getSessionById(TENANT, legacyAssignedId);
    if (!storedAssigned) {
      throw new Error('Expected session');
    }
    await storage.saveSession(TENANT, {
      ...storedAssigned,
      latestTelemetry: {
        timestamp: '2026-12-24T15:00:05.000Z',
        data: {
          coordinates: { lat: 37.75, lng: -122.45 },
          actorId: 'u_driver_1',
          actorRole: 'operator',
        },
      },
    });

    // Legacy mismatched operator telemetry is stripped on GET, list, session.snapshot, and tenant.snapshot
    const getLegacy = await server.app.request(`/v1/checkout/sessions/${legacyAssignedId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(
      ((await getLegacy.json()) as { data: { session: { latestTelemetry?: unknown } } }).data
        .session.latestTelemetry,
    ).toBeUndefined();

    const listLegacy = await server.app.request('/v1/checkout/sessions', {
      headers: { Authorization: 'Bearer admin' },
    });
    const listLegacyItems = (
      (await listLegacy.json()) as {
        data: { sessions: Array<{ id: string; latestTelemetry?: unknown }> };
      }
    ).data.sessions;
    expect(listLegacyItems.find((s) => s.id === legacyAssignedId)?.latestTelemetry).toBeUndefined();

    const sessStream = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${legacyAssignedId}/stream`, {
        headers: { Authorization: 'Bearer driver2' },
      }),
    );
    expect(
      (
        (await readSnapshotFrame(sessStream)).data.data.session as {
          latestTelemetry?: unknown;
        }
      ).latestTelemetry,
    ).toBeUndefined();

    const adminStream = await server.fetch(
      new Request('http://localhost/v1/admin/events/stream', {
        headers: { Authorization: 'Bearer admin' },
      }),
    );
    const adminSnapSessions = (await readSnapshotFrame(adminStream)).data.data.sessions as Array<{
      id: string;
      latestTelemetry?: unknown;
    }>;
    expect(
      adminSnapSessions.find((s) => s.id === legacyAssignedId)?.latestTelemetry,
    ).toBeUndefined();

    // Admin telemetry is preserved even on an unassigned session
    const adminTelSessionId = await makeActiveSession('Bearer driver1');
    const storedAdminTel = await storage.getSessionById(TENANT, adminTelSessionId);
    if (!storedAdminTel) {
      throw new Error('Expected session');
    }
    const adminSnapshot = {
      timestamp: '2026-12-24T15:00:08.000Z',
      data: {
        coordinates: { lat: 37.76, lng: -122.42 },
        actorId: 'u_admin',
        actorRole: 'admin',
      },
    };
    const { operatorId: _dropOp, ...withoutOp } = storedAdminTel;
    const { operatorId: _dropCtxOp, ...ctxWithoutOp } = storedAdminTel.context;
    await storage.saveSession(TENANT, {
      ...withoutOp,
      context: ctxWithoutOp,
      latestTelemetry: adminSnapshot,
    });

    const getAdminTel = await server.app.request(`/v1/checkout/sessions/${adminTelSessionId}`, {
      headers: { Authorization: 'Bearer admin' },
    });
    expect(
      ((await getAdminTel.json()) as { data: { session: { latestTelemetry?: unknown } } }).data
        .session.latestTelemetry,
    ).toEqual(adminSnapshot);

    const adminTelStream = await server.fetch(
      new Request('http://localhost/v1/admin/events/stream', {
        headers: { Authorization: 'Bearer admin' },
      }),
    );
    const adminTelSnapSessions = (await readSnapshotFrame(adminTelStream)).data.data
      .sessions as Array<{
      id: string;
      latestTelemetry?: unknown;
    }>;
    expect(adminTelSnapSessions.find((s) => s.id === adminTelSessionId)?.latestTelemetry).toEqual(
      adminSnapshot,
    );
  });

  it('suppresses stale operator session.telemetry events on rider, new-driver session, and operator tenant SSE streams', async () => {
    const { server, eventBus, advanceSeconds } = await createFixture();

    const readFramesUntil = async (
      response: Response,
      count: number,
      controller: AbortController,
    ): Promise<ParsedFrame[]> => {
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      const decoder = new TextDecoder();
      let buffer = '';
      const deadline = Date.now() + 1500;
      while (parseSseFrames(buffer).length < count) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          break;
        }
        const chunk = await Promise.race([
          reader?.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('SSE read timeout')), remaining),
          ),
        ]);
        if (!chunk || chunk.done) {
          break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      await reader?.cancel().catch(() => {});
      return parseSseFrames(buffer);
    };

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
    });

    // Release ride (UNASSIGN_OPERATOR) so session is open/unassigned
    advanceSeconds(10);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'RELEASE_RIDE', payload: {} }),
        })
      ).status,
    ).toBe(200);

    // Open Rider session stream (needsLiveAuthCheck === false) and Driver 2 tenant stream (filterOperatorStreamEvent)
    const riderCtrl1 = new AbortController();
    const driver2TenantCtrl = new AbortController();
    const riderStream1 = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider1' },
        signal: riderCtrl1.signal,
      }),
    );
    const driver2TenantStream = await server.fetch(
      new Request('http://localhost/v1/operator/events/stream', {
        headers: { Authorization: 'Bearer driver2' },
        signal: driver2TenantCtrl.signal,
      }),
    );

    const riderPromise1 = readFramesUntil(riderStream1, 3, riderCtrl1);
    const driver2TenantPromise = readFramesUntil(driver2TenantStream, 3, driver2TenantCtrl);

    // Wait a tick for initial snapshots and live subscriptions to attach
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Stale in-flight telemetry event from former driver1 arrives on eventBus
    await eventBus.publish({
      id: 'evt_stale_unassigned',
      type: 'session.telemetry',
      tenantId: TENANT,
      sessionId,
      timestamp: '2026-12-24T15:00:11.000Z',
      data: {
        coordinates: { lat: 37.991, lng: -122.991 },
        actorId: 'u_driver_1',
        actorRole: 'operator',
      },
    });
    // Admin telemetry on unassigned session is still forwarded to Rider
    await eventBus.publish({
      id: 'evt_admin_unassigned',
      type: 'session.telemetry',
      tenantId: TENANT,
      sessionId,
      timestamp: '2026-12-24T15:00:12.000Z',
      data: {
        coordinates: { lat: 37.76, lng: -122.42 },
        actorId: 'u_admin',
        actorRole: 'admin',
      },
    });
    // Driver 2 accepts ride -> session.transitioned acts as a fence proving stale event was dropped
    advanceSeconds(5);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver2', 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
        })
      ).status,
    ).toBe(200);

    const [riderFrames1, driver2TenantFrames] = await Promise.all([
      riderPromise1,
      driver2TenantPromise,
    ]);
    expect(riderFrames1.map((f) => f.id)).not.toContain('evt_stale_unassigned');
    expect(JSON.stringify(riderFrames1)).not.toContain('37.991');
    expect(riderFrames1.map((f) => f.id)).toContain('evt_admin_unassigned');
    expect(riderFrames1.some((f) => f.event === 'session.transitioned')).toBe(true);

    expect(driver2TenantFrames.map((f) => f.id)).not.toContain('evt_stale_unassigned');
    expect(JSON.stringify(driver2TenantFrames)).not.toContain('37.991');
    expect(driver2TenantFrames.map((f) => f.id)).toContain('evt_admin_unassigned');
    expect(driver2TenantFrames.some((f) => f.event === 'session.transitioned')).toBe(true);

    // Open Rider + Driver 2 session streams (processQueue) while assigned to Driver 2
    const riderCtrl2 = new AbortController();
    const driver2SessCtrl = new AbortController();
    const riderStream2 = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider1' },
        signal: riderCtrl2.signal,
      }),
    );
    const driver2SessStream = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer driver2' },
        signal: driver2SessCtrl.signal,
      }),
    );

    const riderPromise2 = readFramesUntil(riderStream2, 2, riderCtrl2);
    const driver2SessPromise = readFramesUntil(driver2SessStream, 2, driver2SessCtrl);
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Stale former driver1 telemetry must be dropped on BOTH streams
    await eventBus.publish({
      id: 'evt_stale_reassigned',
      type: 'session.telemetry',
      tenantId: TENANT,
      sessionId,
      timestamp: '2026-12-24T15:00:16.000Z',
      data: {
        coordinates: { lat: 37.992, lng: -122.992 },
        actorId: 'u_driver_1',
        actorRole: 'operator',
      },
    });
    // Driver 2's own telemetry passes through cleanly
    advanceSeconds(5);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver2', 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: { lat: 37.786, lng: -122.404 }, speedKmh: 36 }),
        })
      ).status,
    ).toBe(202);

    const [riderFrames2, driver2SessFrames] = await Promise.all([
      riderPromise2,
      driver2SessPromise,
    ]);
    for (const frames of [riderFrames2, driver2SessFrames]) {
      expect(frames.map((f) => f.id)).not.toContain('evt_stale_reassigned');
      expect(JSON.stringify(frames)).not.toContain('37.992');
      const liveTel = frames.filter((f) => f.event === 'session.telemetry');
      expect(liveTel).toHaveLength(1);
      expect(liveTel[0]?.data.data.actorId).toBe('u_driver_2');
      expect(liveTel[0]?.data.data.coordinates).toEqual({ lat: 37.786, lng: -122.404 });
    }
  });

  it('allows unassigned operator telemetry in tenant_wide mode while still blocking rival operators once assigned', async () => {
    const { server, storage, eventBus, advanceSeconds } = await createFixture({
      operatorSessionAccess: 'tenant_wide',
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productSlug: 'ride',
        inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
      }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    const sRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
      .id;
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
    });

    const riderCtrl = new AbortController();
    const riderStream = await server.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider1' },
        signal: riderCtrl.signal,
      }),
    );
    const reader = riderStream.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let buffer = '';
    const readUntil = async (count: number) => {
      const deadline = Date.now() + 1500;
      while (parseSseFrames(buffer).length < count) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          break;
        }
        const chunk = await Promise.race([
          reader?.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('SSE read timeout')), remaining),
          ),
        ]);
        if (!chunk || chunk.done) {
          break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return parseSseFrames(buffer);
    };

    // Wait for initial snapshot
    await readUntil(1);

    // Unassigned operator telemetry succeeds, persists, appears on GET/list/snapshot, and streams live
    advanceSeconds(10);
    const unassignedTelRes = await server.app.request(
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: { lat: 37.775, lng: -122.415 }, speedKmh: 22 }),
      },
    );
    expect(unassignedTelRes.status).toBe(202);
    const framesAfterUnassigned = await readUntil(2);
    expect(
      framesAfterUnassigned.some(
        (f) => f.event === 'session.telemetry' && f.data.data.actorId === 'u_driver_1',
      ),
    ).toBe(true);

    const getUnassigned = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(
      (
        (await getUnassigned.json()) as {
          data: { session: { latestTelemetry?: { data: { actorId?: string } } } };
        }
      ).data.session.latestTelemetry?.data.actorId,
    ).toBe('u_driver_1');

    // Once driver2 accepts the ride, rival driver1 telemetry is cleared, rejected, stripped, and suppressed on SSE
    advanceSeconds(5);
    expect(
      (
        await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
          method: 'POST',
          headers: { Authorization: 'Bearer driver2', 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
        })
      ).status,
    ).toBe(200);

    await storage.saveSessionTelemetry?.(
      TENANT,
      sessionId,
      {
        timestamp: '2026-12-24T15:00:20.000Z',
        data: {
          coordinates: { lat: 37.999, lng: -122.999 },
          actorId: 'u_driver_1',
          actorRole: 'operator',
        },
      },
      { requireAssignedOperator: false },
    );
    const getAfterAssign = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(
      ((await getAfterAssign.json()) as { data: { session: { latestTelemetry?: unknown } } }).data
        .session.latestTelemetry,
    ).toBeUndefined();

    // Legacy rival telemetry directly on session payload is still stripped in tenant_wide mode
    const storedAssigned = await storage.getSessionById(TENANT, sessionId);
    if (!storedAssigned) {
      throw new Error('Expected session');
    }
    await storage.saveSession(TENANT, {
      ...storedAssigned,
      latestTelemetry: {
        timestamp: '2026-12-24T15:00:21.000Z',
        data: {
          coordinates: { lat: 37.998, lng: -122.998 },
          actorId: 'u_driver_1',
          actorRole: 'operator',
        },
      },
    });
    const getLegacyAssigned = await server.app.request(`/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer rider1' },
    });
    expect(
      ((await getLegacyAssigned.json()) as { data: { session: { latestTelemetry?: unknown } } })
        .data.session.latestTelemetry,
    ).toBeUndefined();

    // Stale driver1 SSE event is suppressed while driver2 telemetry passes
    await eventBus.publish({
      id: 'evt_stale_tw',
      type: 'session.telemetry',
      tenantId: TENANT,
      sessionId,
      timestamp: '2026-12-24T15:00:22.000Z',
      data: {
        coordinates: { lat: 37.997, lng: -122.997 },
        actorId: 'u_driver_1',
        actorRole: 'operator',
      },
    });
    advanceSeconds(10);
    await server.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 37.788, lng: -122.402 }, speedKmh: 30 }),
    });
    const finalFrames = await readUntil(4);
    riderCtrl.abort();
    await reader?.cancel().catch(() => {});

    expect(finalFrames.map((f) => f.id)).not.toContain('evt_stale_tw');
    expect(JSON.stringify(finalFrames)).not.toContain('37.997');
    expect(
      finalFrames.some(
        (f) => f.event === 'session.telemetry' && f.data.data.actorId === 'u_driver_2',
      ),
    ).toBe(true);
  });

  it.each([{ mode: 'saveSessionTelemetry' as const }, { mode: 'compareAndSaveSession' as const }])(
    'invokes onError while still returning 202 and publishing event when $mode rejects',
    async ({ mode }) => {
      const persistenceError = new Error('disk full');
      const onError = vi.fn();
      let failNextCompareAndSave = false;
      const { server, eventBus, advanceSeconds } = await createFixture(
        { onError },
        {
          wrapStorage: (inner) =>
            new Proxy(inner, {
              has(target, prop) {
                if (mode === 'compareAndSaveSession' && prop === 'saveSessionTelemetry') {
                  return false;
                }
                return Reflect.has(target, prop);
              },
              get(target, prop, receiver) {
                if (prop === 'saveSessionTelemetry') {
                  if (mode === 'compareAndSaveSession') {
                    return undefined;
                  }
                  return () => Promise.reject(persistenceError);
                }
                if (mode === 'compareAndSaveSession' && prop === 'compareAndSaveSession') {
                  return (...args: Parameters<MemoryStorageAdapter['compareAndSaveSession']>) => {
                    if (failNextCompareAndSave) {
                      return Promise.reject(persistenceError);
                    }
                    return target.compareAndSaveSession(...args);
                  };
                }
                const value = Reflect.get(target, prop, receiver);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            }),
        },
      );

      const qRes = await server.app.request('/v1/quotes', {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productSlug: 'ride',
          inputs: { origin: ORIGIN, destination: DESTINATION, vehicleTier: 'standard' },
        }),
      });
      const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
      const sRes = await server.app.request('/v1/checkout/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ quoteId }),
      });
      const sessionId = ((await sRes.json()) as { data: { session: { id: string } } }).data.session
        .id;
      await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer rider1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'REQUEST_RIDE', payload: { paymentMethodId: 'pm_card' } }),
      });
      await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'ACCEPT_RIDE', payload: {} }),
      });

      const publishedEvents: KinetikStreamEvent[] = [];
      const unsub = eventBus.subscribe(TENANT, sessionId, (evt) => {
        if (evt.type === 'session.telemetry') {
          publishedEvents.push(evt);
        }
      });

      failNextCompareAndSave = true;
      advanceSeconds(10);
      const telPath = `/v1/checkout/sessions/${sessionId}/telemetry`;
      const telRes = await server.app.request(telPath, {
        method: 'POST',
        headers: { Authorization: 'Bearer driver1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: { lat: 37.776, lng: -122.418 }, speedKmh: 30 }),
      });
      unsub();

      expect(telRes.status).toBe(202);
      expect(publishedEvents).toHaveLength(1);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(persistenceError, {
        method: 'POST',
        path: telPath,
        tenantId: TENANT,
      });
    },
  );
});
