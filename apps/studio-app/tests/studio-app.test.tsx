import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '@maetek/kinetik-example-rideshare';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';

afterEach(() => {
  cleanup();
});

describe('@maetek/kinetik-studio-app', () => {
  it('adds custom inputSchema field in Product Builder and updates live form preview', () => {
    render(<App initialTab="product" />);
    expect(document.querySelector('[data-kinetik-target="desktop"]')).not.toBeNull();
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();
    expect(screen.getByTestId('product-valid-badge')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('New field key'), { target: { value: 'promoNote' } });
    fireEvent.change(screen.getByLabelText('New field title'), { target: { value: 'Promo Note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Field' }));

    expect(screen.getByTestId('product-preview').textContent).toContain('Promo Note');
  });

  it('evaluates quotes locally in Rule Sandbox (off-peak -> peak surge -> geofence rejection)', () => {
    render(<App initialTab="rules" />);

    // Default hour 14 off-peak Standard: $18.13
    expect(screen.getByText('$18.13')).toBeTruthy();
    expect(screen.getByTestId('rule-trace-table').textContent).toContain('mod_peak_surge');

    // Switch to peak hour 18 -> 1.35x surge ($23.68)
    fireEvent.change(screen.getByLabelText('Hour of Day (0-23)'), { target: { value: '18' } });
    expect(screen.getByText('$23.68')).toBeTruthy();

    // Outside geofence triggers live rejection
    fireEvent.click(screen.getByLabelText('Inside Geofence'));
    expect(screen.getByRole('alert').textContent).toContain('PICKUP_OUT_OF_GEOFENCE');
  });

  it('validates Workflow Graph and immediately catches dangling transitions', () => {
    render(<App initialTab="workflow" />);
    expect(screen.getByTestId('workflow-status').textContent).toContain('Valid graph (0 issues)');

    fireEvent.change(screen.getByLabelText('Transition Event'), { target: { value: 'BAD_JUMP' } });
    fireEvent.change(screen.getByLabelText('Target State'), { target: { value: 'GhostState' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Transition' }));

    expect(screen.getByTestId('workflow-issues').textContent).toContain('DANGLING_TARGET');
  });

  it('launches Mobile Simulator and publishes config bundle to @maetek/kinetik-server', async () => {
    const { kinetik } = await createMetroRideApp({ now: () => '2026-12-22T18:00:00Z' });
    const inProcessFetch: FetchLike = async (input, init) => {
      const { signal: _signal, ...rest } = init ?? {};
      return kinetik.fetch(new Request(input, rest));
    };
    const adminClient = createKinetikClient({
      baseUrl: 'https://api.kinetik.build',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.admin,
      fetch: inProcessFetch,
    });

    render(<App initialTab="simulator" publishClient={adminClient} />);

    fireEvent.click(screen.getByRole('button', { name: 'Launch Simulated Session' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('Published');
    });
  });
});
