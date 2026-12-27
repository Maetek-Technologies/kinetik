import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutWorkflow, OnDemandService, RuleSet } from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
  metrorideXlProduct,
} from '@maetek/kinetik-example-rideshare';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, STUDIO_STORAGE_KEY } from '../src/App';
import { MobileSimulator } from '../src/components/MobileSimulator';
import { RuleSandbox } from '../src/components/RuleSandbox';
import { WorkflowEditor } from '../src/components/WorkflowEditor';

function encodeBase64Url(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createTimeoutAndCustomEffectWorkflow(): CheckoutWorkflow {
  return {
    id: 'wf_sim_upgrade',
    tenantId: METRORIDE_TENANT_ID,
    name: 'Timeout & Custom Effect Flow',
    version: 1,
    initialState: 'Pending',
    states: {
      Pending: {
        id: 'Pending',
        label: 'Pending',
        terminal: false,
        timeout: {
          afterSeconds: 120,
          event: 'AUTO_EXPIRE',
        },
        uiStepSchema: { stepType: 'collect_inputs', title: 'Pending confirmation' },
        transitions: [
          {
            event: 'RUN_CUSTOM',
            target: 'Confirmed',
            allowedActors: ['customer', 'admin'],
            effects: [{ type: 'CUSTOM', params: { name: 'notify_partner_webhook' } }],
          },
          {
            event: 'ADMIN_APPROVE',
            target: 'Confirmed',
            allowedActors: ['admin'],
          },
          {
            event: 'AUTO_EXPIRE',
            target: 'Expired',
            allowedActors: ['system'],
          },
        ],
      },
      Confirmed: {
        id: 'Confirmed',
        label: 'Confirmed',
        terminal: true,
        uiStepSchema: { stepType: 'receipt', title: 'Confirmed' },
        transitions: [],
      },
      Expired: {
        id: 'Expired',
        label: 'Expired',
        terminal: true,
        uiStepSchema: { stepType: 'cancelled', title: 'Expired' },
        transitions: [],
      },
    },
  };
}

function ControlledWorkflowEditor({ initial }: { initial: CheckoutWorkflow }) {
  const [workflow, setWorkflow] = useState(initial);
  return <WorkflowEditor workflow={workflow} onChange={setWorkflow} />;
}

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

describe('Task 19: MobileSimulator upgrades', () => {
  it('offers Admin actor, stubs unknown CUSTOM effects with visible warning banner, displays stateTimeoutAt, and triggers timeout sweep', async () => {
    const workflow = createTimeoutAndCustomEffectWorkflow();
    const product: OnDemandService = {
      ...metrorideStandardProduct,
      defaultWorkflowId: workflow.id,
    };

    const { unmount } = render(
      <MobileSimulator product={product} ruleSet={metrorideRuleSet} workflow={workflow} />,
    );

    // Admin actor button is present
    expect(screen.getByRole('button', { name: 'Admin' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Launch Simulated Session' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('Pending');
    });

    // Displays stateTimeoutAt deadline for the current state
    expect(screen.getByTestId('sim-state-timeout').textContent).toContain('2026-12-22T18:02:00');

    // Switching to Admin reveals ADMIN_APPROVE
    fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
    await waitFor(() => {
      expect(screen.getByText('Acting as: admin')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'ADMIN_APPROVE' })).toBeTruthy();
    });

    // Running an unregistered CUSTOM effect stubs safely and shows warning banner in trace
    fireEvent.click(screen.getByRole('button', { name: 'RUN_CUSTOM' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('Confirmed');
      expect(screen.getByTestId('sim-custom-effect-warnings').textContent).toContain(
        'Stubbed custom effect: notify_partner_webhook',
      );
    });

    // Unmount and relaunch to test Trigger Timeout / Sweep on Pending state
    unmount();
    render(<MobileSimulator product={product} ruleSet={metrorideRuleSet} workflow={workflow} />);

    fireEvent.click(screen.getByRole('button', { name: 'Launch Simulated Session' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('Pending');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Timeout / Sweep' }));
    await waitFor(() => {
      expect(screen.getByTestId('sim-current-state').textContent).toBe('Expired');
      expect(screen.getByTestId('sim-sweep-result').textContent).toContain('fired 1');
    });
  });
});

describe('Task 19: WorkflowEditor timeout badges and editing', () => {
  it('renders timeout badges on SVG nodes and lets authors add, edit, validate, and remove node.timeout', () => {
    const workflow = createTimeoutAndCustomEffectWorkflow();
    render(<ControlledWorkflowEditor initial={workflow} />);

    // Pending node already has a 120s timeout badge
    expect(screen.getByTestId('graph-node-timeout-Pending').textContent).toContain('120s');

    // Inspect Pending and edit timeout event to an invalid non-system event -> validation issue
    fireEvent.click(screen.getByTestId('graph-node-Pending'));
    const afterInput = screen.getByLabelText('Timeout After (seconds)');
    const eventInput = screen.getByLabelText('Timeout Event');
    fireEvent.change(afterInput, { target: { value: '45' } });
    expect(screen.getByTestId('graph-node-timeout-Pending').textContent).toContain('45s');

    fireEvent.change(eventInput, { target: { value: 'BAD_TIMEOUT_EVENT' } });
    expect(screen.getByTestId('workflow-issues').textContent).toContain('INVALID_TIMEOUT_EVENT');

    // Fix back to valid system event
    fireEvent.change(eventInput, { target: { value: 'AUTO_EXPIRE' } });
    expect(screen.queryByTestId('workflow-issues')).toBeNull();

    // Remove timeout -> badge disappears
    fireEvent.click(screen.getByRole('button', { name: 'Remove Timeout' }));
    expect(screen.queryByTestId('graph-node-timeout-Pending')).toBeNull();

    // Add timeout back
    fireEvent.click(screen.getByRole('button', { name: 'Add Timeout' }));
    expect(screen.getByTestId('graph-node-timeout-Pending')).toBeTruthy();
  });
});

describe('Task 19: RuleSandbox pricing facts and Vehicle Tier binding', () => {
  it('exposes customer attributes, promoCodes, demandRatio, and environment JSON facts and evaluates rules against them', () => {
    const rulesWithFacts: RuleSet = {
      ...metrorideRuleSet,
      rules: [
        ...metrorideRuleSet.rules,
        {
          id: 'mod_vip_promo',
          name: 'VIP promo discount',
          phase: 'fees_and_taxes',
          priority: 99,
          enabled: true,
          conditions: {
            all: [
              { fact: 'customer.loyaltyTier', operator: 'eq', value: 'gold' },
              { fact: 'promoCodes.0', operator: 'eq', value: 'SAVE10' },
              { fact: 'env.demandRatio', operator: 'gte', value: 1.5 },
              { fact: 'env.region', operator: 'eq', value: 'sf-downtown' },
            ],
          },
          actions: [
            {
              type: 'add_fixed',
              code: 'VIP_SAVE',
              label: 'VIP fact match credit',
              amountMinor: -200,
            },
          ],
        },
        {
          id: 'mod_late_night_env',
          name: 'Late night env override credit',
          phase: 'fees_and_taxes',
          priority: 100,
          enabled: true,
          conditions: {
            all: [{ fact: 'env.hourOfDay', operator: 'eq', value: 22 }],
          },
          actions: [
            {
              type: 'add_fixed',
              code: 'LATE_NIGHT',
              label: 'Late night env credit',
              amountMinor: -100,
            },
          ],
        },
      ],
    };

    render(
      <RuleSandbox
        product={metrorideStandardProduct}
        ruleSet={rulesWithFacts}
        onChange={() => {}}
      />,
    );

    // Base price without matching facts: $18.13
    expect(screen.getByText('$18.13')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Promo Codes'), { target: { value: 'SAVE10, EXTRA' } });
    fireEvent.change(screen.getByLabelText('Demand Ratio'), { target: { value: '1.8' } });
    fireEvent.change(screen.getByLabelText('Customer Attributes (JSON)'), {
      target: { value: '{"loyaltyTier":"gold"}' },
    });
    fireEvent.change(screen.getByLabelText('Environment Facts (JSON)'), {
      target: { value: '{"region":"sf-downtown"}' },
    });

    // Credit -$2.00 lowers total from $18.13 -> $16.13
    expect(screen.getByText('$16.13')).toBeTruthy();

    // Environment JSON hourOfDay overrides form default (14 -> 22), and array geofences is ignored
    fireEvent.change(screen.getByLabelText('Environment Facts (JSON)'), {
      target: { value: '{"region":"sf-downtown","hourOfDay":22,"geofences":["invalid"]}' },
    });
    expect(screen.getByText('$15.13')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    // Invalid JSON shows inline alert instead of crashing
    fireEvent.change(screen.getByLabelText('Customer Attributes (JSON)'), {
      target: { value: '{broken' },
    });
    expect(screen.getByRole('alert').textContent).toMatch(/customer|json/i);
  });

  it('binds Vehicle Tier select options dynamically from the product inputSchema / serviceTiers', () => {
    const customTierProduct: OnDemandService = {
      ...metrorideStandardProduct,
      id: 'prod_metroride_lux',
      slug: 'metroride-lux',
      name: 'MetroRide Lux',
      inputSchema: {
        ...metrorideStandardProduct.inputSchema,
        properties: {
          ...metrorideStandardProduct.inputSchema.properties,
          vehicleTier: {
            type: 'string',
            enum: ['standard', 'xl', 'lux'],
            title: 'Vehicle Tier',
            'x-kinetik-widget': 'tier_select',
          },
        },
      },
      fulfillmentConfig: {
        ...metrorideStandardProduct.fulfillmentConfig,
        serviceTiers: [
          { code: 'standard', label: 'Standard', capacity: 4 },
          { code: 'xl', label: 'XL', capacity: 6 },
          { code: 'lux', label: 'Lux', capacity: 4 },
        ],
      },
    };

    const luxRuleSet: RuleSet = {
      ...metrorideRuleSet,
      rules: [
        ...metrorideRuleSet.rules,
        {
          id: 'mod_lux_fee',
          name: 'Lux tier upgrade',
          phase: 'fees_and_taxes',
          priority: 99,
          enabled: true,
          conditions: {
            all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'lux' }],
          },
          actions: [
            { type: 'add_fixed', code: 'LUX_UPGRADE', label: 'Lux upgrade', amountMinor: 1000 },
          ],
        },
      ],
    };

    render(<RuleSandbox product={customTierProduct} ruleSet={luxRuleSet} onChange={() => {}} />);

    const tierSelect = screen.getByLabelText('Vehicle Tier') as HTMLSelectElement;
    const optionValues = [...tierSelect.options].map((opt) => opt.value);
    expect(optionValues).toEqual(['standard', 'xl', 'lux']);

    fireEvent.change(tierSelect, { target: { value: 'lux' } });
    expect(screen.getByText('Lux upgrade')).toBeTruthy();
    const traceRows = [...screen.getByTestId('rule-trace-table').querySelectorAll('tbody tr')];
    const luxRow = traceRows.find((row) => row.textContent?.includes('mod_lux_fee'));
    const stdRow = traceRows.find((row) => row.textContent?.includes('base_standard'));
    expect(luxRow?.textContent).toContain('Yes');
    expect(stdRow?.textContent).toContain('No');
  });
});

describe('Task 19: App multi-product workspaces and legacy compatibility', () => {
  it('supports Add Product, independent switching, and real multi-product optimistic concurrency conflict handling', async () => {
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

    // Real server bump: metroride-xl advances to v2 while metroride-standard stays v1
    const productsOnServer = await adminClient.admin.listProducts();
    const remoteXl = productsOnServer.find((p) => p.id === metrorideXlProduct.id);
    if (!remoteXl) {
      throw new Error('Expected metroride-xl to exist on server');
    }
    await adminClient.admin.upsertProduct(
      { ...remoteXl, name: 'Remote XL v2' },
      { expectedVersion: remoteXl.version },
    );

    render(<App initialTab="product" publishClient={adminClient} />);

    // Verify Add Product creates an independent variant without mutating the original
    const switcher = screen.getByTestId('product-switcher');
    expect(within(switcher).getByRole('button', { name: 'MetroRide Standard' })).toBeTruthy();
    fireEvent.click(within(switcher).getByRole('button', { name: 'Add Product' }));
    const clonedName = screen.getByLabelText('Name') as HTMLInputElement;
    const clonedSlug = screen.getByLabelText('Slug') as HTMLInputElement;
    expect(clonedSlug.value).not.toBe('metroride-standard');
    fireEvent.change(clonedName, { target: { value: 'MetroRide Custom Variant' } });
    fireEvent.click(within(switcher).getByRole('button', { name: 'MetroRide Standard' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('MetroRide Standard');

    // Import matching multi-product workspace: edited metroride-standard v1 + stale metroride-xl v1
    const editedStandard = { ...metrorideStandardProduct, name: 'MetroRide Standard Edited' };
    fireEvent.click(screen.getByRole('button', { name: 'Import JSON' }));
    fireEvent.change(screen.getByLabelText('Workspace JSON'), {
      target: {
        value: JSON.stringify({
          products: [editedStandard, metrorideXlProduct],
          ruleSet: metrorideRuleSet,
          workflow: metrorideWorkflow,
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load JSON' }));
    await waitFor(() => {
      expect(within(switcher).getByRole('button', { name: 'MetroRide XL' })).toBeTruthy();
    });

    // Publish aborts pre-flight: metroride-standard is NOT partially saved (stays v1), metroride-xl conflicts (v1 vs v2)
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain(
      'Product (metroride-xl):',
    );
    expect(
      within(switcher)
        .getByRole('button', { name: 'MetroRide Standard Edited' })
        .getAttribute('title'),
    ).toBe('metroride-standard (v1)');
    const afterConflictProducts = await adminClient.admin.listProducts();
    expect(afterConflictProducts.find((p) => p.id === metrorideStandardProduct.id)?.version).toBe(
      1,
    );

    // Discard Local & Reload Latest requires confirmation before replacing local edits
    fireEvent.click(screen.getByRole('button', { name: 'Discard Local & Reload Latest' }));
    expect(screen.getByTestId('conflict-confirm-prompt')).toBeTruthy();
    expect(within(switcher).getByRole('button', { name: 'MetroRide XL' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Discard & Reload' }));
    await waitFor(() => {
      expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
      expect(within(switcher).getByRole('button', { name: 'Remote XL v2' })).toBeTruthy();
    });

    // Bump metroride-xl to v3 remotely, edit locally, trigger conflict, then confirm Force Publish Overwrite -> v4
    await adminClient.admin.upsertProduct(
      { ...remoteXl, version: 2, name: 'Remote XL v3' },
      { expectedVersion: 2 },
    );
    fireEvent.click(within(switcher).getByRole('button', { name: 'Remote XL v2' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Studio XL Forced' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain(
      'Product (metroride-xl):',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Force Publish Overwrite' }));
    expect(screen.getByTestId('conflict-confirm-prompt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Force Overwrite' }));
    await waitFor(() => {
      expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
      expect(screen.getByTestId('publish-status').textContent).toContain('Published');
    });
    const afterForce = await adminClient.admin.listProducts();
    const forcedXl = afterForce.find((p) => p.id === metrorideXlProduct.id);
    expect(forcedXl?.version).toBe(4);
    expect(forcedXl?.name).toBe('Studio XL Forced');
  });

  it('accepts legacy single-product JSON import, share link, and localStorage payloads as well as multi-product bundles', async () => {
    const store = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key) => store.get(key) ?? null,
      key: (index) => [...store.keys()][index] ?? null,
      removeItem: (key) => {
        store.delete(key);
      },
      setItem: (key, value) => {
        store.set(key, value);
      },
    };
    const hadLocalStorage = typeof globalThis.localStorage !== 'undefined';
    if (!hadLocalStorage) {
      vi.stubGlobal('localStorage', memoryStorage);
    }

    try {
      // 1. Legacy single-product share link
      const legacyPayload = {
        product: { ...metrorideStandardProduct, name: 'Legacy Shared Ride' },
        ruleSet: metrorideRuleSet,
        workflow: metrorideWorkflow,
      };
      window.history.replaceState(null, '', `/#state=${encodeBase64Url(legacyPayload)}`);
      const { unmount } = render(<App initialTab="product" />);
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Legacy Shared Ride');
      unmount();

      // 2. Legacy single-product localStorage payload
      window.history.replaceState(null, '', '/');
      localStorage.setItem(
        STUDIO_STORAGE_KEY,
        JSON.stringify({
          product: { ...metrorideStandardProduct, name: 'Legacy Stored Ride' },
          ruleSet: metrorideRuleSet,
          workflow: metrorideWorkflow,
        }),
      );
      const view2 = render(<App initialTab="product" />);
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Legacy Stored Ride');

      // 2b. Legacy single-product JSON import via Import drawer
      fireEvent.click(screen.getByRole('button', { name: 'Import JSON' }));
      fireEvent.change(screen.getByLabelText('Workspace JSON'), {
        target: {
          value: JSON.stringify({
            product: { ...metrorideStandardProduct, name: 'Legacy Imported Ride' },
            ruleSet: metrorideRuleSet,
            workflow: metrorideWorkflow,
          }),
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Load JSON' }));
      await waitFor(() => {
        expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
          'Legacy Imported Ride',
        );
      });

      // 3. Multi-product JSON import
      fireEvent.click(screen.getByRole('button', { name: 'Import JSON' }));
      fireEvent.change(screen.getByLabelText('Workspace JSON'), {
        target: {
          value: JSON.stringify({
            products: [metrorideStandardProduct, metrorideXlProduct],
            ruleSet: metrorideRuleSet,
            workflow: metrorideWorkflow,
          }),
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Load JSON' }));

      await waitFor(() => {
        const switcher = screen.getByTestId('product-switcher');
        expect(within(switcher).getByRole('button', { name: 'MetroRide Standard' })).toBeTruthy();
        expect(within(switcher).getByRole('button', { name: 'MetroRide XL' })).toBeTruthy();
      });

      // Saved in an effect, which can run after the DOM already shows the products.
      await waitFor(() => {
        const persisted = JSON.parse(localStorage.getItem(STUDIO_STORAGE_KEY) ?? '{}') as {
          products?: unknown[];
        };
        expect(persisted.products).toHaveLength(2);
      });
      view2.unmount();

      // 4. Multi-product share link restores activeProductIndex
      const multiPayload = {
        products: [metrorideStandardProduct, metrorideXlProduct],
        activeProductIndex: 1,
        ruleSet: metrorideRuleSet,
        workflow: metrorideWorkflow,
      };
      window.history.replaceState(null, '', `/#state=${encodeBase64Url(multiPayload)}`);
      const view3 = render(<App initialTab="product" />);
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('MetroRide XL');
      view3.unmount();
    } finally {
      if (!hadLocalStorage) {
        vi.unstubAllGlobals();
      }
    }
  });
});
