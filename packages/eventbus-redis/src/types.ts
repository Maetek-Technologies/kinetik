export type RedisMessageListener = (channel: string, message: string) => void;

export type RedisStreamEntry = [id: string, fields: string[]];

export interface RedisPublisherLike {
  publish(channel: string, message: string): Promise<number | unknown>;
  /** Optional Redis Streams command used to persist tenant events for `Last-Event-ID` replay. */
  xadd?(key: string, ...args: Array<string | number>): Promise<string | null | unknown>;
  /** Optional Redis Streams command used to replay tenant events after `Last-Event-ID`. */
  xrange?(
    key: string,
    start: string,
    end: string,
    ...args: Array<string | number>
  ): Promise<RedisStreamEntry[]>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

/**
 * Minimal subscriber interface matching `ioredis` out of the box.
 * For `node-redis` v4/v5 callback-style subscribers, wrap with `createNodeRedisSubscriberAdapter`.
 */
export interface RedisSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: RedisMessageListener): unknown;
  off?(event: 'message', listener: RedisMessageListener): unknown;
  removeListener?(event: 'message', listener: RedisMessageListener): unknown;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

/** Minimal subscriber interface matching `redis` (`node-redis` v4/v5). */
export interface NodeRedisSubscriberLike {
  subscribe(
    channel: string,
    listener: (message: string, channel: string) => void,
  ): Promise<unknown>;
  unsubscribe(
    channel: string,
    listener?: (message: string, channel: string) => void,
  ): Promise<unknown>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

export interface RedisEventBusErrorContext {
  phase: 'subscribe' | 'unsubscribe' | 'deserialize' | 'dispatch';
  channel: string;
  error: unknown;
}

export interface RedisEventBusAdapterConfig {
  /** Dedicated Redis connection used for `PUBLISH` (and optional `XADD`/`XRANGE` replay). */
  publisher: RedisPublisherLike;
  /** Dedicated Redis connection used for `SUBSCRIBE` / `UNSUBSCRIBE`. */
  subscriber: RedisSubscriberLike;
  /** Channel prefix for tenant/session event channels. Default: `'kinetik:events'`. */
  channelPrefix?: string;
  /** Maximum number of events retained per tenant Redis Stream when `xadd`/`xrange` exist. Default: `2000`. */
  maxStreamLength?: number;
  /** When `true`, `close()` also calls `quit()` (or `disconnect()`) on both clients. Default: `false`. */
  closeClientsOnClose?: boolean;
  /** Optional error hook for async subscription failures, malformed messages, or throwing listeners. */
  onError?: (context: RedisEventBusErrorContext) => void;
}
