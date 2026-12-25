# `@maetek/kinetik-eventbus-redis`

Redis Pub/Sub `EventBusAdapter` for horizontally scaled multi-instance **Kinetik** (`@maetek/kinetik-server`) SSE fan-out.

- Zero native or Redis driver dependencies — works with **`ioredis`**, **`redis` (`node-redis` v4/v5)**, or any compatible client (e.g., Valkey).
- URI-encoded channel keys (`{prefix}:{tenantId}:{sessionId}` plus tenant-wide channels via `subscribeTenant` with dual-publish & collision protection) and payload channel-matching checks to prevent cross-tenant spoofing.
- Optional Redis Streams (`xadd`/`xrange`) persistence at `{prefix}:stream:tenant:{tenantId}` (`MAXLEN ~`) for cross-instance `listTenantEventsAfter` replay (`maxStreamLength`, default `2000`). Pub/Sub-only clients without `xadd`/`xrange` (or `maxStreamLength: 0`, evicted anchors, or malformed entries) gracefully fall back to `{ events: [], truncated: true }`.
- Serialized per-channel `subscribe`/`unsubscribe` reconciliation and subscriber exception isolation.
- Zero `process.env` reads.

## Usage with `ioredis`

```ts
import { RedisEventBusAdapter } from '@maetek/kinetik-eventbus-redis';
import { createKinetikServer } from '@maetek/kinetik-server';
import Redis from 'ioredis';

const publisher = new Redis(redisUrl);
const subscriber = publisher.duplicate();

const eventBus = new RedisEventBusAdapter({
  publisher,
  subscriber,
  channelPrefix: 'kinetik:events',
  maxStreamLength: 2000, // default; set 0 to disable Redis Streams replay
  onError: ({ phase, channel, error }) => {
    console.error(`[kinetik-eventbus-redis:${phase}] ${channel}`, error);
  },
});

const kinetik = createKinetikServer({ storage, payments, eventBus, auth });
```

## Usage with `node-redis` (v4 / v5)

```ts
import {
  RedisEventBusAdapter,
  createNodeRedisSubscriberAdapter,
} from '@maetek/kinetik-eventbus-redis';
import { createClient } from 'redis';

const publisher = createClient({ url: redisUrl });
const rawSubscriber = publisher.duplicate();
await Promise.all([publisher.connect(), rawSubscriber.connect()]);

const eventBus = new RedisEventBusAdapter({
  publisher,
  subscriber: createNodeRedisSubscriberAdapter(rawSubscriber),
});
```
