import type { KinetikClient } from '@maetek/kinetik-client';
import { KinetikClientError } from '@maetek/kinetik-client';
import type { QuoteResult, StoredQuote } from '@maetek/kinetik-core';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KinetikProvider, useQuote } from '../src/index';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const TENANT_ID = 'tnt_use_quote_test';

function makeQuote(id: string, totalMinor: number, inputs: Record<string, unknown>): StoredQuote {
  const result: QuoteResult = {
    eligible: true,
    currency: 'USD',
    rejections: [],
    lineItems: [
      {
        code: 'BASE',
        label: 'Base fare',
        amountMinor: totalMinor,
        ruleId: 'base',
        ruleName: 'Base',
        phase: 'base_rate',
      },
    ],
    subtotalMinor: totalMinor,
    totalMinor,
    phaseTotals: {
      base_rate: totalMinor,
      modifiers: 0,
      fees_and_taxes: 0,
    },
    trace: [],
    ruleSetId: 'rs_ride',
    ruleSetVersion: 1,
    productId: 'prod_ride',
    evaluatedAt: '2026-12-25T20:00:00Z',
  };

  return {
    id,
    tenantId: TENANT_ID,
    productId: 'prod_ride',
    productSlug: 'metroride-standard',
    ruleSetId: 'rs_ride',
    ruleSetVersion: 1,
    cartContext: {
      quantity: 1,
      inputs,
    },
    environmentContext: {
      timestamp: '2026-12-25T20:00:00Z',
    },
    result,
    expiresAt: '2026-12-25T21:00:00Z',
    createdAt: '2026-12-25T20:00:00Z',
  };
}

describe('useQuote debounce staleness', () => {
  it('immediately clears stale quote and reports isLoading: true when inputs change during debounce', async () => {
    vi.useFakeTimers();

    const quote1 = makeQuote('q_1', 1500, { vehicleTier: 'standard' });
    const quote2 = makeQuote('q_2', 2500, { vehicleTier: 'xl' });

    const createQuote = vi
      .fn()
      .mockResolvedValueOnce({ quote: quote1 })
      .mockResolvedValueOnce({ quote: quote2 });

    const mockClient = { createQuote } as unknown as KinetikClient;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={mockClient} tenantId={TENANT_ID}>
        {children}
      </KinetikProvider>
    );

    const { result, rerender } = renderHook(
      ({ tier }: { tier: string }) => useQuote('metroride-standard', { vehicleTier: tier }),
      { initialProps: { tier: 'standard' }, wrapper },
    );

    // At t=0ms on initial mount, before 250ms debounce fires
    expect(result.current.isLoading).toBe(true);
    expect(result.current.quote).toBeNull();
    expect(result.current.breakdown).toBeNull();
    expect(result.current.rejections).toEqual([]);
    expect(createQuote).not.toHaveBeenCalled();

    // Advance 250ms so initial quote resolves
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(createQuote).toHaveBeenCalledTimes(1);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote?.id).toBe('q_1');
    expect(result.current.breakdown?.totalMinor).toBe(1500);

    // Change inputs -> at t=0ms (before 250ms debounce expires), must NOT return stale quote1
    rerender({ tier: 'xl' });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.quote).toBeNull();
    expect(result.current.breakdown).toBeNull();
    expect(result.current.rejections).toEqual([]);
    expect(createQuote).toHaveBeenCalledTimes(1);

    // Still before 250ms debounce expires
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.quote).toBeNull();
    expect(createQuote).toHaveBeenCalledTimes(1);

    // Advance remaining 50ms -> new quote resolves cleanly
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(createQuote).toHaveBeenCalledTimes(2);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote?.id).toBe('q_2');
    expect(result.current.breakdown?.totalMinor).toBe(2500);
  });

  it('immediately clears stale breakdown in estimateOnly mode when inputs change during debounce', async () => {
    vi.useFakeTimers();

    const est1 = makeQuote('q_est_1', 1500, { vehicleTier: 'standard' }).result;
    const est2 = makeQuote('q_est_2', 2500, { vehicleTier: 'xl' }).result;

    const estimateQuote = vi
      .fn()
      .mockResolvedValueOnce({ estimate: est1 })
      .mockResolvedValueOnce({ estimate: est2 });

    const mockClient = { estimateQuote } as unknown as KinetikClient;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={mockClient} tenantId={TENANT_ID}>
        {children}
      </KinetikProvider>
    );

    const { result, rerender } = renderHook(
      ({ tier }: { tier: string }) =>
        useQuote('metroride-standard', { vehicleTier: tier }, { estimateOnly: true }),
      { initialProps: { tier: 'standard' }, wrapper },
    );

    expect(result.current.isLoading).toBe(true);
    expect(result.current.breakdown).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote).toBeNull();
    expect(result.current.breakdown?.totalMinor).toBe(1500);

    rerender({ tier: 'xl' });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.quote).toBeNull();
    expect(result.current.breakdown).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.breakdown?.totalMinor).toBe(2500);
  });

  it('clears stale rejections and resets settled state when disabled and re-enabled', async () => {
    vi.useFakeTimers();

    const ineligibleError = new KinetikClientError({
      status: 422,
      code: 'QUOTE_INELIGIBLE',
      message: 'Ineligible',
      details: {
        rejections: [
          {
            ruleId: 'elig_1',
            ruleName: 'Zone check',
            code: 'OUT_OF_ZONE',
            message: 'Outside zone',
          },
        ],
      },
    });
    const quote2 = makeQuote('q_ok', 1800, { vehicleTier: 'standard', zone: 'in' });

    const createQuote = vi
      .fn()
      .mockRejectedValueOnce(ineligibleError)
      .mockResolvedValueOnce({ quote: quote2 })
      .mockResolvedValueOnce({
        quote: makeQuote('q_reenabled', 1800, { vehicleTier: 'standard', zone: 'in' }),
      });

    const mockClient = { createQuote } as unknown as KinetikClient;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KinetikProvider client={mockClient} tenantId={TENANT_ID}>
        {children}
      </KinetikProvider>
    );

    const { result, rerender } = renderHook(
      ({ zone, enabled }: { zone: string; enabled: boolean }) =>
        useQuote('metroride-standard', { vehicleTier: 'standard', zone }, { enabled }),
      { initialProps: { zone: 'out', enabled: true }, wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.rejections).toHaveLength(1);
    expect(result.current.error).toBe(ineligibleError);

    // Change inputs -> rejections & error cleared immediately during debounce
    rerender({ zone: 'in', enabled: true });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.rejections).toEqual([]);
    expect(result.current.error).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote?.id).toBe('q_ok');
    expect(result.current.rejections).toEqual([]);

    // Disable and re-enable with same inputs -> settledKey was reset, so loading immediately
    rerender({ zone: 'in', enabled: false });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote).toBeNull();

    rerender({ zone: 'in', enabled: true });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.quote).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.quote?.id).toBe('q_reenabled');
  });
});
