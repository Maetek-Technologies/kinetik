import type { KinetikClient } from '@maetek/kinetik-client';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { createOfflineCommandQueue, flushOfflineQueue } from '../src/offline/queue';

afterEach(() => {
  cleanup();
});

describe('OfflineCommandQueue', () => {
  it('deduplicates, flushes in FIFO order, and preserves remaining commands on error', async () => {
    const queue = createOfflineCommandQueue('web');
    await queue.enqueue({
      idempotencyKey: 'k1',
      sessionId: 'sess_1',
      kind: 'transition',
      event: 'TRIP_STARTED',
      payload: {},
      createdAt: '2026-12-22T08:00:00Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'k1',
      sessionId: 'sess_1',
      kind: 'transition',
      event: 'DUPLICATE',
      payload: {},
      createdAt: '2026-12-22T08:00:01Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'k2',
      sessionId: 'sess_1',
      kind: 'telemetry',
      payload: { coordinates: { lat: 37.77, lng: -122.42 } },
      createdAt: '2026-12-22T08:00:02Z',
      attempts: 0,
    });
    await queue.enqueue({
      idempotencyKey: 'k3',
      sessionId: 'sess_1',
      kind: 'transition',
      event: 'TRIP_COMPLETED',
      payload: { actualDistanceMiles: 5, actualDurationMinutes: 15 },
      createdAt: '2026-12-22T08:00:03Z',
      attempts: 0,
    });

    expect(await queue.list()).toHaveLength(3);

    const mockClient = {
      dispatchEvent: vi.fn(async () => ({})),
      publishTelemetry: vi.fn(async () => {
        throw new Error('network down');
      }),
    } as unknown as KinetikClient;

    const firstFlush = await flushOfflineQueue(queue, mockClient);
    expect(firstFlush.flushed).toBe(1);
    expect(firstFlush.remaining).toBe(2);
    expect(firstFlush.error).toBe('network down');

    // Now network recovers; remaining 2 flush cleanly in FIFO order.
    mockClient.publishTelemetry = vi.fn(
      async () => ({}),
    ) as unknown as KinetikClient['publishTelemetry'];
    const secondFlush = await flushOfflineQueue(queue, mockClient);
    expect(secondFlush.flushed).toBe(2);
    expect(secondFlush.remaining).toBe(0);
  });
});

describe('@maetek/kinetik-operator-app', () => {
  it('accepts dispatch, sends GPS, queues TRIP_COMPLETED offline in a tunnel, and flushes on reconnect', async () => {
    const queue = createOfflineCommandQueue('web');
    render(<App queue={queue} />);
    expect(document.querySelector('[data-kinetik-target="mobile"]')).not.toBeNull();
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();

    // Pre-seeded PreAuthHold dispatch offer loads
    await waitFor(() => {
      expect(screen.getByTestId('operator-state').textContent).toBe('PreAuthHold');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Accept Dispatch' }));
    await waitFor(() => {
      expect(screen.getByTestId('operator-state').textContent).toBe('DispatchMatch');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send GPS Ping' }));
    await waitFor(() => {
      expect(screen.getByTestId('operator-coords').textContent).toContain('37.7812');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start Trip' }));
    await waitFor(() => {
      expect(screen.getByTestId('operator-state').textContent).toBe('InProgressMetering');
    });

    // Simulate entering a tunnel (offline)
    fireEvent.click(screen.getByRole('button', { name: 'Simulate Offline (Tunnel)' }));
    expect(screen.getByTestId('network-status').textContent).toContain('OFFLINE');

    // Complete Trip while offline -> queued locally, session still InProgressMetering
    fireEvent.click(screen.getByRole('button', { name: 'Complete Trip' }));
    await waitFor(() => {
      expect(screen.getByTestId('queue-count').textContent).toBe('1');
    });
    expect(screen.getByTestId('operator-state').textContent).toBe('InProgressMetering');

    // Exit tunnel (go online) -> automatic FIFO queue flush completes trip and captures payment
    fireEvent.click(screen.getByRole('button', { name: 'Go Online' }));
    await waitFor(() => {
      expect(screen.getByTestId('queue-count').textContent).toBe('0');
      expect(screen.getByTestId('operator-state').textContent).toBe('FinalCaptureAndTip');
      expect(screen.getByTestId('operator-captured')).toBeTruthy();
    });
  });
});
