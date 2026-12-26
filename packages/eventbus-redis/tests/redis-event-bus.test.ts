import { MemoryPaymentAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import {
  type KinetikStreamEvent,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { createKinetikServer } from '@maetek/kinetik-server';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import {
  type NodeRedisSubscriberLike,
  RedisEventBusAdapter,
  type RedisEventBusErrorContext,
  type RedisMessageListener,
  type RedisPublisherLike,
  type RedisStreamEntry,
  type RedisSubscriberLike,
  createNodeRedisSubscriberAdapter,
  formatRedisEventChannel,
  formatRedisTenantEventChannel,
  formatRedisTenantStreamKey,
} from '../src';

interface MockSubscriberEntry {
  kind: 'ioredis';
  listener: RedisMessageListener;
}

class MockRedisBroker {
  private readonly ioredisChannels = new Map<string, Set<MockSubscriberEntry>>();
  private readonly nodeRedisChannels = new Map<
    string,
    Set<(message: string, channel: string) => void>
  >();

  async publishRaw(channel: string, message: string): Promise<number> {
    let delivered = 0;
    const ioListeners = this.ioredisChannels.get(channel);
    if (ioListeners) {
      for (const entry of Array.from(ioListeners)) {
        entry.listener(channel, message);
        delivered += 1;
      }
    }
    const nrListeners = this.nodeRedisChannels.get(channel);
    if (nrListeners) {
      for (const callback of Array.from(nrListeners)) {
        callback(message, channel);
        delivered += 1;
      }
    }
    return delivered;
  }

  createPublisher() {
    const quit = vi.fn(async () => 'OK');
    const disconnect = vi.fn();
    const publish = vi.fn(async (channel: string, message: string) => {
      return this.publishRaw(channel, message);
    });
    const client: RedisPublisherLike & {
      publish: typeof publish;
      quit: typeof quit;
      disconnect: typeof disconnect;
    } = {
      publish,
      quit,
      disconnect,
    };
    return client;
  }

  createIoRedisSubscriber(options: { delayMs?: number } = {}) {
    const messageListeners = new Set<RedisMessageListener>();
    const activeEntries = new Map<string, MockSubscriberEntry[]>();
    const delay = async () => {
      if (options.delayMs && options.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
    };

    const subscribe = vi.fn(async (channel: string) => {
      await delay();
      let set = this.ioredisChannels.get(channel);
      if (!set) {
        set = new Set();
        this.ioredisChannels.set(channel, set);
      }
      const entries = activeEntries.get(channel) ?? [];
      for (const listener of messageListeners) {
        const entry: MockSubscriberEntry = { kind: 'ioredis', listener };
        set.add(entry);
        entries.push(entry);
      }
      activeEntries.set(channel, entries);
      return set.size;
    });

    const unsubscribe = vi.fn(async (channel: string) => {
      await delay();
      const set = this.ioredisChannels.get(channel);
      const entries = activeEntries.get(channel);
      if (set && entries) {
        for (const entry of entries) {
          set.delete(entry);
        }
        if (set.size === 0) {
          this.ioredisChannels.delete(channel);
        }
      }
      activeEntries.delete(channel);
      return set?.size ?? 0;
    });

    const on = vi.fn((event: 'message', listener: RedisMessageListener) => {
      if (event === 'message') {
        messageListeners.add(listener);
      }
    });

    const off = vi.fn((event: 'message', listener: RedisMessageListener) => {
      if (event === 'message') {
        messageListeners.delete(listener);
      }
    });

    const quit = vi.fn(async () => 'OK');
    const disconnect = vi.fn();

    const client: RedisSubscriberLike & {
      subscribe: typeof subscribe;
      unsubscribe: typeof unsubscribe;
      on: typeof on;
      off: typeof off;
      quit: typeof quit;
      disconnect: typeof disconnect;
    } = {
      subscribe,
      unsubscribe,
      on,
      off,
      quit,
      disconnect,
    };
    return {
      client,
      getActiveSubscriptionCount: (channel: string) => this.ioredisChannels.get(channel)?.size ?? 0,
      getListenerCount: () => messageListeners.size,
    };
  }

  createNodeRedisSubscriber() {
    const subscribe = vi.fn(
      async (channel: string, listener: (message: string, channel: string) => void) => {
        let set = this.nodeRedisChannels.get(channel);
        if (!set) {
          set = new Set();
          this.nodeRedisChannels.set(channel, set);
        }
        set.add(listener);
      },
    );

    const unsubscribe = vi.fn(
      async (channel: string, listener?: (message: string, channel: string) => void) => {
        const set = this.nodeRedisChannels.get(channel);
        if (!set) {
          return;
        }
        if (listener) {
          set.delete(listener);
        } else {
          set.clear();
        }
        if (set.size === 0) {
          this.nodeRedisChannels.delete(channel);
        }
      },
    );

    const quit = vi.fn(async () => 'OK');
    const disconnect = vi.fn();

    const client: NodeRedisSubscriberLike & {
      subscribe: typeof subscribe;
      unsubscribe: typeof unsubscribe;
      quit: typeof quit;
      disconnect: typeof disconnect;
    } = {
      subscribe,
      unsubscribe,
      quit,
      disconnect,
    };
    return client;
  }
}

function makeEvent(overrides: Partial<KinetikStreamEvent> = {}): KinetikStreamEvent {
  return {
    id: 'evt_1',
    type: 'session.transitioned',
    tenantId: 'tnt_1',
    sessionId: 'sess_1',
    timestamp: '2026-12-22T12:00:00Z',
    data: { toState: 'Paid' },
    ...overrides,
  };
}

function parseSseFrames(text: string): Array<{ id: string; event: string; data: unknown }> {
  const frames: Array<{ id: string; event: string; data: unknown }> = [];
  for (const block of text.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) {
      continue;
    }
    let id = '';
    let event = '';
    let rawData = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('id: ')) {
        id = line.slice(4);
      } else if (line.startsWith('event: ')) {
        event = line.slice(7);
      } else if (line.startsWith('data: ')) {
        rawData = line.slice(6);
      }
    }
    if (event && rawData) {
      frames.push({ id, event, data: JSON.parse(rawData) });
    }
  }
  return frames;
}

describe('@maetek/kinetik-eventbus-redis', () => {
  it('fans out SSE transitions and telemetry across independent server instances', async () => {
    const broker = new MockRedisBroker();
    const storage = new MemoryStorageAdapter();
    const payments = new MemoryPaymentAdapter();
    const tenantId = 'tnt_multi';

    await storage.saveRuleSet(
      tenantId,
      validateRuleSet({
        id: 'rs_1',
        tenantId,
        name: 'Standard',
        version: 1,
        currency: 'USD',
        roundingMode: 'half_even',
        rules: [
          {
            id: 'r_base',
            name: 'Base',
            phase: 'base_rate',
            priority: 1,
            enabled: true,
            conditions: {},
            actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 2500 }],
          },
        ],
      }),
    );
    await storage.saveProduct(
      tenantId,
      validateProduct({
        id: 'prod_1',
        tenantId,
        slug: 'ride',
        name: 'Ride',
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_1',
        defaultWorkflowId: 'wf_1',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: { deliveryMethod: 'download' },
      }),
    );
    await storage.saveWorkflow(
      tenantId,
      validateWorkflow({
        id: 'wf_1',
        tenantId,
        name: 'Checkout',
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

    const busA = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: broker.createIoRedisSubscriber().client,
    });
    const busB = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: broker.createIoRedisSubscriber().client,
    });

    const auth = {
      verifyRequest: (req: Request) => {
        const token = req.headers.get('Authorization');
        if (token === 'Bearer rider') {
          return { userId: 'u_rider', role: 'customer' as const, tenantId };
        }
        if (token === 'Bearer driver') {
          return { userId: 'u_driver', role: 'operator' as const, tenantId };
        }
        return null;
      },
    };

    const serverA = createKinetikServer({
      storage,
      payments,
      eventBus: busA,
      auth,
      operatorSessionAccess: 'tenant_wide',
      now: () => '2026-12-22T12:00:00Z',
    });
    const serverB = createKinetikServer({
      storage,
      payments,
      eventBus: busB,
      auth,
      operatorSessionAccess: 'tenant_wide',
      now: () => '2026-12-22T12:00:01Z',
    });

    // Create quote & session on instance A
    const quoteRes = await serverA.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productSlug: 'ride' }),
    });
    const quoteId = ((await quoteRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sessionRes = await serverA.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer rider', 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await sessionRes.json()) as { data: { session: { id: string } } }).data
      .session.id;

    // Open SSE stream on instance A
    const controller = new AbortController();
    const streamRes = await serverA.fetch(
      new Request(`http://localhost/v1/checkout/sessions/${sessionId}/stream`, {
        headers: { Authorization: 'Bearer rider' },
        signal: controller.signal,
      }),
    );
    expect(streamRes.status).toBe(200);
    await busA.flushSubscriptions();

    // Dispatch payment transition + operator telemetry on instance B
    const payRes = await serverB.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: 'Bearer rider', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'PAY', payload: { paymentMethodId: 'pm_card_1' } }),
    });
    expect(payRes.status).toBe(200);

    const telRes = await serverB.app.request(`/v1/checkout/sessions/${sessionId}/telemetry`, {
      method: 'POST',
      headers: { Authorization: 'Bearer driver', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coordinates: { lat: 37.7749, lng: -122.4194 },
        speedKmh: 42,
      }),
    });
    expect(telRes.status).toBe(202);

    // Read 4 SSE frames from instance A (snapshot + payment.updated + session.transitioned + session.telemetry)
    const reader = streamRes.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let buffer = '';
    while (parseSseFrames(buffer).length < 4) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    controller.abort();

    const eventTypes = parseSseFrames(buffer).map((frame) => frame.event);
    expect(eventTypes).toEqual([
      'session.snapshot',
      'payment.updated',
      'session.transitioned',
      'session.telemetry',
    ]);

    await busA.close();
    await busB.close();
  });

  it('prevents delimiter collisions and rejects spoofed cross-tenant payloads', async () => {
    const broker = new MockRedisBroker();
    const errors: RedisEventBusErrorContext[] = [];
    const sub = broker.createIoRedisSubscriber();
    const bus = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: sub.client,
      channelPrefix: 'kinetik:test',
      onError: (ctx) => errors.push(ctx),
    });

    const chanA = formatRedisEventChannel('kinetik:test', 'tnt:1', 'sess_a');
    const chanB = formatRedisEventChannel('kinetik:test', 'tnt', '1:sess_a');
    expect(chanA).not.toBe(chanB);

    const receivedA: KinetikStreamEvent[] = [];
    const receivedB: KinetikStreamEvent[] = [];
    bus.subscribe('tnt:1', 'sess_a', (event) => receivedA.push(event));
    bus.subscribe('tnt', '1:sess_a', (event) => receivedB.push(event));
    await bus.flushSubscriptions();

    await bus.publish(makeEvent({ id: 'evt_a', tenantId: 'tnt:1', sessionId: 'sess_a' }));
    expect(receivedA.map((e) => e.id)).toEqual(['evt_a']);
    expect(receivedB).toHaveLength(0);

    // Spoofed payload claiming tenantId "tnt" published directly to channel for "tnt:1"
    await broker.publishRaw(
      chanA,
      JSON.stringify(makeEvent({ id: 'evt_spoof', tenantId: 'tnt', sessionId: '1:sess_a' })),
    );
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.phase).toBe('deserialize');

    await bus.close();
  });

  it('reference-counts channels and reconciles rapid async subscribe/unsubscribe races', async () => {
    const broker = new MockRedisBroker();
    const sub = broker.createIoRedisSubscriber({ delayMs: 10 });
    const bus = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: sub.client,
    });
    const channel = formatRedisEventChannel('kinetik:events', 'tnt_1', 'sess_race');

    // Reference counting: 3 local subscribers -> 1 Redis subscribe, 1 unsubscribe on last leave
    const seen: string[] = [];
    const u1 = bus.subscribe('tnt_1', 'sess_race', (e) => seen.push(`1:${e.id}`));
    const u2 = bus.subscribe('tnt_1', 'sess_race', (e) => seen.push(`2:${e.id}`));
    const u3 = bus.subscribe('tnt_1', 'sess_race', (e) => seen.push(`3:${e.id}`));
    await bus.flushSubscriptions();

    expect(sub.client.subscribe).toHaveBeenCalledTimes(1);
    expect(bus.getActiveChannelCount()).toBe(1);
    expect(bus.getSubscriberCount('tnt_1', 'sess_race')).toBe(3);

    u1();
    u2();
    await bus.flushSubscriptions();
    expect(sub.client.unsubscribe).toHaveBeenCalledTimes(0);

    // Rapid leave -> rejoin while unsubscribe is in flight
    u3();
    const u4 = bus.subscribe('tnt_1', 'sess_race', (e) => seen.push(`4:${e.id}`));
    await bus.flushSubscriptions();

    expect(sub.getActiveSubscriptionCount(channel)).toBe(1);
    await bus.publish(makeEvent({ id: 'evt_after_race', sessionId: 'sess_race' }));
    expect(seen).toEqual(['4:evt_after_race']);

    u4();
    await bus.flushSubscriptions();
    expect(sub.getActiveSubscriptionCount(channel)).toBe(0);
    expect(bus.getActiveChannelCount()).toBe(0);
  });

  it('isolates malformed JSON and throwing listeners without dropping healthy subscribers', async () => {
    const broker = new MockRedisBroker();
    const errors: RedisEventBusErrorContext[] = [];
    const bus = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: broker.createIoRedisSubscriber().client,
      onError: (ctx) => errors.push(ctx),
    });

    const received: KinetikStreamEvent[] = [];
    bus.subscribe('tnt_1', 'sess_1', () => {
      throw new Error('listener boom');
    });
    bus.subscribe('tnt_1', 'sess_1', (event) => {
      // Mutate received copy to confirm sibling isolation
      event.data.mutated = true;
    });
    bus.subscribe('tnt_1', 'sess_1', (event) => {
      received.push(event);
    });
    await bus.flushSubscriptions();

    const channel = formatRedisEventChannel('kinetik:events', 'tnt_1', 'sess_1');
    await broker.publishRaw(channel, '{not-json');
    await broker.publishRaw(channel, JSON.stringify({ id: 'only_id' }));
    await bus.publish(makeEvent({ id: 'evt_ok' }));

    expect(received).toHaveLength(1);
    expect(received[0]?.id).toBe('evt_ok');
    expect(received[0]?.data.mutated).toBeUndefined();
    expect(errors.map((e) => e.phase)).toEqual(['deserialize', 'deserialize', 'dispatch']);

    await bus.close();
  });

  it('supports callback-style node-redis clients and cleans up properly on close()', async () => {
    const broker = new MockRedisBroker();
    const publisher = broker.createPublisher();
    const rawSubscriber = broker.createNodeRedisSubscriber();
    const bus = new RedisEventBusAdapter({
      publisher,
      subscriber: createNodeRedisSubscriberAdapter(rawSubscriber),
      closeClientsOnClose: true,
    });

    const received: KinetikStreamEvent[] = [];
    const unsubscribe = bus.subscribe('tnt_nr', 'sess_nr', (event) => received.push(event));
    await bus.flushSubscriptions();

    await bus.publish(makeEvent({ id: 'evt_nr_1', tenantId: 'tnt_nr', sessionId: 'sess_nr' }));
    expect(received.map((e) => e.id)).toEqual(['evt_nr_1']);

    await bus.close();
    expect(rawSubscriber.unsubscribe).toHaveBeenCalledTimes(1);
    expect(rawSubscriber.quit).toHaveBeenCalledTimes(1);
    expect(publisher.quit).toHaveBeenCalledTimes(1);

    // Calling unsubscribe after close is safe and idempotent
    unsubscribe();

    await expect(bus.publish(makeEvent())).rejects.toMatchObject({ code: 'EVENT_BUS_CLOSED' });
    expect(() => bus.subscribe('tnt_nr', 'sess_nr', () => {})).toThrowError(/closed/i);
  });

  it('publishes to both session and tenant channels and dispatches subscribeTenant callbacks across instances', async () => {
    const broker = new MockRedisBroker();
    const errors: RedisEventBusErrorContext[] = [];
    const pubB = broker.createPublisher();
    const subA = broker.createIoRedisSubscriber();
    const subB = broker.createIoRedisSubscriber();

    const busA = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: subA.client,
      channelPrefix: 'kinetik:events',
      onError: (ctx) => errors.push(ctx),
    });
    const busB = new RedisEventBusAdapter({
      publisher: pubB,
      subscriber: subB.client,
      channelPrefix: 'kinetik:events',
      onError: (ctx) => errors.push(ctx),
    });

    const tenantChannelA = formatRedisTenantEventChannel('kinetik:events', 'tnt:alpha');
    expect(tenantChannelA).toBe('kinetik:events:tenant:tnt%3Aalpha');

    const tenantEvents: KinetikStreamEvent[] = [];
    const session1Events: KinetikStreamEvent[] = [];
    const otherTenantEvents: KinetikStreamEvent[] = [];

    const unsubTenantA = busA.subscribeTenant('tnt:alpha', (event) => tenantEvents.push(event));
    const unsubSess1 = busA.subscribe('tnt:alpha', 'sess_1', (event) => session1Events.push(event));
    const unsubTenantB = busA.subscribeTenant('tnt:beta', (event) => otherTenantEvents.push(event));
    await busA.flushSubscriptions();

    await busB.publish(
      makeEvent({
        id: 'evt_alpha_1',
        tenantId: 'tnt:alpha',
        sessionId: 'sess_1',
        type: 'session.created',
      }),
    );
    await busB.publish(
      makeEvent({
        id: 'evt_alpha_2',
        tenantId: 'tnt:alpha',
        sessionId: 'sess_2',
        type: 'dispatch.requested',
      }),
    );
    await busB.publish(
      makeEvent({
        id: 'evt_beta_1',
        tenantId: 'tnt:beta',
        sessionId: 'sess_1',
        type: 'session.transitioned',
      }),
    );

    expect(pubB.publish).toHaveBeenCalledWith(
      formatRedisEventChannel('kinetik:events', 'tnt:alpha', 'sess_1'),
      expect.any(String),
    );
    expect(pubB.publish).toHaveBeenCalledWith(tenantChannelA, expect.any(String));

    expect(tenantEvents.map((e) => `${e.sessionId}:${e.id}`)).toEqual([
      'sess_1:evt_alpha_1',
      'sess_2:evt_alpha_2',
    ]);
    expect(session1Events.map((e) => e.id)).toEqual(['evt_alpha_1']);
    expect(otherTenantEvents.map((e) => e.id)).toEqual(['evt_beta_1']);

    // Spoofed cross-tenant payload pushed onto tnt:alpha's tenant channel is rejected
    await broker.publishRaw(
      tenantChannelA,
      JSON.stringify(
        makeEvent({ id: 'evt_spoof_tenant', tenantId: 'tnt:beta', sessionId: 'sess_9' }),
      ),
    );
    expect(tenantEvents).toHaveLength(2);
    expect(otherTenantEvents).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.phase).toBe('deserialize');

    unsubTenantA();
    unsubSess1();
    unsubTenantB();
    await busA.flushSubscriptions();
    expect(subA.getActiveSubscriptionCount(tenantChannelA)).toBe(0);
    expect(busA.getActiveChannelCount()).toBe(0);

    await busA.close();
    await busB.close();
  });

  it('replays events via Redis Streams when xadd/xrange are supported and respects maxStreamLength', async () => {
    const broker = new MockRedisBroker();
    const streams = new Map<string, RedisStreamEntry[]>();
    const callOrder: string[] = [];
    let seq = 0;

    const createStreamPublisher = () => {
      const base = broker.createPublisher();
      const publish = vi.fn(async (channel: string, message: string) => {
        callOrder.push(`publish:${channel}`);
        return base.publish(channel, message);
      });
      const xadd = vi.fn(async (key: string, ...args: Array<string | number>) => {
        callOrder.push(`xadd:${key}`);
        let cursor = 0;
        let maxLen: number | undefined;
        if (args[cursor] === 'MAXLEN') {
          cursor += 1;
          if (args[cursor] === '~' || args[cursor] === '=') {
            cursor += 1;
          }
          maxLen = Number(args[cursor]);
          cursor += 1;
        }
        if (args[cursor] === '*') {
          cursor += 1;
        }
        const fields = args.slice(cursor).map(String);
        const id = `1735000000000-${++seq}`;
        const list = streams.get(key) ?? [];
        list.push([id, fields]);
        if (maxLen !== undefined && maxLen >= 0 && list.length > maxLen) {
          list.splice(0, list.length - maxLen);
        }
        streams.set(key, list);
        return id;
      });
      const xrange = vi.fn(async (key: string, _start: string, _end: string) => {
        return [...(streams.get(key) ?? [])];
      });
      return { ...base, publish, xadd, xrange };
    };

    const pubA = createStreamPublisher();
    const busA = new RedisEventBusAdapter({
      publisher: pubA,
      subscriber: broker.createIoRedisSubscriber().client,
      channelPrefix: 'kinetik:events',
      maxStreamLength: 3,
    });
    const busB = new RedisEventBusAdapter({
      publisher: createStreamPublisher(),
      subscriber: broker.createIoRedisSubscriber().client,
      channelPrefix: 'kinetik:events',
      maxStreamLength: 3,
    });

    const streamKey = formatRedisTenantStreamKey('kinetik:events', 'tnt:stream');
    expect(streamKey).toBe('kinetik:events:stream:tenant:tnt%3Astream');

    for (let i = 1; i <= 4; i += 1) {
      await busA.publish(
        makeEvent({
          id: `evt_s_${i}`,
          tenantId: 'tnt:stream',
          sessionId: 'sess_1',
          type: 'session.telemetry',
          data: { seq: i },
        }),
      );
    }

    // xadd runs before publish for the first event so Pub/Sub consumers never race stream persistence
    expect(callOrder[0]).toBe(`xadd:${streamKey}`);
    expect(callOrder[1]?.startsWith('publish:')).toBe(true);

    // Instance B can replay across instances from the shared Redis stream
    expect(await busB.listTenantEventsAfter('tnt:stream', 'evt_s_1')).toEqual({
      events: [],
      truncated: true,
    });
    const replay = await busB.listTenantEventsAfter('tnt:stream', 'evt_s_2');
    expect(replay.truncated).toBe(false);
    expect(replay.events.map((e) => e.id)).toEqual(['evt_s_3', 'evt_s_4']);

    const limited = await busB.listTenantEventsAfter('tnt:stream', 'evt_s_2', { limit: 1 });
    expect(limited.truncated).toBe(true);
    expect(limited.events.map((e) => e.id)).toEqual(['evt_s_3']);

    expect(await busB.listTenantEventsAfter('tnt:stream', 'evt_s_4')).toEqual({
      events: [],
      truncated: false,
    });

    // Reject spoofed cross-tenant entry injected into stream
    const list = streams.get(streamKey) ?? [];
    list.push([
      `1735000000000-${++seq}`,
      [
        'eventId',
        'evt_spoof',
        'event',
        JSON.stringify(makeEvent({ id: 'evt_spoof', tenantId: 'tnt:other' })),
      ],
    ]);
    streams.set(streamKey, list);
    expect(await busB.listTenantEventsAfter('tnt:stream', 'evt_s_3')).toEqual({
      events: [],
      truncated: true,
    });

    await busA.close();
    await busB.close();
  });

  it('returns truncated: true from listTenantEventsAfter when publisher is Pub/Sub-only', async () => {
    const broker = new MockRedisBroker();
    const bus = new RedisEventBusAdapter({
      publisher: broker.createPublisher(),
      subscriber: broker.createIoRedisSubscriber().client,
    });

    await bus.publish(makeEvent({ id: 'evt_ps_1', tenantId: 'tnt_ps' }));
    expect(await bus.listTenantEventsAfter('tnt_ps', 'evt_ps_1')).toEqual({
      events: [],
      truncated: true,
    });

    await bus.close();
  });

  it('accepts real ioredis client instances at compile time', () => {
    const construct = (redis: Redis) =>
      new RedisEventBusAdapter({
        publisher: redis,
        subscriber: redis.duplicate(),
      });
    expect(typeof construct).toBe('function');
  });
});
