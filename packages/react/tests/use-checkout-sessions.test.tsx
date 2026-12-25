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

  it('forwards cursor, sortBy, and reporting filters, appends pages via loadMore with id deduplication, and resets on filter changes', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const makeSess = (id: string, currentState = 'Active'): CheckoutSession => ({
      id,
      tenantId: 'tnt_hook_page',
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: 'prod_1',
      currentState,
      status: 'active',
      context: {},
      history: [],
      processedIdempotencyKeys: [],
      createdAt: '2026-12-25T10:00:00.000Z',
      updatedAt: '2026-12-25T10:00:00.000Z',
    });

    const pages = new Map<string, { sessions: CheckoutSession[]; nextCursor: string | null }>([
      ['cur_0', { sessions: [makeSess('s_1'), makeSess('s_2')], nextCursor: 'cur_1' }],
      ['cur_1', { sessions: [makeSess('s_2'), makeSess('s_3')], nextCursor: null }],
    ]);

    const mockClient = {
      listSessions: async (params: Record<string, unknown>) => {
        calls.push(params);
        const key = typeof params.cursor === 'string' ? params.cursor : 'cur_0';
        return pages.get(key) ?? { sessions: [], nextCursor: null };
      },
    } as unknown as ReturnType<typeof createKinetikClient>;

    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={mockClient} tenantId="tnt_hook_page">
        {children}
      </KinetikProvider>
    );

    const { result, rerender } = renderHook(
      ({ states }: { states: string[] }) =>
        useCheckoutSessions({
          states,
          productId: 'prod_1',
          createdAfter: '2026-12-25T00:00:00.000Z',
          createdBefore: '2026-12-25T23:59:59.000Z',
          sortBy: 'createdAt',
          cursor: 'cur_0',
          limit: 2,
        }),
      { wrapper, initialProps: { states: ['Active', 'Assigned'] } },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.sessions.map((s) => s.id)).toEqual(['s_1', 's_2']);
    expect(result.current.nextCursor).toBe('cur_1');
    expect(result.current.hasMore).toBe(true);
    expect(result.current.isLoadingMore).toBe(false);
    expect(calls[0]).toMatchObject({
      states: ['Active', 'Assigned'],
      productId: 'prod_1',
      createdAfter: '2026-12-25T00:00:00.000Z',
      createdBefore: '2026-12-25T23:59:59.000Z',
      sortBy: 'createdAt',
      cursor: 'cur_0',
      limit: 2,
    });

    await act(async () => {
      await result.current.loadMore();
    });

    // s_2 appears on both pages and must be deduplicated cleanly
    expect(result.current.sessions.map((s) => s.id)).toEqual(['s_1', 's_2', 's_3']);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.hasMore).toBe(false);
    expect(result.current.isLoadingMore).toBe(false);
    expect(calls[1]).toMatchObject({
      cursor: 'cur_1',
      sortBy: 'createdAt',
      states: ['Active', 'Assigned'],
      productId: 'prod_1',
    });

    // Changing states filter resets pagination back to initial cursor
    rerender({ states: ['Completed'] });
    await waitFor(() => {
      expect(calls.length).toBeGreaterThanOrEqual(3);
    });
    expect(calls[2]).toMatchObject({
      states: ['Completed'],
      cursor: 'cur_0',
      sortBy: 'createdAt',
    });
  });

  it('ignores loadMore() while a filter change or refresh() page-1 request is in flight', async () => {
    const makeSess = (id: string, currentState: string): CheckoutSession => ({
      id,
      tenantId: 'tnt_hook_race',
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: 'prod_1',
      currentState,
      status: 'active',
      context: {},
      history: [],
      processedIdempotencyKeys: [],
      createdAt: '2026-12-25T10:00:00.000Z',
      updatedAt: '2026-12-25T10:00:00.000Z',
    });

    const calls: Array<{ states?: string[]; cursor?: string }> = [];
    let resolvePending:
      | ((value: { sessions: CheckoutSession[]; nextCursor: string | null }) => void)
      | null = null;
    let holdNextCall = false;

    const mockClient = {
      listSessions: (params: { states?: string[]; cursor?: string }) => {
        calls.push({ states: params.states, cursor: params.cursor });
        if (holdNextCall) {
          holdNextCall = false;
          return new Promise<{ sessions: CheckoutSession[]; nextCursor: string | null }>(
            (resolve) => {
              resolvePending = resolve;
            },
          );
        }
        return Promise.resolve({
          sessions: [makeSess('s_active_1', 'Active')],
          nextCursor: 'cur_active_stale',
        });
      },
    } as unknown as ReturnType<typeof createKinetikClient>;

    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={mockClient} tenantId="tnt_hook_race">
        {children}
      </KinetikProvider>
    );

    const { result, rerender } = renderHook(
      ({ states }: { states: string[] }) => useCheckoutSessions({ states, limit: 1 }),
      { wrapper, initialProps: { states: ['Active'] } },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.nextCursor).toBe('cur_active_stale');
    expect(result.current.hasMore).toBe(true);
    expect(calls).toHaveLength(1);

    // 1. Trigger a filter change whose page-1 request stays in flight
    holdNextCall = true;
    rerender({ states: ['Completed'] });

    await waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.hasMore).toBe(false);

    // Calling loadMore() during the in-flight filter change must not issue a stale-cursor fetch
    await act(async () => {
      await result.current.loadMore();
    });
    expect(calls).toHaveLength(2);

    await act(async () => {
      resolvePending?.({
        sessions: [makeSess('s_done_1', 'Completed')],
        nextCursor: 'cur_done_fresh',
      });
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.sessions.map((s) => s.id)).toEqual(['s_done_1']);
    expect(result.current.nextCursor).toBe('cur_done_fresh');

    // 2. Trigger refresh() whose page-1 request stays in flight and attempt loadMore() immediately
    holdNextCall = true;
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refresh();
    });
    expect(calls).toHaveLength(3);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(calls).toHaveLength(3);

    await act(async () => {
      resolvePending?.({
        sessions: [makeSess('s_done_refreshed', 'Completed')],
        nextCursor: 'cur_done_after_refresh',
      });
      await refreshPromise;
    });

    expect(result.current.sessions.map((s) => s.id)).toEqual(['s_done_refreshed']);
    expect(result.current.nextCursor).toBe('cur_done_after_refresh');

    // Subsequent loadMore() uses the fresh cursor from the refreshed page 1
    await act(async () => {
      await result.current.loadMore();
    });
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual({ states: ['Completed'], cursor: 'cur_done_after_refresh' });
  });
});
