import {
  type DispatchEventResponse,
  type GetSessionResponse,
  KinetikClientError,
  type PendingPayment,
  type RequestOptions,
  type StreamConnectionState,
} from '@maetek/kinetik-client';
import type {
  CheckoutSession,
  KinetikStreamEvent,
  UiStep,
  WorkflowTransition,
} from '@maetek/kinetik-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useKinetikClient } from './context';

export interface UseCheckoutSessionOptions {
  stream?: boolean;
  onEvent?: (event: KinetikStreamEvent) => void;
}

export interface UseCheckoutSessionResult {
  session: CheckoutSession | null;
  currentStep: UiStep | null;
  availableTransitions: WorkflowTransition[];
  /** Set while a payment waits for the customer to authenticate. */
  pendingPayment: PendingPayment | null;
  latestTelemetry: KinetikStreamEvent | null;
  streamEvents: KinetikStreamEvent[];
  connectionState: StreamConnectionState;
  isLoading: boolean;
  isTransitioning: boolean;
  error: Error | null;
  dispatchEvent: (
    event: string,
    payload?: Record<string, unknown>,
    options?: RequestOptions,
  ) => Promise<DispatchEventResponse>;
  /** Finishes the pending payment once the payment provider's SDK has returned. */
  confirmPayment: (options?: RequestOptions) => Promise<GetSessionResponse>;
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
  const client = useKinetikClient();
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [currentStep, setCurrentStep] = useState<UiStep | null>(null);
  const [availableTransitions, setAvailableTransitions] = useState<WorkflowTransition[]>([]);
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null);
  const [latestTelemetry, setLatestTelemetry] = useState<KinetikStreamEvent | null>(null);
  const [streamEvents, setStreamEvents] = useState<KinetikStreamEvent[]>([]);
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
        setPendingPayment(null);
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
          setPendingPayment(res.pendingPayment);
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
        } else if (
          event.type === 'session.transitioned' ||
          (event.type === 'payment.updated' &&
            (event.data.status === 'requires_action' || event.data.status === 'failed'))
        ) {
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
        setPendingPayment(null);
        return res;
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error(String(err));
        await loadSession();
        if (
          !(normalized instanceof KinetikClientError) ||
          normalized.code !== 'PAYMENT_ACTION_REQUIRED'
        ) {
          setError(normalized);
        }
        throw normalized;
      } finally {
        setIsTransitioning(false);
      }
    },
    [client, sessionId, loadSession],
  );

  const confirmPayment = useCallback(
    async (reqOptions?: RequestOptions): Promise<GetSessionResponse> => {
      if (!sessionId) {
        throw new Error('Cannot confirm a payment without an active sessionId.');
      }

      setIsTransitioning(true);
      setError(null);

      try {
        const res = await client.confirmPayment(sessionId, reqOptions);
        setSession(res.session);
        setCurrentStep(res.currentStep);
        setAvailableTransitions(res.availableTransitions);
        setPendingPayment(res.pendingPayment);
        return res;
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error(String(err));
        await loadSession();
        setError(normalized);
        throw normalized;
      } finally {
        setIsTransitioning(false);
      }
    },
    [client, sessionId, loadSession],
  );

  const refetch = useCallback(async () => {
    await loadSession();
  }, [loadSession]);

  return {
    session,
    currentStep,
    availableTransitions,
    pendingPayment,
    latestTelemetry,
    streamEvents,
    connectionState,
    isLoading,
    isTransitioning,
    error,
    dispatchEvent,
    confirmPayment,
    refetch,
  };
}
