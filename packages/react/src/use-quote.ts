import { KinetikClientError } from '@maetek/kinetik-client';
import type {
  EligibilityRejection,
  EnvironmentContext,
  QuoteResult,
  StoredQuote,
} from '@maetek/kinetik-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useKinetikContext } from './context';

export interface UseQuoteOptions {
  enabled?: boolean;
  estimateOnly?: boolean;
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
    error instanceof KinetikClientError &&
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
    estimateOnly = false,
    debounceMs = 250,
    quantity,
    ruleSetId,
    metrics,
    promoCodes,
    environment,
    ttlSeconds,
  } = options;

  const { client, tenantId } = useKinetikContext();
  const [quote, setQuote] = useState<StoredQuote | null>(null);
  const [estimateBreakdown, setEstimateBreakdown] = useState<QuoteResult | null>(null);
  const [rejections, setRejections] = useState<EligibilityRejection[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);
  const [settledKey, setSettledKey] = useState<string | null>(null);

  // Serialize request payload so inline objects/arrays don't trigger redundant refetches.
  const requestKey = useMemo(
    () =>
      JSON.stringify({
        estimateOnly,
        tenantId,
        productSlug,
        ruleSetId,
        quantity,
        inputs: inputs ?? {},
        metrics,
        promoCodes,
        environment,
        ttlSeconds,
      }),
    [
      estimateOnly,
      tenantId,
      productSlug,
      ruleSetId,
      quantity,
      inputs,
      metrics,
      promoCodes,
      environment,
      ttlSeconds,
    ],
  );

  const activeControllerRef = useRef<AbortController | null>(null);

  const runFetch = useCallback(
    async (serialized: string) => {
      activeControllerRef.current?.abort();

      if (!productSlug || !enabled) {
        setQuote(null);
        setEstimateBreakdown(null);
        setRejections([]);
        setError(null);
        setSettledKey(null);
        setIsLoading(false);
        return;
      }

      const controller = new AbortController();
      activeControllerRef.current = controller;
      setIsLoading(true);
      setError(null);

      try {
        const parsed = JSON.parse(serialized) as {
          estimateOnly: boolean;
          tenantId?: string;
          productSlug: string;
          ruleSetId?: string;
          quantity?: number;
          inputs: Record<string, unknown>;
          metrics?: Record<string, unknown>;
          promoCodes?: string[];
          environment?: Partial<EnvironmentContext>;
          ttlSeconds?: number;
        };

        const { estimateOnly: isEstimateOnly, tenantId: ctxTenantId, ...quotePayload } = parsed;

        if (isEstimateOnly) {
          const { ttlSeconds: _ttlSeconds, ...estimateInput } = quotePayload;
          const response = await client.estimateQuote(estimateInput, {
            signal: controller.signal,
            ...(ctxTenantId ? { headers: { 'X-Kinetik-Tenant': ctxTenantId } } : {}),
          });
          if (!controller.signal.aborted) {
            setQuote(null);
            setEstimateBreakdown(response.estimate);
            setRejections([]);
            setSettledKey(serialized);
          }
        } else {
          const response = await client.createQuote(quotePayload, { signal: controller.signal });
          if (!controller.signal.aborted) {
            setQuote(response.quote);
            setEstimateBreakdown(null);
            setRejections([]);
            setSettledKey(serialized);
          }
        }
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err)) {
          const parsedRejections = extractRejections(err);
          setQuote(null);
          setEstimateBreakdown(null);
          setRejections(parsedRejections);
          setError(err instanceof Error ? err : new Error(String(err)));
          setSettledKey(serialized);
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
      setEstimateBreakdown(null);
      setRejections([]);
      setError(null);
      setSettledKey(null);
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

  const isPendingKey = Boolean(productSlug && enabled && settledKey !== requestKey);

  return {
    quote: estimateOnly || isPendingKey ? null : quote,
    breakdown: isPendingKey ? null : estimateOnly ? estimateBreakdown : (quote?.result ?? null),
    rejections: isPendingKey ? [] : rejections,
    isLoading: isLoading || isPendingKey,
    error: isPendingKey ? null : error,
    refetch,
  };
}
