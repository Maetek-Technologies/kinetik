import type { CheckoutSession, ListSessionsOptions } from '@maetek/kinetik-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useKinetikClient } from './context';

export interface UseCheckoutSessionsOptions extends ListSessionsOptions {
  enabled?: boolean;
  pollIntervalMs?: number;
}

export interface UseCheckoutSessionsResult {
  sessions: CheckoutSession[];
  nextCursor: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function mergeSessionsById(
  existing: CheckoutSession[],
  incoming: CheckoutSession[],
): CheckoutSession[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Lists tenant-scoped checkout sessions with optional state/status/actor/date filters, stable sorting,
 * cursor pagination (`loadMore`), and polling.
 */
export function useCheckoutSessions(
  options: UseCheckoutSessionsOptions = {},
): UseCheckoutSessionsResult {
  const {
    state,
    states,
    status,
    customerId,
    operatorId,
    productId,
    hasPendingTransition,
    paymentStatus,
    createdAfter,
    createdBefore,
    updatedAfter,
    updatedBefore,
    sortBy,
    limit,
    cursor,
    enabled = true,
    pollIntervalMs,
  } = options;
  const client = useKinetikClient();
  const [sessions, setSessions] = useState<CheckoutSession[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);

  const requestGenRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  const statesKey = states !== undefined ? JSON.stringify(states) : undefined;
  const stableStates = useMemo(
    () => (statesKey !== undefined ? (JSON.parse(statesKey) as string[]) : undefined),
    [statesKey],
  );

  const baseParams = useMemo<Omit<ListSessionsOptions, 'cursor'>>(
    () => ({
      state,
      states: stableStates,
      status,
      customerId,
      operatorId,
      productId,
      hasPendingTransition,
      paymentStatus,
      createdAfter,
      createdBefore,
      updatedAfter,
      updatedBefore,
      sortBy,
      limit,
    }),
    [
      createdAfter,
      createdBefore,
      customerId,
      hasPendingTransition,
      limit,
      operatorId,
      paymentStatus,
      productId,
      sortBy,
      stableStates,
      state,
      status,
      updatedAfter,
      updatedBefore,
    ],
  );

  const fetchSessions = useCallback(
    async (signal?: AbortSignal) => {
      if (!enabled) {
        setIsLoading(false);
        return;
      }

      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadMoreInFlightRef.current = false;
      setIsLoadingMore(false);

      const gen = requestGenRef.current + 1;
      requestGenRef.current = gen;
      setError(null);
      try {
        const res = await client.listSessions({ ...baseParams, cursor }, { signal });
        if (!signal?.aborted && requestGenRef.current === gen) {
          setSessions(res.sessions);
          setNextCursor(res.nextCursor ?? null);
        }
      } catch (err) {
        if (!signal?.aborted && requestGenRef.current === gen && !isAbortError(err)) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (!signal?.aborted && requestGenRef.current === gen) {
          setIsLoading(false);
        }
      }
    },
    [baseParams, client, cursor, enabled],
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
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadMoreInFlightRef.current = false;
      if (timer !== undefined) {
        clearInterval(timer);
      }
    };
  }, [enabled, fetchSessions, pollIntervalMs]);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    await fetchSessions();
  }, [fetchSessions]);

  const loadMore = useCallback(async () => {
    if (!enabled || nextCursor === null || loadMoreInFlightRef.current) {
      return;
    }

    const gen = requestGenRef.current;
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    loadMoreInFlightRef.current = true;
    setIsLoadingMore(true);
    setError(null);

    try {
      const res = await client.listSessions(
        { ...baseParams, cursor: nextCursor },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && requestGenRef.current === gen) {
        setSessions((prev) => mergeSessionsById(prev, res.sessions));
        setNextCursor(res.nextCursor ?? null);
      }
    } catch (err) {
      if (!controller.signal.aborted && requestGenRef.current === gen && !isAbortError(err)) {
        setError(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      if (requestGenRef.current === gen) {
        loadMoreInFlightRef.current = false;
        loadMoreAbortRef.current = null;
        setIsLoadingMore(false);
      }
    }
  }, [baseParams, client, enabled, nextCursor]);

  return {
    sessions,
    nextCursor,
    hasMore: nextCursor !== null,
    isLoading,
    isLoadingMore,
    error,
    refresh,
    loadMore,
  };
}
