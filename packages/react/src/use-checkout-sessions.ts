import type { CheckoutSession, ListSessionsOptions } from '@maetek/kinetik-core';
import { useCallback, useEffect, useState } from 'react';
import { useKinetikClient } from './context';

export interface UseCheckoutSessionsOptions extends ListSessionsOptions {
  enabled?: boolean;
  pollIntervalMs?: number;
}

export interface UseCheckoutSessionsResult {
  sessions: CheckoutSession[];
  isLoading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Lists tenant-scoped checkout sessions with optional state/status/actor filters and polling.
 * Ideal for operator dispatch queues and customer trip history views.
 */
export function useCheckoutSessions(
  options: UseCheckoutSessionsOptions = {},
): UseCheckoutSessionsResult {
  const { state, status, customerId, operatorId, limit, enabled = true, pollIntervalMs } = options;
  const client = useKinetikClient();
  const [sessions, setSessions] = useState<CheckoutSession[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<Error | null>(null);

  const fetchSessions = useCallback(
    async (signal?: AbortSignal) => {
      if (!enabled) {
        setIsLoading(false);
        return;
      }

      setError(null);
      try {
        const res = await client.listSessions(
          { state, status, customerId, operatorId, limit },
          { signal },
        );
        if (!signal?.aborted) {
          setSessions(res.sessions);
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
    [client, customerId, enabled, limit, operatorId, state, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(enabled);
    void fetchSessions(controller.signal);

    let timer: ReturnType<typeof setInterval> | undefined;
    if (enabled && pollIntervalMs !== undefined && pollIntervalMs > 0) {
      timer = setInterval(() => {
        void fetchSessions(controller.signal);
      }, pollIntervalMs);
    }

    return () => {
      controller.abort();
      if (timer !== undefined) {
        clearInterval(timer);
      }
    };
  }, [enabled, fetchSessions, pollIntervalMs]);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    await fetchSessions();
  }, [fetchSessions]);

  return { sessions, isLoading, error, refresh };
}
