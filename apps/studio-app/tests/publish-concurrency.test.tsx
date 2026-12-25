import { type FetchLike, KinetikClientError, createKinetikClient } from '@maetek/kinetik-client';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '@maetek/kinetik-example-rideshare';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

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

async function createInProcessAdminClient() {
  const { kinetik } = await createMetroRideApp({ now: () => '2026-12-22T18:00:00Z' });
  const inProcessFetch: FetchLike = async (input, init) => {
    const { signal: _signal, ...rest } = init ?? {};
    return kinetik.fetch(new Request(input, rest));
  };
  return createKinetikClient({
    baseUrl: 'https://api.kinetik.build',
    tenantId: METRORIDE_TENANT_ID,
    getAuthToken: () => DEMO_TOKENS.admin,
    fetch: inProcessFetch,
  });
}

describe('Studio optimistic concurrency on publish', () => {
  it('passes expectedVersion (and not allowAutoIncrement) on normal publish and increments expectedVersion across edits', async () => {
    const adminClient = await createInProcessAdminClient();
    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    render(<App initialTab="rules" publishClient={adminClient} />);

    // First publish at v1
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('Published');
    });

    expect(upsertProductSpy).toHaveBeenCalledWith(expect.objectContaining({ version: 1 }), {
      expectedVersion: 1,
    });
    expect(upsertRuleSetSpy).toHaveBeenCalledWith(expect.objectContaining({ version: 1 }), {
      expectedVersion: 1,
    });
    expect(upsertWorkflowSpy).toHaveBeenCalledWith(expect.objectContaining({ version: 1 }), {
      expectedVersion: 1,
    });
    expect(upsertProductSpy.mock.calls[0]?.[1]).not.toHaveProperty('allowAutoIncrement');
    expect(upsertRuleSetSpy.mock.calls[0]?.[1]).not.toHaveProperty('allowAutoIncrement');
    expect(upsertWorkflowSpy.mock.calls[0]?.[1]).not.toHaveProperty('allowAutoIncrement');

    // Edit ruleSet and publish -> server bumps ruleSet to v2
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('(v2)');
    });
    expect(upsertRuleSetSpy).toHaveBeenLastCalledWith(expect.objectContaining({ version: 1 }), {
      expectedVersion: 1,
    });

    // Edit again and publish -> Studio now sends expectedVersion: 2 and reaches v3
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('(v3)');
    });
    expect(upsertRuleSetSpy).toHaveBeenLastCalledWith(expect.objectContaining({ version: 2 }), {
      expectedVersion: 2,
    });
  });

  it('surfaces conflict banner on 409 VERSION_CONFLICT without overwriting and reloads latest from server', async () => {
    const adminClient = await createInProcessAdminClient();

    render(<App initialTab="rules" publishClient={adminClient} />);

    // Another admin updates product & ruleSet on the server to v2 while Studio holds v1
    const [remoteProduct] = await adminClient.admin.listProducts();
    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    if (!remoteProduct || !remoteRuleSet) {
      throw new Error('Expected remoteProduct and remoteRuleSet to exist');
    }
    const savedRemoteProduct = await adminClient.admin.upsertProduct(
      { ...remoteProduct, name: 'MetroRide Remote v2' },
      { expectedVersion: remoteProduct.version },
    );
    const savedRemoteRuleSet = await adminClient.admin.upsertRuleSet(
      {
        ...remoteRuleSet,
        rules: [
          ...remoteRuleSet.rules,
          {
            id: 'remote_admin_fee',
            name: 'Remote Admin Fee',
            phase: 'fees_and_taxes',
            priority: 99,
            enabled: true,
            conditions: {},
            actions: [{ type: 'add_fixed', code: 'REMOTE', label: 'Remote Fee', amountMinor: 300 }],
          },
        ],
      },
      { expectedVersion: remoteRuleSet.version },
    );
    expect(savedRemoteProduct.version).toBe(2);
    expect(savedRemoteRuleSet.version).toBe(2);

    // Studio user edits ruleSet locally and attempts to publish with stale v1
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    // Conflict UI appears with Product label and remote v2 is NOT overwritten
    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain('Product:');
    expect(screen.getByRole('alert').textContent).toMatch(/conflict|version/i);
    expect(screen.getByRole('button', { name: 'Reload Latest from Server' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Force Publish Overwrite' })).toBeTruthy();

    const [serverRuleSetAfterConflict] = await adminClient.admin.listRuleSets();
    expect(serverRuleSetAfterConflict).toBeDefined();
    expect(serverRuleSetAfterConflict?.version).toBe(2);
    expect(serverRuleSetAfterConflict?.rules.some((r) => r.id === 'remote_admin_fee')).toBe(true);

    // Reload Latest from Server loads remote v2 definitions and clears conflict banner
    fireEvent.click(screen.getByRole('button', { name: 'Reload Latest from Server' }));
    await waitFor(() => {
      expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
      expect(screen.getByTestId('publish-status').textContent).toContain('Reloaded');
    });
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('Remote Admin Fee');

    // Editing and publishing after reload succeeds with expectedVersion: 2 -> v3
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('(v3)');
    });
  });

  it('retries with allowAutoIncrement: true when Force Publish Overwrite is clicked', async () => {
    const adminClient = await createInProcessAdminClient();
    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    render(<App initialTab="rules" publishClient={adminClient} />);

    // Another admin bumps ruleSet to v2
    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    if (!remoteRuleSet) {
      throw new Error('Expected remoteRuleSet to exist');
    }
    await adminClient.admin.upsertRuleSet(
      { ...remoteRuleSet, name: 'Remote Conflict Name' },
      { expectedVersion: remoteRuleSet.version },
    );

    // Studio user adds a local rule and hits conflict on publish
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain('RuleSet:');

    // Click Force Publish Overwrite -> retries with { allowAutoIncrement: true } and publishes v3
    fireEvent.click(screen.getByRole('button', { name: 'Force Publish Overwrite' }));

    await waitFor(() => {
      expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
      expect(screen.getByTestId('publish-status').textContent).toContain('(v3)');
    });

    expect(upsertProductSpy).toHaveBeenLastCalledWith(expect.anything(), {
      allowAutoIncrement: true,
    });
    expect(upsertRuleSetSpy).toHaveBeenLastCalledWith(expect.anything(), {
      allowAutoIncrement: true,
    });
    expect(upsertWorkflowSpy).toHaveBeenLastCalledWith(expect.anything(), {
      allowAutoIncrement: true,
    });

    const [serverRuleSet] = await adminClient.admin.listRuleSets();
    expect(serverRuleSet).toBeDefined();
    expect(serverRuleSet?.version).toBe(3);
    expect(serverRuleSet?.rules.some((r) => r.id.startsWith('rule_custom_'))).toBe(true);
  });

  it('shows standard error alert without conflict actions for non-conflict publish errors', async () => {
    const adminClient = await createInProcessAdminClient();
    vi.spyOn(adminClient.admin, 'upsertProduct').mockRejectedValue(
      new KinetikClientError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Database unavailable',
      }),
    );

    render(<App initialTab="product" publishClient={adminClient} />);

    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Database unavailable');
    });
    expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload Latest from Server' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Force Publish Overwrite' })).toBeNull();
  });

  it('automatically retries with expectedVersion: null when publishing brand-new definitions (currentVersion: null)', async () => {
    const adminClient = await createInProcessAdminClient();
    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    render(<App initialTab="product" publishClient={adminClient} />);

    // Switch to Coworking Pass template, which is not seeded in createMetroRideApp()
    fireEvent.click(screen.getByRole('button', { name: 'Coworking Pass' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain(
        'Published deskflow-day-pass',
      );
    });
    expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();

    expect(upsertProductSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'prod_deskflow_pass', version: 1 }),
      { expectedVersion: 1 },
    );
    expect(upsertProductSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'prod_deskflow_pass', version: 1 }),
      { expectedVersion: null },
    );
    expect(upsertRuleSetSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'rs_deskflow_pricing', version: 1 }),
      { expectedVersion: 1 },
    );
    expect(upsertRuleSetSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'rs_deskflow_pricing', version: 1 }),
      { expectedVersion: null },
    );
    expect(upsertWorkflowSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'wf_deskflow_booking', version: 1 }),
      { expectedVersion: 1 },
    );
    expect(upsertWorkflowSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'wf_deskflow_booking', version: 1 }),
      { expectedVersion: null },
    );
  });
});
