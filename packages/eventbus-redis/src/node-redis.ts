import type { NodeRedisSubscriberLike, RedisMessageListener, RedisSubscriberLike } from './types';

/**
 * Wraps a callback-style `node-redis` (v4/v5) subscriber client so it satisfies
 * `RedisSubscriberLike` for use with `RedisEventBusAdapter`.
 */
export function createNodeRedisSubscriberAdapter(
  client: NodeRedisSubscriberLike,
): RedisSubscriberLike {
  const messageListeners = new Set<RedisMessageListener>();
  const channelCallbacks = new Map<string, (message: string, channel: string) => void>();

  const quitFn = client.quit?.bind(client);
  const disconnectFn = client.disconnect?.bind(client);

  return {
    async subscribe(channel: string): Promise<void> {
      if (channelCallbacks.has(channel)) {
        return;
      }
      const callback = (message: string, receivedChannel: string) => {
        for (const listener of Array.from(messageListeners)) {
          listener(receivedChannel, message);
        }
      };
      channelCallbacks.set(channel, callback);
      try {
        await client.subscribe(channel, callback);
      } catch (error) {
        channelCallbacks.delete(channel);
        throw error;
      }
    },

    async unsubscribe(channel: string): Promise<void> {
      const callback = channelCallbacks.get(channel);
      if (!callback) {
        return;
      }
      channelCallbacks.delete(channel);
      await client.unsubscribe(channel, callback);
    },

    on(event: 'message', listener: RedisMessageListener): void {
      if (event === 'message') {
        messageListeners.add(listener);
      }
    },

    off(event: 'message', listener: RedisMessageListener): void {
      if (event === 'message') {
        messageListeners.delete(listener);
      }
    },

    removeListener(event: 'message', listener: RedisMessageListener): void {
      if (event === 'message') {
        messageListeners.delete(listener);
      }
    },

    quit: quitFn,
    disconnect: disconnectFn,
  };
}
