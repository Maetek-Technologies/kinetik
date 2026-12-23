import type { EventBusAdapter, EventSubscriber, KinetixStreamEvent } from '@maetek/kinetik-core';
import { deepClone } from './clone';

function channelKey(tenantId: string, sessionId: string): string {
  return `${tenantId}:${sessionId}`;
}

export class MemoryEventBusAdapter implements EventBusAdapter {
  private readonly subscribers = new Map<string, Set<EventSubscriber>>();
  private readonly events: KinetixStreamEvent[] = [];

  async publish(event: KinetixStreamEvent): Promise<void> {
    const cloned = deepClone(event);
    this.events.push(cloned);

    const listeners = this.subscribers.get(channelKey(cloned.tenantId, cloned.sessionId));
    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const listener of Array.from(listeners)) {
      try {
        listener(deepClone(cloned));
      } catch {
        // Isolate subscriber exceptions so one failing listener cannot break others.
      }
    }
  }

  subscribe(tenantId: string, sessionId: string, handler: EventSubscriber): () => void {
    const key = channelKey(tenantId, sessionId);
    let listeners = this.subscribers.get(key);
    if (!listeners) {
      listeners = new Set<EventSubscriber>();
      this.subscribers.set(key, listeners);
    }
    listeners.add(handler);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.subscribers.get(key);
      if (!current) {
        return;
      }
      current.delete(handler);
      if (current.size === 0) {
        this.subscribers.delete(key);
      }
    };
  }

  getPublishedEvents(tenantId?: string, sessionId?: string): KinetixStreamEvent[] {
    return this.events
      .filter((event) => {
        if (tenantId !== undefined && event.tenantId !== tenantId) {
          return false;
        }
        if (sessionId !== undefined && event.sessionId !== sessionId) {
          return false;
        }
        return true;
      })
      .map((event) => deepClone(event));
  }

  clear(): void {
    this.subscribers.clear();
    this.events.length = 0;
  }
}
