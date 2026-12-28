import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { App, resolveInitialDocSlug, resolveInitialView } from '../src/App';
import { DOC_GROUPS, DOC_PAGES } from '../src/data/generated-docs';

beforeAll(() => {
  window.scrollTo = () => {};
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('@maetek/kinetik-web (kinetik.build)', () => {
  it('renders the problem-first hero, install command, and navigates to Live Playground', () => {
    render(<App />);
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();
    expect(screen.getByTestId('hero-logo')).toBeTruthy();
    expect(screen.getByText('The order-to-fulfillment framework')).toBeTruthy();
    expect(screen.getByText('From first quote to final charge.')).toBeTruthy();
    expect(screen.getByText(/© 2026 Maetek Technologies · MIT License/)).toBeTruthy();
    expect(screen.getByText(/rides, deliveries and bookings/i)).toBeTruthy();
    expect(screen.getByTestId('first-run-snippet')).toBeTruthy();
    expect(screen.getByTestId('install-cmd').textContent).toContain('@maetek/kinetik-core');
    expect(screen.getByTestId('install-cmd').textContent).toContain(
      '@maetek/kinetik-adapter-memory',
    );
    expect(screen.getByTestId('install-cmd').textContent).toContain('@hono/node-server');

    fireEvent.click(screen.getByRole('button', { name: 'Try Live Playground' }));
    expect(screen.getByTestId('live-playground')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open in Studio/i }).getAttribute('href')).toBe(
      'https://studio.kinetik.build/?template=rideshare',
    );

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

  it('renders multi-page docs with all 5 groups, 6 recipes, syntax highlighting, copy buttons, and search', async () => {
    render(<App initialView="docs" />);
    expect(screen.getByTestId('docs-view')).toBeTruthy();
    expect(screen.getByTestId('doc-page-quickstart')).toBeTruthy();

    // Verify all 5 groups appear in order
    expect(DOC_GROUPS.map((g) => g.label)).toEqual([
      'Quickstart',
      'Concepts',
      'Tutorials',
      'Recipes',
      'API Reference',
    ]);

    // Verify all 6 recipes are listed in sidebar
    for (const recipeTitle of [
      'Surge Pricing',
      'Deposits & Payment Holds',
      'Cancellation Fees',
      '3-D Secure Authentication',
      'Limited Stock & Inventory Holds',
      'Adding Kinetik to a Next.js App',
    ]) {
      expect(screen.getByRole('link', { name: recipeTitle })).toBeTruthy();
    }

    // Navigate to a recipe and verify syntax-highlighted CodeBlock, Copy button, and Open in Studio link
    fireEvent.click(screen.getByRole('link', { name: 'Surge Pricing' }));
    expect(screen.getByTestId('doc-page-recipes/surge-pricing')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open in Studio/i }).getAttribute('href')).toBe(
      'https://studio.kinetik.build/?template=rideshare',
    );
    const codeBlock = screen.getByTestId('code-block');
    expect(codeBlock.querySelector('.tok-kw')).not.toBeNull();
    const copyBtn = screen.getByRole('button', { name: 'Copy code' });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(copyBtn.textContent).toBe('Copied');
    });

    // Search filters pages cleanly
    const search = screen.getByLabelText('Search documentation');
    fireEvent.change(search, { target: { value: 'PostGIS' } });
    expect(screen.getByRole('link', { name: 'Production & Custom Adapters' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '5-Minute Quickstart' })).toBeNull();

    fireEvent.change(search, { target: { value: 'MCP' } });
    expect(
      screen.getByRole('link', { name: 'CLI & MCP Reference (@maetek/kinetik-cli)' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('link', { name: 'CLI & MCP Reference (@maetek/kinetik-cli)' }),
    );
    const mcpArticle = screen.getByTestId('doc-page-reference/cli-and-mcp').textContent ?? '';
    for (const token of [
      'kinetik_list_tokens',
      'kinetik_list_components',
      'kinetik_get_archetype_rules',
      'kinetik_validate_screen',
      'kinetik_validate_domain',
      'kinetik_simulate_pricing',
      'kinetik_simulate_workflow',
      'kinetik://tokens/w3c',
      'kinetik://archetypes/rules',
      'kinetik://ui/taxonomy',
    ]) {
      expect(mcpArticle).toContain(token);
    }

    fireEvent.change(search, { target: { value: 'Next.js' } });
    expect(screen.getByRole('link', { name: 'Adding Kinetik to a Next.js App' })).toBeTruthy();
  });

  it('draws every mermaid block in the docs as an SVG', () => {
    const blocks = DOC_PAGES.flatMap((page) => page.markdown.match(/^```mermaid$/gm) ?? []);
    expect(DOC_PAGES.flatMap((page) => Object.keys(page.diagrams))).toHaveLength(blocks.length);

    window.history.replaceState(null, '', '/docs/concepts/architecture');
    render(<App />);
    const diagram = screen.getByRole('img', { name: 'Kinetik architecture' });
    expect(diagram.textContent).toContain('Pluggable Adapters');
    expect(screen.queryByText('flowchart TB', { exact: false })).toBeNull();
  });

  it('generates llms.txt with all 19 canonical URLs and zero internal VPS details', () => {
    const llms = readFileSync(resolve(process.cwd(), 'public/llms.txt'), 'utf8');
    expect(llms).toContain('# Kinetik');
    expect(llms).toContain('https://kinetik.build/schemas/kinetik.config.v1.json');
    expect(llms).not.toContain('maetek-vps-1');

    expect(DOC_PAGES).toHaveLength(19);
    for (const page of DOC_PAGES) {
      expect(llms).toContain(`https://docs.kinetik.build/docs/${page.slug}`);
      expect(page.markdown).not.toContain('maetek-vps-1');
    }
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

  it('resolves initial views and doc slugs for kinetik.build and docs.kinetik.build', () => {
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

    expect(
      resolveInitialDocSlug(undefined, {
        hostname: 'kinetik.build',
        pathname: '/docs/recipes/surge-pricing',
      }),
    ).toBe('recipes/surge-pricing');
    expect(
      resolveInitialDocSlug(undefined, {
        hostname: 'docs.kinetik.build',
        pathname: '/recipes/nextjs',
      }),
    ).toBe('recipes/nextjs');
    expect(
      resolveInitialDocSlug(undefined, {
        hostname: 'docs.kinetik.build',
        pathname: '/docs/does-not-exist',
      }),
    ).toBe('quickstart');
    expect(
      resolveInitialDocSlug(undefined, {
        hostname: 'kinetik.build',
        pathname: '/docs',
      }),
    ).toBe('quickstart');
  });
});
