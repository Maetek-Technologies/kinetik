import type {
  EventBusAdapter,
  EventSubscriber,
  KinetikStreamEvent,
  ListTenantEventsAfterOptions,
  ListTenantEventsAfterResult,
} from '@maetek/kinetik-core';
import { deepClone } from './clone';

const DEFAULT_MAX_RETAINED_EVENTS = 2000;

export interface MemoryEventBusAdapterOptions {
  /** Maximum number of events retained per tenant for replay. Default: `2000`. */
  maxRetainedEvents?: number;
}

function channelKey(tenantId: string, sessionId: string): string {
  return `${encodeURIComponent(tenantId)}:${encodeURIComponent(sessionId)}`;
}

export class MemoryEventBusAdapter implements EventBusAdapter {
  private readonly maxRetainedEvents: number;
  private readonly subscribers = new Map<string, Set<EventSubscriber>>();
  private readonly tenantSubscribers = new Map<string, Set<EventSubscriber>>();
  private readonly tenantEvents = new Map<string, KinetikStreamEvent[]>();

  constructor(options: MemoryEventBusAdapterOptions = {}) {
    const maxRetainedEvents = options.maxRetainedEvents ?? DEFAULT_MAX_RETAINED_EVENTS;
    if (!Number.isInteger(maxRetainedEvents) || maxRetainedEvents < 0) {
      throw new RangeError('maxRetainedEvents must be a non-negative integer');
    }
    this.maxRetainedEvents = maxRetainedEvents;
  }

  async publish(event: KinetikStreamEvent): Promise<void> {
    const cloned = deepClone(event);
    if (this.maxRetainedEvents > 0) {
      let bucket = this.tenantEvents.get(cloned.tenantId);
      if (!bucket) {
        bucket = [];
        this.tenantEvents.set(cloned.tenantId, bucket);
      }
      bucket.push(cloned);
      if (bucket.length > this.maxRetainedEvents) {
        bucket.splice(0, bucket.length - this.maxRetainedEvents);
      }
    }

    const listeners = this.subscribers.get(channelKey(cloned.tenantId, cloned.sessionId));
    if (listeners && listeners.size > 0) {
      for (const listener of Array.from(listeners)) {
        try {
          listener(deepClone(cloned));
        } catch {
          // Isolate subscriber exceptions so one failing listener cannot break others.
        }
      }
    }

    const tenantListeners = this.tenantSubscribers.get(cloned.tenantId);
    if (tenantListeners && tenantListeners.size > 0) {
      for (const listener of Array.from(tenantListeners)) {
        try {
          listener(deepClone(cloned));
        } catch {
          // Isolate subscriber exceptions so one failing listener cannot break others.
        }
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

  subscribeTenant(tenantId: string, handler: EventSubscriber): () => void {
    let listeners = this.tenantSubscribers.get(tenantId);
    if (!listeners) {
      listeners = new Set<EventSubscriber>();
      this.tenantSubscribers.set(tenantId, listeners);
    }
    listeners.add(handler);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.tenantSubscribers.get(tenantId);
      if (!current) {
        return;
      }
      current.delete(handler);
      if (current.size === 0) {
        this.tenantSubscribers.delete(tenantId);
      }
    };
  }

  async listTenantEventsAfter(
    tenantId: string,
    lastEventId: string,
    options?: ListTenantEventsAfterOptions,
  ): Promise<ListTenantEventsAfterResult> {
    if (this.maxRetainedEvents === 0) {
      return { events: [], truncated: true };
    }
    const bucket = this.tenantEvents.get(tenantId);
    if (!bucket || bucket.length === 0) {
      return { events: [], truncated: true };
    }

    let anchorIndex = -1;
    for (let i = bucket.length - 1; i >= 0; i -= 1) {
      if (bucket[i]?.id === lastEventId) {
        anchorIndex = i;
        break;
      }
    }
    if (anchorIndex === -1) {
      return { events: [], truncated: true };
    }

    const after = bucket.slice(anchorIndex + 1);
    if (options?.limit !== undefined) {
      const limit = Math.max(0, Math.floor(options.limit));
      if (after.length > limit) {
        return {
          events: after.slice(0, limit).map((event) => deepClone(event)),
          truncated: true,
        };
      }
    }
    return {
      events: after.map((event) => deepClone(event)),
      truncated: false,
    };
  }

  getPublishedEvents(tenantId?: string, sessionId?: string): KinetikStreamEvent[] {
    const source =
      tenantId !== undefined
        ? (this.tenantEvents.get(tenantId) ?? [])
        : Array.from(this.tenantEvents.values()).flat();
    return source
      .filter((event) => sessionId === undefined || event.sessionId === sessionId)
      .map((event) => deepClone(event));
  }

  clear(): void {
    this.subscribers.clear();
    this.tenantSubscribers.clear();
    this.tenantEvents.clear();
  }
}
