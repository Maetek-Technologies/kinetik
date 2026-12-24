import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App, resolveInitialView } from '../src/App';

afterEach(() => {
  cleanup();
});

describe('@maetek/kinetik-web (kinetik.build)', () => {
  it('renders the problem-first hero, install command, and navigates to Live Playground', () => {
    render(<App />);
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();
    expect(screen.getByTestId('hero-logo')).toBeTruthy();
    expect(screen.getByText("Checkout for when the price isn't final yet.")).toBeTruthy();
    expect(screen.getByTestId('first-run-snippet')).toBeTruthy();
    expect(screen.getByTestId('install-cmd').textContent).toContain('@maetek/kinetik-core');
    expect(screen.getByTestId('install-cmd').textContent).toContain(
      '@maetek/kinetik-adapter-memory',
    );
    expect(screen.getByTestId('install-cmd').textContent).toContain('@hono/node-server');

    fireEvent.click(screen.getByRole('button', { name: 'Try Live Playground' }));
    expect(screen.getByTestId('live-playground')).toBeTruthy();

    // Off-peak hour 14 Standard: $18.13
    expect(screen.getByText('$18.13')).toBeTruthy();

    // Switch to peak hour 18 -> 1.35x surge ($23.68)
    fireEvent.change(screen.getByLabelText('Playground Hour'), { target: { value: '18' } });
    expect(screen.getByText('$23.68')).toBeTruthy();

    // Rule trace panel displays matched surge rule
    const tracePanel = screen.getByTestId('rule-trace-panel');
    expect(tracePanel.textContent).toContain('Peak-hour 1.35x surge');

    // Editing surge multiplier updates the computed quote total immediately
    fireEvent.change(screen.getByLabelText('Playground Surge Multiplier'), {
      target: { value: '2' },
    });
    expect(screen.queryByText('$23.68')).toBeNull();
    expect(tracePanel.textContent).toContain('2.00x');

    // Toggling off Peak-Hour Surge restores off-peak total ($18.13)
    fireEvent.click(screen.getByLabelText('Peak-Hour Surge (hours 7–9, 17–19)'));
    expect(screen.getByText('$18.13')).toBeTruthy();
  });

  it('switches ride lifecycle walkthrough stages and simulates payment timeout recovery', () => {
    render(<App />);

    // Ride Lifecycle Walkthrough starts at Quote ($23.68 -> totalMinor: 2368)
    const walkthrough = screen.getByTestId('ride-lifecycle-walkthrough');
    expect(screen.getByTestId('lifecycle-stage-quote')).toBeTruthy();
    expect(walkthrough.textContent).toContain('2368');

    fireEvent.click(screen.getByRole('tab', { name: /Final Capture/i }));
    expect(screen.getByTestId('lifecycle-stage-capture')).toBeTruthy();
    expect(walkthrough.textContent).toContain('RECALCULATE_FINAL_QUOTE');
    expect(walkthrough.textContent).toContain('3484');

    // Payment Safety Demo: timeout -> retry produces exactly 1 charge
    expect(screen.getByTestId('safety-charges').textContent).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Run Capture (Simulate Timeout)' }));
    expect(screen.getByTestId('safety-status').textContent).toContain('PAYMENT_INDETERMINATE');
    expect(screen.getByTestId('safety-charges').textContent).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Retry / Resume via Webhook' }));
    expect(screen.getByTestId('safety-status').textContent).toContain('200 OK');
    expect(screen.getByTestId('safety-charges').textContent).toBe('1');
    expect(screen.getByTestId('safety-journal').textContent).toBe('cleared');

    // When to use Kinetik comparison table
    const fitSection = screen.getByTestId('when-to-use');
    expect(fitSection.textContent).toContain('Stripe + Postgres (DIY)');
    expect(fitSection.textContent).toContain('Medusa / Vendure / Shopify');
    expect(fitSection.textContent).toContain('Temporal / DBOS');
  });

  it('filters documentation sections via search', () => {
    render(<App initialView="docs" />);
    expect(screen.getByText('Quickstart')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: 'PostGIS' },
    });
    expect(screen.getByText('Postgres & Stripe Adapters')).toBeTruthy();
    expect(screen.queryByText('Quickstart')).toBeNull();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: 'MCP' },
    });
    expect(screen.getByText('Agent-First CLI & MCP Server (@maetek/kinetik-cli)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: '3-D Secure' },
    });
    expect(screen.getByText('3-D Secure, Webhooks, Inventory & Versioning')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: 'listSessions' },
    });
    expect(screen.getByText('REST & SSE API Reference')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: 'Docker' },
    });
    expect(screen.getByText('Docker, PostgreSQL & Auto-Deploy')).toBeTruthy();
  });

  it('showcases all 11 grouped packages, switches adaptive preview targets, and toggles theme', () => {
    const { container } = render(<App />);
    expect(screen.getByText('11 Publishable Packages')).toBeTruthy();
    expect(screen.getByText('Start Here')).toBeTruthy();
    expect(screen.getByText('Production')).toBeTruthy();
    expect(screen.getByText('UI & Tooling')).toBeTruthy();
    expect(screen.getByText('@maetek/kinetik-tokens')).toBeTruthy();
    expect(screen.getByText('@maetek/kinetik-cli')).toBeTruthy();
    expect(screen.getByText('@maetek/kinetik-eventbus-redis')).toBeTruthy();
    expect(screen.getByTestId('mcp-quickstart')).toBeTruthy();

    // Theme toggle flips data-kinetik-theme
    const rootProvider = container.firstElementChild as HTMLElement;
    expect(rootProvider.getAttribute('data-kinetik-theme')).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle color theme' }));
    expect(rootProvider.getAttribute('data-kinetik-theme')).toBe('light');

    // Adaptive preview switches between desktop (kbd shortcut) and mobile (48px fab + offline queue)
    const preview = screen.getByTestId('adaptive-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    expect(preview.querySelector('[data-kinetik-target="desktop"]')).not.toBeNull();
    expect(preview.querySelector('kbd[data-kinetik-shortcut="true"]')?.textContent).toBe('⌘K');

    fireEvent.click(screen.getByRole('button', { name: 'Mobile' }));
    expect(preview.querySelector('[data-kinetik-target="mobile"]')).not.toBeNull();
    expect(preview.querySelector('[data-kinetik-action-mode="fab"]')).not.toBeNull();
    expect(preview.querySelector('[data-kinetik-queue-count="2"]')?.textContent).toBe('2 queued');
  });

  it('opens docs automatically for docs.kinetik.build and /docs', () => {
    expect(resolveInitialView(undefined, { hostname: 'docs.kinetik.build', pathname: '/' })).toBe(
      'docs',
    );
    expect(resolveInitialView(undefined, { hostname: 'kinetik.build', pathname: '/docs' })).toBe(
      'docs',
    );
    expect(
      resolveInitialView(undefined, { hostname: 'kinetik.build', pathname: '/playground' }),
    ).toBe('playground');
    expect(resolveInitialView(undefined, { hostname: 'kinetik.build', pathname: '/' })).toBe(
      'overview',
    );
    expect(
      resolveInitialView('overview', { hostname: 'docs.kinetik.build', pathname: '/docs' }),
    ).toBe('overview');
  });
});
