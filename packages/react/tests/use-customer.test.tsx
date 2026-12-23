import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import { createKinetikServer } from '@maetek/kinetik-server';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { KinetikProvider, useCustomer } from '../src/index';

afterEach(() => {
  cleanup();
});

describe('useCustomer', () => {
  it('loads the customer profile and persists saved address updates', async () => {
    const storage = new MemoryStorageAdapter();
    const tenantId = 'tnt_hook_customer';

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      now: () => '2026-12-23T12:00:00Z',
      auth: {
        verifyRequest: () => ({ userId: 'cust_hook_1', role: 'customer', tenantId }),
      },
    });

    const inProcessFetch: FetchLike = async (input, init) => {
      const { signal: _signal, ...rest } = init ?? {};
      return server.fetch(new Request(input, rest));
    };

    const client = createKinetikClient({
      baseUrl: 'http://local',
      tenantId,
      fetch: inProcessFetch,
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={client} tenantId={tenantId}>
        {children}
      </KinetikProvider>
    );

    const { result } = renderHook(() => useCustomer(), { wrapper });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.customer?.id).toBe('cust_hook_1');

    await act(async () => {
      await result.current.updateProfile({
        profile: { displayName: 'Jordan Park', email: 'jordan@example.com' },
        savedAddresses: [
          { id: 'addr_work', label: 'Work', coordinates: { lat: 37.7897, lng: -122.4014 } },
        ],
      });
    });

    expect(result.current.customer?.profile.displayName).toBe('Jordan Park');
    expect(result.current.customer?.savedAddresses[0]?.label).toBe('Work');
  });
});
