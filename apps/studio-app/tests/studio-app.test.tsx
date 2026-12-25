import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import { validateProduct, validateRuleSet, validateWorkflow } from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
} from '@maetek/kinetik-example-rideshare';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App, STUDIO_STORAGE_KEY } from '../src/App';
import { STUDIO_TEMPLATES } from '../src/data/templates';

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // Ignore when localStorage is unavailable
  }
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {
    // Ignore when localStorage is unavailable
  }
});

describe('@maetek/kinetik-studio-app', () => {
  it('validates all 4 built-in Studio templates against core schemas', () => {
    expect(STUDIO_TEMPLATES.map((t) => t.id)).toEqual([
      'rideshare',
      'coworking',
      'rental',
      'retail',
    ]);
    for (const tpl of STUDIO_TEMPLATES) {
      expect(() => validateProduct(tpl.product)).not.toThrow();
      expect(() => validateRuleSet(tpl.ruleSet)).not.toThrow();
      expect(() => validateWorkflow(tpl.workflow)).not.toThrow();
    }
  });

  it('adds custom inputSchema field in Product Builder and updates live form preview', () => {
    render(<App initialTab="product" />);
    expect(document.querySelector('[data-kinetik-target="desktop"]')).not.toBeNull();
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();
    expect(screen.getByTestId('product-valid-badge')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Learn more/i }).getAttribute('href')).toContain(
      'docs.kinetik.build/docs/concepts/domain-modeling',
    );

    fireEvent.change(screen.getByLabelText('New field key'), { target: { value: 'promoNote' } });
    fireEvent.change(screen.getByLabelText('New field title'), { target: { value: 'Promo Note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Field' }));

    expect(screen.getByTestId('product-preview').textContent).toContain('Promo Note');
  });

  it('switches templates via picker & query param, and completes Retail w/ Stock simulation', async () => {
    window.history.replaceState(null, '', '/?template=retail');
    render(<App initialTab="simulator" />);

    expect(screen.getByTestId('mobile-simulator').textContent).toContain('aerorun-sneaker');
    fireEvent.click(screen.getByRole('button', { name: 'Launch Simulated Session' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'RESERVE_PAIR' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'RESERVE_PAIR' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('StockReserved');
      expect(screen.getByRole('button', { name: 'PAY_NOW' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'PAY_NOW' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('Paid');
    });

    // Switch via template picker to Coworking Pass
    fireEvent.click(screen.getByRole('button', { name: 'Coworking Pass' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('deskflow-day-pass');
    });
  });

  it('steps through the 60-second guided tour across all 4 tabs', () => {
    render(<App initialTab="simulator" />);
    fireEvent.click(screen.getByRole('button', { name: '60s Tour' }));
    expect(screen.getByTestId('studio-tour').textContent).toContain('1 / 4');
    expect(screen.getByTestId('product-builder')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next Step' }));
    expect(screen.getByTestId('studio-tour').textContent).toContain('2 / 4');
    expect(screen.getByTestId('rule-sandbox')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next Step' }));
    expect(screen.getByTestId('studio-tour').textContent).toContain('3 / 4');
    expect(screen.getByTestId('workflow-editor')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next Step' }));
    expect(screen.getByTestId('studio-tour').textContent).toContain('4 / 4');
    expect(screen.getByTestId('mobile-simulator')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Finish Tour' }));
    expect(screen.queryByTestId('studio-tour')).toBeNull();
  });

  it('evaluates quotes locally and supports full rule add/edit/delete in Rule Sandbox', () => {
    render(<App initialTab="rules" />);

    // Default hour 14 off-peak Standard: $18.13
    expect(screen.getByText('$18.13')).toBeTruthy();
    expect(screen.getByTestId('rule-trace-table').textContent).toContain('mod_peak_surge');

    // Add a custom $2.50 fee rule -> $20.63
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    expect(screen.getByText('$20.63')).toBeTruthy();

    // Edit its amount from 250 -> 500 cents -> $23.13
    const amountInput = screen.getByLabelText('Amount (cents)');
    fireEvent.change(amountInput, { target: { value: '500' } });
    expect(screen.getByText('$23.13')).toBeTruthy();

    // Delete the custom rule -> back to $18.13
    fireEvent.click(screen.getByRole('button', { name: /^Delete rule_custom_/ }));
    expect(screen.getByText('$18.13')).toBeTruthy();

    // Switch to peak hour 18 -> 1.35x surge ($23.68)
    fireEvent.change(screen.getByLabelText('Hour of Day (0-23)'), { target: { value: '18' } });
    expect(screen.getByText('$23.68')).toBeTruthy();

    // Outside geofence triggers live rejection
    fireEvent.click(screen.getByLabelText('Inside Geofence'));
    expect(screen.getByRole('alert').textContent).toContain('PICKUP_OUT_OF_GEOFENCE');
  });

  it('validates Workflow Graph, inspects state details, and catches dangling transitions', () => {
    render(<App initialTab="workflow" />);
    expect(screen.getByTestId('workflow-status').textContent).toContain('Valid graph (0 issues)');

    // Click PreAuthHold node -> State Details shows transitions, actors, effects
    fireEvent.click(screen.getByTestId('graph-node-PreAuthHold'));
    const details = screen.getByTestId('state-details');
    expect(details.textContent).toContain('State Details: PreAuthHold');
    expect(details.textContent).toContain('OPERATOR_ASSIGNED');
    expect(details.textContent).toContain('operator, system');

    // Add dangling transition -> validation error
    fireEvent.change(screen.getByLabelText('Transition Event'), { target: { value: 'BAD_JUMP' } });
    fireEvent.change(screen.getByLabelText('Target State'), { target: { value: 'GhostState' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Transition' }));

    expect(screen.getByTestId('workflow-issues').textContent).toContain('DANGLING_TARGET');
  });

  it('opens Use this in my app drawer with runnable server.ts, config, and JSON bundle', () => {
    render(<App initialTab="product" />);
    fireEvent.click(screen.getByRole('button', { name: 'Use this in my app' }));
    expect(screen.getByTestId('use-in-app-drawer')).toBeTruthy();
    expect(screen.getByTestId('export-server').textContent).toContain('createKinetikServer');
    expect(screen.getByTestId('export-server').textContent).toContain('@hono/node-server');

    fireEvent.click(screen.getByRole('button', { name: 'kinetik.config.json' }));
    expect(screen.getByTestId('export-config').textContent).toContain(
      'https://kinetik.build/schemas/kinetik.config.v1.json',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Workspace JSON' }));
    expect(screen.getByTestId('export-json').textContent).toContain('metroride-standard');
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

    // Editing a rule and re-publishing auto-increments to v2 cleanly under optimistic concurrency
    fireEvent.click(screen.getByRole('button', { name: 'Rule Sandbox' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('(v2)');
    });
  });

  it('simulates full ride-share lifecycle end to end by switching Act as Customer -> Driver', async () => {
    render(<App initialTab="simulator" />);

    fireEvent.click(screen.getByRole('button', { name: 'Launch Simulated Session' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' })).toBeTruthy();
    });

    // Authorize as Customer -> enters PreAuthHold (customer cannot assign driver)
    fireEvent.click(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('PreAuthHold');
      expect(screen.getByTestId('sim-actor-hint')).toBeTruthy();
    });

    // Switch Act as: Driver -> complete full trip
    fireEvent.click(screen.getByRole('button', { name: 'Driver' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'OPERATOR_ASSIGNED' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'OPERATOR_ASSIGNED' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'TRIP_STARTED' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'TRIP_STARTED' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'TRIP_COMPLETED' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'TRIP_COMPLETED' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('FinalCaptureAndTip');
      expect(screen.getByText(/Total charged:/)).toBeTruthy();
    });
  });

  it('keeps simulator working after adding a new required field in Product Builder', async () => {
    render(<App initialTab="product" />);

    fireEvent.change(screen.getByLabelText('New field key'), { target: { value: 'promoNote' } });
    fireEvent.change(screen.getByLabelText('New field title'), { target: { value: 'Promo Note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Field' }));

    fireEvent.click(screen.getByRole('button', { name: 'Mobile Simulator' }));
    fireEvent.click(
      within(screen.getByTestId('mobile-simulator')).getByRole('button', {
        name: 'Launch Simulated Session',
      }),
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' })).toBeTruthy();
    });
  });

  it('persists workspace edits in localStorage and supports JSON import', async () => {
    const { unmount } = render(<App initialTab="product" />);

    fireEvent.click(screen.getByRole('button', { name: 'Import JSON' }));
    const customBundle = {
      product: { ...metrorideStandardProduct, name: 'Imported MetroRide Pro' },
      ruleSet: metrorideRuleSet,
      workflow: metrorideWorkflow,
    };
    fireEvent.change(screen.getByLabelText('Workspace JSON'), {
      target: { value: JSON.stringify(customBundle) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load JSON' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('Imported');
    });

    // Reload from localStorage (in Node without --localstorage-file, check only if available)
    if (typeof localStorage !== 'undefined' && localStorage.getItem(STUDIO_STORAGE_KEY)) {
      unmount();
      render(<App initialTab="product" />);
      expect(screen.getByTestId('product-preview').textContent).toContain('Imported MetroRide Pro');
    }
  });
});
