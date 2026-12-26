import type { StreamConnectionState, StreamTenantEventsOptions } from '@maetek/kinetik-client';
import type { KinetikStreamEvent, KinetikStreamEventType } from '@maetek/kinetik-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useKinetikClient } from './context';

export interface UseEventStreamOptions {
  enabled?: boolean;
  types?: readonly KinetikStreamEventType[];
  lastEventId?: string;
  idleTimeoutMs?: number;
  onEvent?: (event: KinetikStreamEvent) => void;
  onError?: (error: Error) => void;
}

export interface UseEventStreamResult {
  connectionState: StreamConnectionState;
  latestEvent: KinetikStreamEvent | null;
  error: Error | null;
  reconnect: () => void;
}

function useEventStream(
  kind: 'operator' | 'tenant',
  options: UseEventStreamOptions = {},
): UseEventStreamResult {
  const { enabled = true, types, lastEventId, idleTimeoutMs, onEvent, onError } = options;
  const client = useKinetikClient();

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [connectionState, setConnectionState] = useState<StreamConnectionState>('closed');
  const [latestEvent, setLatestEvent] = useState<KinetikStreamEvent | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const typesKey = types ? [...types].join(',') : '';

  useEffect(() => {
    void reconnectSeq;

    if (!enabled) {
      setConnectionState('closed');
      return;
    }

    const controller = new AbortController();
    let streamError = false;
    setError(null);

    const stableTypes = typesKey ? (typesKey.split(',') as KinetikStreamEventType[]) : undefined;

    const streamOptions: StreamTenantEventsOptions = {
      signal: controller.signal,
      ...(stableTypes ? { types: stableTypes } : {}),
      ...(lastEventId !== undefined ? { lastEventId } : {}),
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      onStateChange: (state) => {
        if (controller.signal.aborted) {
          return;
        }
        setConnectionState(state);
        if (state === 'open' && streamError) {
          streamError = false;
          setError(null);
        }
      },
      onEvent: (event) => {
        if (controller.signal.aborted) {
          return;
        }
        setLatestEvent(event);
        onEventRef.current?.(event);
      },
      onError: (err) => {
        if (controller.signal.aborted) {
          return;
        }
        streamError = true;
        const normalized = err instanceof Error ? err : new Error(String(err));
        setError(normalized);
        onErrorRef.current?.(normalized);
      },
    };

    const subscription =
      kind === 'operator'
        ? client.subscribeOperatorEvents(streamOptions)
        : client.subscribeTenantEvents(streamOptions);

    return () => {
      subscription.close();
      controller.abort();
    };
  }, [client, enabled, idleTimeoutMs, kind, lastEventId, reconnectSeq, typesKey]);

  const reconnect = useCallback(() => {
    setReconnectSeq((prev) => prev + 1);
  }, []);

  return {
    connectionState,
    latestEvent,
    error,
    reconnect,
  };
}

/**
 * Subscribes to the isolated operator SSE event stream (`GET /v1/operator/events/stream`).
 */
export function useOperatorEvents(options?: UseEventStreamOptions): UseEventStreamResult {
  return useEventStream('operator', options);
}

/**
 * Subscribes to the tenant-wide admin SSE event stream (`GET /v1/admin/events/stream`).
 */
export function useTenantEvents(options?: UseEventStreamOptions): UseEventStreamResult {
  return useEventStream('tenant', options);
}
