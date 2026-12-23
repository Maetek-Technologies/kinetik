import type { CatalogProductResponse } from '@maetek/kinetik-client';
import type { CheckoutWorkflow, Product } from '@maetek/kinetik-core';
import { useCallback, useEffect, useState } from 'react';
import { useKinetixClient } from './context';

export interface UseProductOptions {
  enabled?: boolean;
}

export interface UseProductResult {
  product: Product | null;
  workflow: CheckoutWorkflow | null;
  data: CatalogProductResponse | null;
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

export function useProduct(
  slug: string | null | undefined,
  options: UseProductOptions = {},
): UseProductResult {
  const { enabled = true } = options;
  const client = useKinetixClient();
  const [data, setData] = useState<CatalogProductResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(slug && enabled));
  const [error, setError] = useState<Error | null>(null);

  const fetchProduct = useCallback(
    async (signal?: AbortSignal) => {
      if (!slug || !enabled) {
        setData(null);
        setIsLoading(false);
        setError(null);
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const result = await client.getProduct(slug, { signal });
        if (!signal?.aborted) {
          setData(result);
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
    [client, slug, enabled],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchProduct(controller.signal);
    return () => {
      controller.abort();
    };
  }, [fetchProduct]);

  const refetch = useCallback(async () => {
    await fetchProduct();
  }, [fetchProduct]);

  return {
    product: data?.product ?? null,
    workflow: data?.workflow ?? null,
    data,
    isLoading,
    error,
    refetch,
  };
}
