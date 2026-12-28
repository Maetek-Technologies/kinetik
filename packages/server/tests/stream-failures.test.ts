import { MemoryEventBusAdapter } from '@maetek/kinetik-adapter-memory';
import type { CheckoutSession, KinetikStreamEvent } from '@maetek/kinetik-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, type KinetikServerConfig } from '../src';
import { TENANT, setup } from './harness';

// Only the timers, so that the 2-4 s before a feed without a frame is closed cost no real time.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settle = async (ms = 40) => {
  await vi.advanceTimersByTimeAsync(ms);
};

type AuthorizeSession = NonNullable<KinetikServerConfig['authorizeSession']>;

/** A tenant whose database and `authorizeSession` hook can be made to fail. */
async function fixture(
  options: {
    hook?: AuthorizeSession;
    access?: KinetikServerConfig['operatorSessionAccess'];
  } = {},
) {
  const onError = vi.fn();
  const eventBus = new MemoryEventBusAdapter();
  const t = await setup({
    config: {
      eventBus,
      onError,
      sseKeepAliveMs: 0,
      operatorSessionAccess: options.access ?? 'tenant_wide',
      ...(options.hook ? { authorizeSession: options.hook } : {}),
    },
  });

  let databaseError: Error | null = null;
  for (const name of ['listSessionsPage', 'getSessionById'] as const) {
    const real = t.storage[name].bind(t.storage) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(t.storage, name).mockImplementation((async (...args: unknown[]) => {
      if (databaseError) {
        throw databaseError;
      }
      return real(...args);
    }) as never);
  }

  const open = async (user: string, path: string, lastEventId?: string) => {
    const controller = new AbortController();
    const res = await t.server.fetch(
      new Request(`http://localhost${path}`, {
        headers: { Authorization: user, ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) },
        signal: controller.signal,
      }),
    );
    const stream = { status: res.status, text: '', ended: false, abort: () => controller.abort() };
    void (async () => {
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      while (reader) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        stream.text += decoder.decode(chunk.value, { stream: true });
      }
      stream.ended = true;
    })();
    await settle();
    return {
      ...stream,
      ended: () => stream.ended,
      text: () => stream.text,
      events: (): KinetikStreamEvent[] =>
        stream.text
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => JSON.parse(line.slice(6)) as KinetikStreamEvent),
    };
  };

  const publish = async (id: string, sessionId: string, type = 'session.updated') => {
    await eventBus.publish({
      id,
      type,
      tenantId: TENANT,
      sessionId,
      timestamp: '2026-12-22T08:00:00Z',
      data: { actorRole: 'operator', actorId: 'driver' },
    } as KinetikStreamEvent);
    await settle();
  };

  return {
    ...t,
    eventBus,
    onError,
    open,
    publish,
    failDatabase: (error: Error | null) => {
      databaseError = error;
    },
  };
}

const snapshotIds = (event: KinetikStreamEvent | undefined) =>
  ((event?.data.sessions ?? []) as CheckoutSession[]).map((session) => session.id).sort();

const OPERATOR_FEED = '/v1/operator/events/stream';
const ADMIN_FEED = '/v1/admin/events/stream';

describe('tenant feeds when a lookup fails (rideshare-test-7 #163)', () => {
  it.each([
    ['operator', 'driver', OPERATOR_FEED],
    ['admin', 'admin', ADMIN_FEED],
  ])(
    'ends a %s feed whose snapshot fails, and reports the error once',
    async (_role, user, path) => {
      const t = await fixture();
      await t.session();
      const down = new Error('database away at 10.0.0.7');
      t.failDatabase(down);
      const unsubscribed = vi.fn();
      const subscribe = t.eventBus.subscribeTenant.bind(t.eventBus);
      vi.spyOn(t.eventBus, 'subscribeTenant').mockImplementation((tenantId, handler) => {
        const stop = subscribe(tenantId, handler);
        return () => {
          unsubscribed();
          stop();
        };
      });
      const feed = await t.open(user, path);

      // Published clients reconnect 250 ms after the end, so the end waits; nothing else does.
      expect(t.onError).toHaveBeenCalledTimes(1);
      expect(unsubscribed).toHaveBeenCalledTimes(1);
      await settle(1900);
      expect(feed.ended()).toBe(false);
      await settle(2100);
      expect(feed.ended()).toBe(true);
      expect(feed.events()).toEqual([]);
      expect(feed.text()).not.toContain('10.0.0.7');
      expect(t.onError).toHaveBeenCalledTimes(1);
      expect(t.onError).toHaveBeenCalledWith(down, { method: 'GET', path, tenantId: TENANT });

      t.failDatabase(null);
      const again = await t.open(user, path);
      expect(again.events().map((e) => e.type)).toEqual(['tenant.snapshot']);
      expect(again.ended()).toBe(false);
      again.abort();
    },
  );

  it('ends an operator feed when authorizeSession is down, and reports its own error', async () => {
    const fault = new Error('check failed');
    const t = await fixture({
      hook: ({ action }) => {
        if (action === 'stream') {
          throw fault;
        }
        return true;
      },
    });
    await t.session();
    await t.session();
    const feed = await t.open('driver', OPERATOR_FEED);
    await settle(4000);
    expect(feed.ended()).toBe(true);
    expect(feed.events()).toEqual([]);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([fault]);
  });

  it('clears the timer of a failed feed when the client disconnects first', async () => {
    const t = await fixture();
    t.failDatabase(new Error('database away'));
    const feed = await t.open('driver', OPERATOR_FEED);
    expect(vi.getTimerCount()).toBe(1);
    feed.abort();
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    expect(feed.ended()).toBe(true);
    expect(t.onError).toHaveBeenCalledTimes(1);
  });

  it('reports nothing when the client disconnects, even if the lookup then fails', async () => {
    const t = await fixture();
    await t.session();
    let reject: (error: Error) => void = () => {};
    vi.spyOn(t.storage, 'listSessionsPage').mockImplementation(
      () =>
        new Promise((_resolve, rejectPage) => {
          reject = rejectPage;
        }),
    );
    const feed = await t.open('driver', OPERATOR_FEED);
    feed.abort();
    reject(new Error('too late'));
    await settle();
    expect(feed.ended()).toBe(true);
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('ends a live operator feed when the lookup fails, and the replay has the missed event', async () => {
    const t = await fixture();
    const { id } = await t.session();
    const feed = await t.open('driver', OPERATOR_FEED);
    await t.publish('evt_a', id);
    const down = new Error('database away');
    t.failDatabase(down);
    await t.publish('evt_b', id);
    await t.publish('evt_c', id);

    expect(
      feed
        .events()
        .map((e) => e.id)
        .slice(1),
    ).toEqual(['evt_a']);
    expect(feed.ended()).toBe(true);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([down]);

    // Still down: the replay itself fails, and must not move the client past evt_b.
    const during = await t.open('driver', OPERATOR_FEED, 'evt_a');
    await settle(4000);
    expect(during.events()).toEqual([]);
    expect(during.ended()).toBe(true);

    t.failDatabase(null);
    const after = await t.open('driver', OPERATOR_FEED, 'evt_a');
    expect(after.events().map((e) => e.id)).toEqual(['evt_b', 'evt_c']);
    expect(after.ended()).toBe(false);
    after.abort();
  });

  it('skips only the session that authorizeSession always fails on', async () => {
    let poisoned = '';
    const fault = new TypeError('metadata.zone is undefined');
    const t = await fixture({
      hook: ({ session, action }) => {
        if (action === 'stream' && session.id === poisoned) {
          throw fault;
        }
        return true;
      },
    });
    const good = (await t.session()).id;
    // The newest session comes first in the snapshot, before the hook has answered anything.
    t.advance(1);
    poisoned = (await t.session()).id;

    const feed = await t.open('driver', OPERATOR_FEED);
    expect(feed.ended()).toBe(false);
    expect(snapshotIds(feed.events()[0])).toEqual([good]);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([fault]);

    await t.publish('evt_1', good);
    await t.publish('evt_2', poisoned);
    await t.publish('evt_3', good);
    expect(
      feed
        .events()
        .map((e) => e.id)
        .slice(1),
    ).toEqual(['evt_1', 'evt_3']);
    expect(feed.ended()).toBe(false);
    expect(t.onError).toHaveBeenCalledTimes(2);
    feed.abort();

    // A replay that starts with the failing session knows no other session yet: it goes on from a
    // snapshot instead.
    const replay = await t.open('driver', OPERATOR_FEED, 'evt_1');
    expect(replay.events().map((e) => e.type)).toEqual(['tenant.snapshot', 'session.updated']);
    expect(snapshotIds(replay.events()[0])).toEqual([good]);
    expect(replay.events()[1]?.id).toBe('evt_3');
    expect(replay.ended()).toBe(false);
    expect(t.onError).toHaveBeenCalledTimes(3);
    replay.abort();
  });

  it('takes a refusal of another session as proof that authorizeSession works', async () => {
    let poisoned = '';
    const t = await fixture({
      hook: ({ session, action }) => {
        if (action === 'stream' && session.id === poisoned) {
          throw new Error('check failed');
        }
        return action !== 'stream';
      },
    });
    await t.session();
    t.advance(1);
    poisoned = (await t.session()).id;
    const feed = await t.open('driver', OPERATOR_FEED);
    expect(feed.ended()).toBe(false);
    expect(snapshotIds(feed.events()[0])).toEqual([]);
    expect(t.onError).toHaveBeenCalledTimes(1);
    feed.abort();
  });

  it('sends the snapshot in place of a failed event even when ?types= leaves snapshots out', async () => {
    let failNext = false;
    const t = await fixture({
      hook: ({ action }) => {
        if (action === 'stream' && failNext) {
          failNext = false;
          throw new Error('blip');
        }
        return true;
      },
    });
    const { id } = await t.session();
    const feed = await t.open('driver', `${OPERATOR_FEED}?types=session.updated`);
    failNext = true;
    // The only session known to have an answer is the failing one itself.
    await t.publish('evt_1', id);
    expect(feed.events().map((e) => e.type)).toEqual(['tenant.snapshot', 'tenant.snapshot']);
    expect(snapshotIds(feed.events()[1])).toEqual([id]);
    expect(feed.ended()).toBe(false);
    expect(t.onError).toHaveBeenCalledTimes(1);
    feed.abort();
  });

  it('delivers an event whose authorizeSession check failed only once', async () => {
    let failNext = false;
    const t = await fixture({
      hook: ({ action }) => {
        if (action === 'stream' && failNext) {
          failNext = false;
          throw new Error('blip');
        }
        return true;
      },
    });
    await t.session();
    t.advance(1);
    // Newest, so checked first in the snapshot: the last answer is for the other session.
    const { id } = await t.session();
    const feed = await t.open('driver', OPERATOR_FEED);
    failNext = true;
    await t.publish('evt_1', id);
    expect(
      feed
        .events()
        .map((e) => e.id)
        .slice(1),
    ).toEqual(['evt_1']);
    expect(feed.ended()).toBe(false);
    feed.abort();
  });

  it('ends a live operator feed when authorizeSession stops working for every session', async () => {
    let down = false;
    const fault = new Error('check failed');
    const t = await fixture({
      hook: ({ action }) => {
        if (action === 'stream' && down) {
          throw fault;
        }
        return true;
      },
    });
    const { id } = await t.session();
    await t.session();
    const feed = await t.open('driver', OPERATOR_FEED);
    down = true;
    await t.publish('evt_1', id);
    expect(feed.ended()).toBe(true);
    expect(feed.events()).toHaveLength(1);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([fault]);
  });
});

describe('cost of a failing authorizeSession (rideshare-test-7 #163)', () => {
  const FEEDS = 50;

  /** 50 operator feeds over 5 rides; counts what one event costs in each state of the hook. */
  async function measure(state: 'healthy' | 'down' | 'one ride') {
    let calls = 0;
    let broken: (sessionId: string) => boolean = () => false;
    const t = await fixture({
      hook: ({ session, action }) => {
        if (action === 'stream') {
          calls += 1;
          if (broken(session.id)) {
            throw new Error('check failed');
          }
        }
        return true;
      },
    });
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push((await t.session()).id);
      t.advance(1);
    }
    const target = ids[4] as string;
    const feeds = [];
    for (let i = 0; i < FEEDS; i += 1) {
      feeds.push(await t.open('driver', OPERATOR_FEED));
    }
    const pages = vi.mocked(t.storage.listSessionsPage);
    pages.mockClear();
    calls = 0;
    if (state !== 'healthy') {
      broken = (id) => state === 'down' || id === target;
    }
    await t.publish('evt_1', target);
    const event = { calls, pages: pages.mock.calls.length, reports: t.onError.mock.calls.length };
    const open = feeds.filter((feed) => !feed.ended()).length;
    calls = 0;
    pages.mockClear();
    const again = await t.open('driver', OPERATOR_FEED);
    const reconnect = { calls, pages: pages.mock.calls.length };
    for (const feed of [...feeds, again]) {
      feed.abort();
    }
    return { event, open, reconnect };
  }

  it('is one call per feed while the hook works', async () => {
    expect(await measure('healthy')).toEqual({
      event: { calls: 50, pages: 0, reports: 0 },
      open: 50,
      reconnect: { calls: 5, pages: 1 },
    });
  });

  it('is five calls per feed, and three per reconnect, while the hook is down', async () => {
    expect(await measure('down')).toEqual({
      event: { calls: 250, pages: 50, reports: 50 },
      open: 0,
      reconnect: { calls: 3, pages: 1 },
    });
  });

  it('is three calls per feed, without a page read, when the hook fails for one ride', async () => {
    expect(await measure('one ride')).toEqual({
      event: { calls: 150, pages: 0, reports: 50 },
      open: 50,
      reconnect: { calls: 5, pages: 1 },
    });
  });

  it('does not lock out a driver whose newest listed rides belong to others', async () => {
    let poisoned = '';
    const t = await fixture({
      access: 'assigned_only',
      hook: ({ session, action }) => {
        if (action === 'stream' && session.id === poisoned) {
          throw new Error('check failed');
        }
        return true;
      },
    });
    const ride = async (operatorId: string) => {
      t.advance(1);
      const { id } = await t.session();
      const stored = (await t.storage.getSessionById(TENANT, id)) as CheckoutSession;
      await t.storage.saveSession(TENANT, { ...stored, operatorId });
      return id;
    };
    const works = await ride('driver');
    poisoned = await ride('driver');
    for (let i = 0; i < 25; i += 1) {
      await ride('rival');
    }

    const feed = await t.open('driver', OPERATOR_FEED);
    expect(snapshotIds(feed.events()[0])).toEqual([works]);
    await t.publish('evt_0', works);
    await t.publish('evt_1', poisoned);
    await t.publish('evt_2', works);
    const ids = feed.events().map((e) => e.id);
    expect(ids.slice(1)).toEqual(['evt_0', 'evt_2']);
    expect(feed.ended()).toBe(false);
    feed.abort();

    // The replay starts with the failing ride.
    const replay = await t.open('driver', OPERATOR_FEED, 'evt_0');
    expect(snapshotIds(replay.events()[0])).toEqual([works]);
    expect(replay.events()[1]?.id).toBe('evt_2');
    expect(replay.ended()).toBe(false);
    replay.abort();
  });
});

describe('the stream of one ride when a lookup fails (rideshare-test-7 #163)', () => {
  it('ends an operator stream without claiming that the ride is unavailable', async () => {
    const t = await fixture({ access: 'assigned_only' });
    const { id } = await t.session();
    const stored = await t.storage.getSessionById(TENANT, id);
    await t.storage.saveSession(TENANT, { ...(stored as CheckoutSession), operatorId: 'driver' });
    const stream = await t.open('driver', `/v1/checkout/sessions/${id}/stream`);
    expect(stream.events().map((e) => e.type)).toEqual(['session.snapshot']);

    const down = new Error('database away');
    t.failDatabase(down);
    await t.publish('evt_1', id);
    expect(stream.ended()).toBe(true);
    expect(stream.events().map((e) => e.type)).toEqual(['session.snapshot']);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([down]);
  });

  it('reports the original error of authorizeSession once', async () => {
    let down = false;
    const fault = new Error('check failed');
    const t = await fixture({
      hook: () => {
        if (down) {
          throw fault;
        }
        return true;
      },
    });
    const { id } = await t.session();
    const stream = await t.open('alice', `/v1/checkout/sessions/${id}/stream`);
    down = true;
    await t.publish('evt_1', id);
    expect(stream.ended()).toBe(true);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([fault]);
  });

  it('keeps a customer stream open, drops unchecked positions, and reports an outage once', async () => {
    const t = await fixture();
    const { id } = await t.session();
    const stream = await t.open('alice', `/v1/checkout/sessions/${id}/stream`);
    const down = new Error('database away');
    t.failDatabase(down);
    await t.publish('evt_p1', id, 'session.telemetry');
    await t.publish('evt_p2', id, 'session.telemetry');
    await t.publish('evt_1', id);
    expect(
      stream
        .events()
        .map((e) => e.id)
        .slice(1),
    ).toEqual(['evt_1']);
    expect(stream.ended()).toBe(false);
    expect(t.onError.mock.calls.map(([error]) => error)).toEqual([down]);
    stream.abort();
  });
});

describe('statuses of thrown errors (rideshare-test-7 #165)', () => {
  const ODD = [0, 100, 200, 204, 301, 399, 600, 404.5, Number.NaN, Number.POSITIVE_INFINITY];

  it.each(ODD)('answers 500 when authorizeSession throws HttpError(%s)', async (status) => {
    const error = new HttpError(status, 'ODD', 'odd secret');
    let on = false;
    const t = await fixture({
      hook: () => {
        if (on) {
          throw error;
        }
        return true;
      },
    });
    const { id } = await t.session();
    on = true;
    for (const user of ['admin', 'alice']) {
      t.onError.mockClear();
      const reply = await t.get(id, user);
      expect(reply.status).toBe(500);
      expect(reply.body.error).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      });
      expect(t.onError.mock.calls.map(([reported]) => reported)).toEqual([error]);
    }
  });

  it.each(ODD)('answers 500 when another app hook throws HttpError(%s)', async (status) => {
    const error = new HttpError(status, 'ODD', 'odd secret');
    const onError = vi.fn();
    const t = await setup({
      config: {
        onError,
        auth: {
          verifyRequest: () => {
            throw error;
          },
        },
      },
    });
    const reply = await t.get('any');
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('INTERNAL_ERROR');
    expect(onError.mock.calls.map(([reported]) => reported)).toEqual([error]);
  });

  it('keeps statuses from 400 to 599', async () => {
    for (const status of [400, 418, 503, 599]) {
      const t = await setup({
        config: {
          auth: {
            verifyRequest: () => {
              throw new HttpError(status, 'CODE', 'message');
            },
          },
        },
      });
      expect((await t.get('any')).status).toBe(status);
    }
  });
});
