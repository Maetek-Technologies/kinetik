import {
  type EventBusAdapter,
  type EventSubscriber,
  KinetikError,
  type KinetikStreamEvent,
  type ListTenantEventsAfterOptions,
  type ListTenantEventsAfterResult,
} from '@maetek/kinetik-core';
import type {
  RedisEventBusAdapterConfig,
  RedisEventBusErrorContext,
  RedisMessageListener,
  RedisPublisherLike,
  RedisSubscriberLike,
} from './types';

const DEFAULT_CHANNEL_PREFIX = 'kinetik:events';
const DEFAULT_MAX_STREAM_LENGTH = 2000;

function deepCloneEvent(event: KinetikStreamEvent): KinetikStreamEvent {
  return JSON.parse(JSON.stringify(event)) as KinetikStreamEvent;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isValidStreamEvent(value: unknown): value is KinetikStreamEvent {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.type) &&
    isNonEmptyString(value.tenantId) &&
    isNonEmptyString(value.sessionId) &&
    isNonEmptyString(value.timestamp) &&
    isPlainRecord(value.data)
  );
}

/**
 * Formats a collision-free Redis Pub/Sub channel name for a tenant/session pair.
 * URI-encoding prevents `:` inside IDs from ever crossing tenant or session boundaries.
 */
export function formatRedisEventChannel(
  prefix: string,
  tenantId: string,
  sessionId: string,
): string {
  return `${prefix}:${encodeURIComponent(tenantId)}:${encodeURIComponent(sessionId)}`;
}

/**
 * Formats a collision-free Redis Pub/Sub channel name for tenant-wide event streams.
 */
export function formatRedisTenantEventChannel(prefix: string, tenantId: string): string {
  return `${prefix}:tenant:${encodeURIComponent(tenantId)}`;
}

/**
 * Formats a collision-free Redis Stream key for bounded tenant-wide event replay.
 */
export function formatRedisTenantStreamKey(prefix: string, tenantId: string): string {
  return `${prefix}:stream:tenant:${encodeURIComponent(tenantId)}`;
}

function readStreamField(fields: readonly string[], target: string): string | undefined {
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === target) {
      return fields[i + 1];
    }
  }
  return undefined;
}

interface ChannelSubscriberEntry {
  kind: 'session' | 'tenant';
  handler: EventSubscriber;
}

/**
 * Distributed Redis Pub/Sub `EventBusAdapter` for multi-instance Kinetik deployments.
 * Accepts any minimal `ioredis`-compatible publisher/subscriber clients (or `node-redis`
 * via `createNodeRedisSubscriberAdapter`), with zero native dependencies and zero `process.env` reads.
 * When the publisher provides `xadd` and `xrange`, tenant events are also persisted in a bounded
 * Redis Stream to support gap-free `Last-Event-ID` replay across instances.
 */
export class RedisEventBusAdapter implements EventBusAdapter {
  private readonly publisher: RedisPublisherLike;
  private readonly subscriber: RedisSubscriberLike;
  private readonly channelPrefix: string;
  private readonly maxStreamLength: number;
  private readonly closeClientsOnClose: boolean;
  private readonly onError?: (context: RedisEventBusErrorContext) => void;

  private readonly subscribers = new Map<string, Set<ChannelSubscriberEntry>>();
  private readonly subscribedChannels = new Set<string>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly messageListener: RedisMessageListener;
  private closed = false;

  constructor(config: RedisEventBusAdapterConfig) {
    const maxStreamLength = config.maxStreamLength ?? DEFAULT_MAX_STREAM_LENGTH;
    if (!Number.isInteger(maxStreamLength) || maxStreamLength < 0) {
      throw new RangeError('maxStreamLength must be a non-negative integer');
    }
    this.publisher = config.publisher;
    this.subscriber = config.subscriber;
    this.channelPrefix = config.channelPrefix ?? DEFAULT_CHANNEL_PREFIX;
    this.maxStreamLength = maxStreamLength;
    this.closeClientsOnClose = config.closeClientsOnClose ?? false;
    this.onError = config.onError;

    this.messageListener = (channel, message) => {
      this.handleMessage(channel, message);
    };
    this.subscriber.on('message', this.messageListener);
  }

  async publish(event: KinetikStreamEvent): Promise<void> {
    if (this.closed) {
      throw new KinetikError('EVENT_BUS_CLOSED', 'RedisEventBusAdapter is closed');
    }
    const serialized = JSON.stringify(event);
    if (typeof this.publisher.xadd === 'function' && this.maxStreamLength > 0) {
      const streamKey = formatRedisTenantStreamKey(this.channelPrefix, event.tenantId);
      // Persist before Pub/Sub fan-out so subscribers immediately see the event in replay storage.
      await this.publisher.xadd(
        streamKey,
        'MAXLEN',
        '~',
        String(this.maxStreamLength),
        '*',
        'eventId',
        event.id,
        'event',
        serialized,
      );
    }
    const sessionChannel = formatRedisEventChannel(
      this.channelPrefix,
      event.tenantId,
      event.sessionId,
    );
    const tenantChannel = formatRedisTenantEventChannel(this.channelPrefix, event.tenantId);
    if (sessionChannel === tenantChannel) {
      await this.publisher.publish(sessionChannel, serialized);
      return;
    }
    await Promise.all([
      this.publisher.publish(sessionChannel, serialized),
      this.publisher.publish(tenantChannel, serialized),
    ]);
  }

  async listTenantEventsAfter(
    tenantId: string,
    lastEventId: string,
    options?: ListTenantEventsAfterOptions,
  ): Promise<ListTenantEventsAfterResult> {
    if (this.closed) {
      throw new KinetikError('EVENT_BUS_CLOSED', 'RedisEventBusAdapter is closed');
    }
    if (
      this.maxStreamLength === 0 ||
      typeof this.publisher.xadd !== 'function' ||
      typeof this.publisher.xrange !== 'function'
    ) {
      return { events: [], truncated: true };
    }

    const streamKey = formatRedisTenantStreamKey(this.channelPrefix, tenantId);
    const entries = await this.publisher.xrange(streamKey, '-', '+');
    if (entries.length === 0) {
      return { events: [], truncated: true };
    }

    let anchorIndex = -1;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const fields = entries[i]?.[1];
      if (!fields) {
        continue;
      }
      const fieldEventId = readStreamField(fields, 'eventId');
      if (fieldEventId !== undefined) {
        if (fieldEventId === lastEventId) {
          anchorIndex = i;
          break;
        }
        continue;
      }
      const rawEvent = readStreamField(fields, 'event');
      if (!rawEvent) {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(rawEvent);
        if (
          isValidStreamEvent(parsed) &&
          parsed.tenantId === tenantId &&
          parsed.id === lastEventId
        ) {
          anchorIndex = i;
          break;
        }
      } catch {
        // Ignore unparseable entries while searching for anchor; post-anchor parsing fails truncated.
      }
    }

    if (anchorIndex === -1) {
      return { events: [], truncated: true };
    }

    const afterEntries = entries.slice(anchorIndex + 1);
    const limit = options?.limit !== undefined ? Math.max(0, Math.floor(options.limit)) : undefined;
    const truncatedByLimit = limit !== undefined && afterEntries.length > limit;
    const selected = truncatedByLimit ? afterEntries.slice(0, limit) : afterEntries;

    const events: KinetikStreamEvent[] = [];
    for (const entry of selected) {
      const rawEvent = readStreamField(entry[1], 'event');
      if (!rawEvent) {
        this.reportError({
          phase: 'deserialize',
          channel: streamKey,
          error: new Error('Stream entry is missing event payload'),
        });
        return { events: [], truncated: true };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawEvent);
      } catch (error) {
        this.reportError({ phase: 'deserialize', channel: streamKey, error });
        return { events: [], truncated: true };
      }

      if (!isValidStreamEvent(parsed) || parsed.tenantId !== tenantId) {
        this.reportError({
          phase: 'deserialize',
          channel: streamKey,
          error: new Error('Stream entry failed KinetikStreamEvent or tenantId validation'),
        });
        return { events: [], truncated: true };
      }

      events.push(deepCloneEvent(parsed));
    }

    return {
      events,
      truncated: truncatedByLimit,
    };
  }

  subscribe(tenantId: string, sessionId: string, handler: EventSubscriber): () => void {
    if (this.closed) {
      throw new KinetikError('EVENT_BUS_CLOSED', 'RedisEventBusAdapter is closed');
    }

    const channel = formatRedisEventChannel(this.channelPrefix, tenantId, sessionId);
    return this.addChannelSubscriber(channel, { kind: 'session', handler });
  }

  subscribeTenant(tenantId: string, handler: EventSubscriber): () => void {
    if (this.closed) {
      throw new KinetikError('EVENT_BUS_CLOSED', 'RedisEventBusAdapter is closed');
    }

    const channel = formatRedisTenantEventChannel(this.channelPrefix, tenantId);
    return this.addChannelSubscriber(channel, { kind: 'tenant', handler });
  }

  private addChannelSubscriber(channel: string, entry: ChannelSubscriberEntry): () => void {
    let listeners = this.subscribers.get(channel);
    const isFirstListener = !listeners;
    if (!listeners) {
      listeners = new Set<ChannelSubscriberEntry>();
      this.subscribers.set(channel, listeners);
    }
    listeners.add(entry);

    if (isFirstListener) {
      void this.reconcileChannel(channel);
    }

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.subscribers.get(channel);
      if (!current) {
        return;
      }
      current.delete(entry);
      if (current.size === 0) {
        this.subscribers.delete(channel);
        void this.reconcileChannel(channel);
      }
    };
  }

  /** Awaits all currently pending Redis `subscribe` / `unsubscribe` operations. */
  async flushSubscriptions(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all(Array.from(this.inFlight.values()));
    }
  }

  getActiveChannelCount(): number {
    return this.subscribers.size;
  }

  getSubscriberCount(tenantId?: string, sessionId?: string): number {
    if (tenantId !== undefined && sessionId !== undefined) {
      const channel = formatRedisEventChannel(this.channelPrefix, tenantId, sessionId);
      const entries = this.subscribers.get(channel);
      if (!entries) {
        return 0;
      }
      let count = 0;
      for (const entry of entries) {
        if (entry.kind === 'session') {
          count += 1;
        }
      }
      return count;
    }

    if (tenantId !== undefined) {
      const channel = formatRedisTenantEventChannel(this.channelPrefix, tenantId);
      const entries = this.subscribers.get(channel);
      if (!entries) {
        return 0;
      }
      let count = 0;
      for (const entry of entries) {
        if (entry.kind === 'tenant') {
          count += 1;
        }
      }
      return count;
    }

    let total = 0;
    for (const listeners of this.subscribers.values()) {
      total += listeners.size;
    }
    return total;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    const channels = new Set<string>([
      ...this.subscribers.keys(),
      ...this.subscribedChannels.keys(),
      ...this.inFlight.keys(),
    ]);
    this.subscribers.clear();

    await Promise.all(Array.from(channels, (channel) => this.reconcileChannel(channel)));
    await this.flushSubscriptions();

    if (this.subscriber.off) {
      this.subscriber.off('message', this.messageListener);
    } else if (this.subscriber.removeListener) {
      this.subscriber.removeListener('message', this.messageListener);
    }

    if (this.closeClientsOnClose) {
      await this.closeClient(this.subscriber);
      await this.closeClient(this.publisher);
    }
  }

  private async closeClient(client: { quit?(): Promise<unknown>; disconnect?(): void }) {
    if (client.quit) {
      await client.quit();
    } else if (client.disconnect) {
      client.disconnect();
    }
  }

  private reportError(context: RedisEventBusErrorContext): void {
    this.onError?.(context);
  }

  private reconcileChannel(channel: string): Promise<void> {
    const existing = this.inFlight.get(channel);
    if (existing) {
      return existing;
    }

    const task = (async () => {
      while (true) {
        const shouldBeSubscribed = !this.closed && (this.subscribers.get(channel)?.size ?? 0) > 0;
        const isSubscribed = this.subscribedChannels.has(channel);

        if (shouldBeSubscribed === isSubscribed) {
          break;
        }

        if (shouldBeSubscribed) {
          try {
            await this.subscriber.subscribe(channel);
            this.subscribedChannels.add(channel);
          } catch (error) {
            this.reportError({ phase: 'subscribe', channel, error });
            break;
          }
        } else {
          try {
            await this.subscriber.unsubscribe(channel);
            this.subscribedChannels.delete(channel);
          } catch (error) {
            this.reportError({ phase: 'unsubscribe', channel, error });
            break;
          }
        }
      }
    })().finally(() => {
      this.inFlight.delete(channel);
    });

    this.inFlight.set(channel, task);
    return task;
  }

  private handleMessage(channel: string, rawMessage: string): void {
    const listeners = this.subscribers.get(channel);
    if (!listeners || listeners.size === 0) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawMessage);
    } catch (error) {
      this.reportError({ phase: 'deserialize', channel, error });
      return;
    }

    if (!isValidStreamEvent(parsed)) {
      this.reportError({
        phase: 'deserialize',
        channel,
        error: new Error('Received payload does not match KinetikStreamEvent shape'),
      });
      return;
    }

    const expectedSessionChannel = formatRedisEventChannel(
      this.channelPrefix,
      parsed.tenantId,
      parsed.sessionId,
    );
    const expectedTenantChannel = formatRedisTenantEventChannel(
      this.channelPrefix,
      parsed.tenantId,
    );
    const matchesSession = expectedSessionChannel === channel;
    const matchesTenant = expectedTenantChannel === channel;

    if (!matchesSession && !matchesTenant) {
      this.reportError({
        phase: 'deserialize',
        channel,
        error: new Error(
          `Channel mismatch: payload targets "${expectedSessionChannel}" / "${expectedTenantChannel}" but arrived on "${channel}"`,
        ),
      });
      return;
    }

    const matchingEntries = Array.from(listeners).filter(
      (entry) =>
        (entry.kind === 'session' && matchesSession) || (entry.kind === 'tenant' && matchesTenant),
    );

    for (const entry of matchingEntries) {
      try {
        entry.handler(deepCloneEvent(parsed));
      } catch (error) {
        this.reportError({ phase: 'dispatch', channel, error });
      }
    }
  }
}
