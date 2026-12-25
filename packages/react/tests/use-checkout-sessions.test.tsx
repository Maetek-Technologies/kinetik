import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutSession } from '@maetek/kinetik-core';
import { createKinetikServer } from '@maetek/kinetik-server';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { KinetikProvider, useCheckoutSessions } from '../src/index';

afterEach(() => {
  cleanup();
});

describe('useCheckoutSessions', () => {
  it('loads filtered sessions and refreshes after new sessions arrive', async () => {
    const storage = new MemoryStorageAdapter();
    const tenantId = 'tnt_hook_list';

    const seed = (id: string, currentState: string): CheckoutSession => ({
      id,
      tenantId,
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: 'prod_1',
      customerId: 'cust_1',
      operatorId: 'op_1',
      currentState,
      status: 'active',
      context: {},
      history: [],
      processedIdempotencyKeys: [],
      createdAt: '2026-12-23T12:00:00Z',
      updatedAt: '2026-12-23T12:01:00Z',
    });

    await storage.saveSession(tenantId, seed('s_1', 'PreAuthHold'));
    await storage.saveSession(tenantId, seed('s_2', 'DispatchMatch'));

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: {
        verifyRequest: () => ({ userId: 'op_1', role: 'operator', tenantId }),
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

    const { result } = renderHook(() => useCheckoutSessions({ state: 'PreAuthHold' }), { wrapper });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.sessions.map((s) => s.id)).toEqual(['s_1']);

    await storage.saveSession(tenantId, seed('s_3', 'PreAuthHold'));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.sessions.map((s) => s.id).sort()).toEqual(['s_1', 's_3']);
  });
});
