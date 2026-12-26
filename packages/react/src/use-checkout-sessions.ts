import type {
  CheckoutSession,
  ListSessionsOptions,
  SessionMetadataValue,
} from '@maetek/kinetik-core';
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

function stableRecordKey(record?: Record<string, SessionMetadataValue>): string | undefined {
  if (record === undefined) {
    return undefined;
  }
  const sorted = Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, record[key]]),
  );
  return JSON.stringify(sorted);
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
    metadata,
    excludeMetadata,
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
  const isLoadingRef = useRef<boolean>(enabled);
  const pageFetchInFlightRef = useRef<boolean>(false);
  const loadMoreInFlightRef = useRef(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  const statesKey = states !== undefined ? JSON.stringify(states) : undefined;
  const stableStates = useMemo(
    () => (statesKey !== undefined ? (JSON.parse(statesKey) as string[]) : undefined),
    [statesKey],
  );

  const metadataKey = stableRecordKey(metadata);
  const stableMetadata = useMemo(
    () =>
      metadataKey !== undefined
        ? (JSON.parse(metadataKey) as Record<string, SessionMetadataValue>)
        : undefined,
    [metadataKey],
  );

  const excludeMetadataKey = stableRecordKey(excludeMetadata);
  const stableExcludeMetadata = useMemo(
    () =>
      excludeMetadataKey !== undefined
        ? (JSON.parse(excludeMetadataKey) as Record<string, SessionMetadataValue>)
        : undefined,
    [excludeMetadataKey],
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
      metadata: stableMetadata,
      excludeMetadata: stableExcludeMetadata,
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
      stableExcludeMetadata,
      stableMetadata,
      stableStates,
      state,
      status,
      updatedAfter,
      updatedBefore,
    ],
  );

  const paramsKey = useMemo(() => JSON.stringify({ ...baseParams, cursor }), [baseParams, cursor]);
  const activeParamsKeyRef = useRef<string>(paramsKey);

  const fetchSessions = useCallback(
    async (signal?: AbortSignal, fetchOptions?: { isPoll?: boolean }) => {
      if (!enabled) {
        isLoadingRef.current = false;
        pageFetchInFlightRef.current = false;
        setNextCursor(null);
        setIsLoading(false);
        return;
      }

      const isPoll = fetchOptions?.isPoll === true;
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadMoreInFlightRef.current = false;
      setIsLoadingMore(false);

      const gen = requestGenRef.current + 1;
      requestGenRef.current = gen;
      pageFetchInFlightRef.current = true;
      if (!isPoll) {
        isLoadingRef.current = true;
        activeParamsKeyRef.current = paramsKey;
        setIsLoading(true);
        setNextCursor(null);
      }
      setError(null);
      try {
        const res = await client.listSessions({ ...baseParams, cursor }, { signal });
        if (!signal?.aborted && requestGenRef.current === gen) {
          activeParamsKeyRef.current = paramsKey;
          setSessions(res.sessions);
          setNextCursor(res.nextCursor ?? null);
        }
      } catch (err) {
        if (!signal?.aborted && requestGenRef.current === gen && !isAbortError(err)) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (!signal?.aborted && requestGenRef.current === gen) {
          pageFetchInFlightRef.current = false;
          isLoadingRef.current = false;
          setIsLoading(false);
        }
      }
    },
    [baseParams, client, cursor, enabled, paramsKey],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchSessions(controller.signal);

    let timer: ReturnType<typeof setInterval> | undefined;
    if (enabled && pollIntervalMs !== undefined && pollIntervalMs > 0) {
      timer = setInterval(() => {
        void fetchSessions(controller.signal, { isPoll: true });
      }, pollIntervalMs);
    }

    return () => {
      controller.abort();
      pageFetchInFlightRef.current = false;
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadMoreInFlightRef.current = false;
      if (timer !== undefined) {
        clearInterval(timer);
      }
    };
  }, [enabled, fetchSessions, pollIntervalMs]);

  const refresh = useCallback(async () => {
    await fetchSessions();
  }, [fetchSessions]);

  const loadMore = useCallback(async () => {
    if (
      !enabled ||
      nextCursor === null ||
      isLoadingRef.current ||
      pageFetchInFlightRef.current ||
      activeParamsKeyRef.current !== paramsKey ||
      loadMoreInFlightRef.current
    ) {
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
  }, [baseParams, client, enabled, nextCursor, paramsKey]);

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
