import { KinetixClientError } from '@maetek/kinetik-client';
import type {
  EligibilityRejection,
  EnvironmentContext,
  QuoteResult,
  StoredQuote,
} from '@maetek/kinetik-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useKinetixClient } from './context';

export interface UseQuoteOptions {
  enabled?: boolean;
  debounceMs?: number;
  quantity?: number;
  ruleSetId?: string;
  metrics?: Record<string, unknown>;
  promoCodes?: string[];
  environment?: Partial<EnvironmentContext>;
  ttlSeconds?: number;
}

export interface UseQuoteResult {
  quote: StoredQuote | null;
  breakdown: QuoteResult | null;
  rejections: EligibilityRejection[];
  isLoading: boolean;
  error: Error | null;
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

function extractRejections(error: unknown): EligibilityRejection[] {
  if (
    error instanceof KinetixClientError &&
    error.code === 'QUOTE_INELIGIBLE' &&
    Array.isArray(error.details?.rejections)
  ) {
    return error.details.rejections as EligibilityRejection[];
  }
  return [];
}

export function useQuote(
  productSlug: string | null | undefined,
  inputs: Record<string, unknown> | undefined,
  options: UseQuoteOptions = {},
): UseQuoteResult {
  const {
    enabled = true,
    debounceMs = 250,
    quantity,
    ruleSetId,
    metrics,
    promoCodes,
    environment,
    ttlSeconds,
  } = options;

  const client = useKinetixClient();
  const [quote, setQuote] = useState<StoredQuote | null>(null);
  const [rejections, setRejections] = useState<EligibilityRejection[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);

  // Serialize request payload so inline objects/arrays don't trigger redundant refetches.
  const requestKey = useMemo(
    () =>
      JSON.stringify({
        productSlug,
        ruleSetId,
        quantity,
        inputs: inputs ?? {},
        metrics,
        promoCodes,
        environment,
        ttlSeconds,
      }),
    [productSlug, ruleSetId, quantity, inputs, metrics, promoCodes, environment, ttlSeconds],
  );

  const activeControllerRef = useRef<AbortController | null>(null);

  const runFetch = useCallback(
    async (serialized: string) => {
      activeControllerRef.current?.abort();

      if (!productSlug || !enabled) {
        setQuote(null);
        setRejections([]);
        setError(null);
        setIsLoading(false);
        return;
      }

      const controller = new AbortController();
      activeControllerRef.current = controller;
      setIsLoading(true);
      setError(null);

      try {
        const parsed = JSON.parse(serialized) as {
          productSlug: string;
          ruleSetId?: string;
          quantity?: number;
          inputs: Record<string, unknown>;
          metrics?: Record<string, unknown>;
          promoCodes?: string[];
          environment?: Partial<EnvironmentContext>;
          ttlSeconds?: number;
        };

        const response = await client.createQuote(parsed, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setQuote(response.quote);
          setRejections([]);
        }
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err)) {
          const parsedRejections = extractRejections(err);
          setQuote(null);
          setRejections(parsedRejections);
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    },
    [client, productSlug, enabled],
  );

  useEffect(() => {
    if (!productSlug || !enabled) {
      setQuote(null);
      setRejections([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    const timer = setTimeout(() => {
      void runFetch(requestKey);
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      activeControllerRef.current?.abort();
    };
  }, [productSlug, enabled, debounceMs, requestKey, runFetch]);

  const refetch = useCallback(async () => {
    await runFetch(requestKey);
  }, [runFetch, requestKey]);

  return {
    quote,
    breakdown: quote?.result ?? null,
    rejections,
    isLoading,
    error,
    refetch,
  };
}
