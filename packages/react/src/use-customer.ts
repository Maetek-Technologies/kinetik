import type { UpdateCustomerMeRequest } from '@maetek/kinetik-client';
import type { Customer } from '@maetek/kinetik-core';
import { useCallback, useEffect, useState } from 'react';
import { useKinetikClient } from './context';

export interface UseCustomerOptions {
  enabled?: boolean;
}

export interface UseCustomerResult {
  customer: Customer | null;
  isLoading: boolean;
  isUpdating: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  updateProfile: (input: UpdateCustomerMeRequest) => Promise<Customer>;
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
 * Fetches and updates the authenticated customer's profile and saved addresses.
 */
export function useCustomer(options: UseCustomerOptions = {}): UseCustomerResult {
  const { enabled = true } = options;
  const client = useKinetikClient();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const [isUpdating, setIsUpdating] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);

  const fetchCustomer = useCallback(
    async (signal?: AbortSignal) => {
      if (!enabled) {
        setIsLoading(false);
        return;
      }
      setError(null);
      try {
        const res = await client.getMe({ signal });
        if (!signal?.aborted) {
          setCustomer(res.customer);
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
    [client, enabled],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(enabled);
    void fetchCustomer(controller.signal);
    return () => {
      controller.abort();
    };
  }, [enabled, fetchCustomer]);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    await fetchCustomer();
  }, [fetchCustomer]);

  const updateProfile = useCallback(
    async (input: UpdateCustomerMeRequest): Promise<Customer> => {
      setIsUpdating(true);
      setError(null);
      try {
        const res = await client.updateMe(input);
        setCustomer(res.customer);
        return res.customer;
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error(String(err));
        setError(normalized);
        throw normalized;
      } finally {
        setIsUpdating(false);
      }
    },
    [client],
  );

  return { customer, isLoading, isUpdating, error, refresh, updateProfile };
}
