import type {
  DispatchEventResponse,
  RequestOptions,
  StreamConnectionState,
} from '@maetek/kinetik-client';
import type {
  CheckoutSession,
  KinetixStreamEvent,
  UiStep,
  WorkflowTransition,
} from '@maetek/kinetik-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useKinetixClient } from './context';

export interface UseCheckoutSessionOptions {
  stream?: boolean;
  onEvent?: (event: KinetixStreamEvent) => void;
}

export interface UseCheckoutSessionResult {
  session: CheckoutSession | null;
  currentStep: UiStep | null;
  availableTransitions: WorkflowTransition[];
  latestTelemetry: KinetixStreamEvent | null;
  streamEvents: KinetixStreamEvent[];
  connectionState: StreamConnectionState;
  isLoading: boolean;
  isTransitioning: boolean;
  error: Error | null;
  dispatchEvent: (
    event: string,
    payload?: Record<string, unknown>,
    options?: RequestOptions,
  ) => Promise<DispatchEventResponse>;
  refetch: () => Promise<void>;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

export function useCheckoutSession(
  sessionId: string | null | undefined,
  options: UseCheckoutSessionOptions = {},
): UseCheckoutSessionResult {
  const { stream = true, onEvent } = options;
  const client = useKinetixClient();
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [currentStep, setCurrentStep] = useState<UiStep | null>(null);
  const [availableTransitions, setAvailableTransitions] = useState<WorkflowTransition[]>([]);
  const [latestTelemetry, setLatestTelemetry] = useState<KinetixStreamEvent | null>(null);
  const [streamEvents, setStreamEvents] = useState<KinetixStreamEvent[]>([]);
  const [connectionState, setConnectionState] = useState<StreamConnectionState>('closed');
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(sessionId));
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);

  const loadSession = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionId) {
        setSession(null);
        setCurrentStep(null);
        setAvailableTransitions([]);
        setLatestTelemetry(null);
        setStreamEvents([]);
        setError(null);
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const res = await client.getSession(sessionId, { signal });
        if (!signal?.aborted) {
          setSession(res.session);
          setCurrentStep(res.currentStep);
          setAvailableTransitions(res.availableTransitions);
        }
      } catch (err) {
        if (!signal?.aborted && !isAbortError(err)) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [client, sessionId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSession(controller.signal);

    if (!sessionId || !stream) {
      setConnectionState('closed');
      return () => {
        controller.abort();
      };
    }

    const subscription = client.subscribeSession(sessionId, {
      signal: controller.signal,
      onStateChange: (state) => {
        setConnectionState(state);
      },
      onEvent: (event) => {
        setStreamEvents((prev) => [...prev, event]);
        if (event.type === 'session.snapshot' && event.data.session) {
          setSession(event.data.session as CheckoutSession);
        } else if (event.type === 'session.telemetry') {
          setLatestTelemetry(event);
        } else if (event.type === 'session.transitioned') {
          void loadSession(controller.signal);
        }
        onEventRef.current?.(event);
      },
      onError: (err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      },
    });

    return () => {
      subscription.close();
      controller.abort();
    };
  }, [client, sessionId, stream, loadSession]);

  const dispatchEvent = useCallback(
    async (
      event: string,
      payload?: Record<string, unknown>,
      reqOptions?: RequestOptions,
    ): Promise<DispatchEventResponse> => {
      if (!sessionId) {
        throw new Error('Cannot dispatch event without an active sessionId.');
      }

      setIsTransitioning(true);
      setError(null);

      try {
        const res = await client.dispatchEvent(sessionId, { event, payload }, reqOptions);
        setSession(res.session);
        setCurrentStep(res.currentStep);
        setAvailableTransitions(res.availableTransitions);
        return res;
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error(String(err));
        setError(normalized);
        throw normalized;
      } finally {
        setIsTransitioning(false);
      }
    },
    [client, sessionId],
  );

  const refetch = useCallback(async () => {
    await loadSession();
  }, [loadSession]);

  return {
    session,
    currentStep,
    availableTransitions,
    latestTelemetry,
    streamEvents,
    connectionState,
    isLoading,
    isTransitioning,
    error,
    dispatchEvent,
    refetch,
  };
}
