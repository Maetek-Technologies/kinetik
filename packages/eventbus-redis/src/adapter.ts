import {
  type EventBusAdapter,
  type EventSubscriber,
  KinetikError,
  type KinetikStreamEvent,
} from '@maetek/kinetik-core';
import type {
  RedisEventBusAdapterConfig,
  RedisEventBusErrorContext,
  RedisMessageListener,
  RedisPublisherLike,
  RedisSubscriberLike,
} from './types';

const DEFAULT_CHANNEL_PREFIX = 'kinetik:events';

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
 * Distributed Redis Pub/Sub `EventBusAdapter` for multi-instance Kinetik deployments.
 * Accepts any minimal `ioredis`-compatible publisher/subscriber clients (or `node-redis`
 * via `createNodeRedisSubscriberAdapter`), with zero native dependencies and zero `process.env` reads.
 */
export class RedisEventBusAdapter implements EventBusAdapter {
  private readonly publisher: RedisPublisherLike;
  private readonly subscriber: RedisSubscriberLike;
  private readonly channelPrefix: string;
  private readonly closeClientsOnClose: boolean;
  private readonly onError?: (context: RedisEventBusErrorContext) => void;

  private readonly subscribers = new Map<string, Set<EventSubscriber>>();
  private readonly subscribedChannels = new Set<string>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly messageListener: RedisMessageListener;
  private closed = false;

  constructor(config: RedisEventBusAdapterConfig) {
    this.publisher = config.publisher;
    this.subscriber = config.subscriber;
    this.channelPrefix = config.channelPrefix ?? DEFAULT_CHANNEL_PREFIX;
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
    const channel = formatRedisEventChannel(this.channelPrefix, event.tenantId, event.sessionId);
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  subscribe(tenantId: string, sessionId: string, handler: EventSubscriber): () => void {
    if (this.closed) {
      throw new KinetikError('EVENT_BUS_CLOSED', 'RedisEventBusAdapter is closed');
    }

    const channel = formatRedisEventChannel(this.channelPrefix, tenantId, sessionId);
    let listeners = this.subscribers.get(channel);
    const isFirstListener = !listeners;
    if (!listeners) {
      listeners = new Set<EventSubscriber>();
      this.subscribers.set(channel, listeners);
    }
    listeners.add(handler);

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
      current.delete(handler);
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
      return this.subscribers.get(channel)?.size ?? 0;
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

    const expectedChannel = formatRedisEventChannel(
      this.channelPrefix,
      parsed.tenantId,
      parsed.sessionId,
    );
    if (expectedChannel !== channel) {
      this.reportError({
        phase: 'deserialize',
        channel,
        error: new Error(
          `Channel mismatch: payload targets "${expectedChannel}" but arrived on "${channel}"`,
        ),
      });
      return;
    }

    for (const listener of Array.from(listeners)) {
      try {
        listener(deepCloneEvent(parsed));
      } catch (error) {
        this.reportError({ phase: 'dispatch', channel, error });
      }
    }
  }
}
