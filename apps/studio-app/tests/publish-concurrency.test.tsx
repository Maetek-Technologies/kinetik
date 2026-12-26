import { type FetchLike, KinetikClientError, createKinetikClient } from '@maetek/kinetik-client';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '@maetek/kinetik-example-rideshare';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { detectPublishConflicts } from '../src/utils/publish-diff';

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
  vi.restoreAllMocks();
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

  it('aborts pre-flight without discarding local edits and requires two-step confirmation for Discard Local & Reload Latest', async () => {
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

    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    // Studio user edits ruleSet locally and attempts to publish with stale v1
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    // Conflict UI appears with Product & RuleSet diffs and ZERO upsert calls ran
    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    const banner = screen.getByTestId('publish-conflict-banner');
    expect(banner.textContent).toContain('Product:');
    expect(banner.textContent).toContain('RuleSet:');
    expect(banner.textContent).toContain('local v1 vs remote v2');
    expect(banner.textContent).toContain('remote_admin_fee');
    expect(upsertProductSpy).not.toHaveBeenCalled();
    expect(upsertRuleSetSpy).not.toHaveBeenCalled();
    expect(upsertWorkflowSpy).not.toHaveBeenCalled();

    expect(
      screen.getByRole('button', { name: 'Rebase My Changes onto Latest Versions' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy My Changes (JSON)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Discard Local & Reload Latest' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Force Publish Overwrite' })).toBeTruthy();

    const [serverRuleSetAfterConflict] = await adminClient.admin.listRuleSets();
    expect(serverRuleSetAfterConflict).toBeDefined();
    expect(serverRuleSetAfterConflict?.version).toBe(2);
    expect(serverRuleSetAfterConflict?.rules.some((r) => r.id === 'remote_admin_fee')).toBe(true);

    // First click opens in-app confirmation prompt and preserves local edits
    fireEvent.click(screen.getByRole('button', { name: 'Discard Local & Reload Latest' }));
    expect(screen.getByTestId('conflict-confirm-prompt')).toBeTruthy();
    expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    expect(screen.getByTestId('rule-sandbox').textContent).not.toContain('Remote Admin Fee');
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('rule_custom_');

    // Cancel closes the confirmation prompt without discarding
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('conflict-confirm-prompt')).toBeNull();
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('rule_custom_');

    // Second confirmation click loads remote v2 definitions and clears conflict banner
    fireEvent.click(screen.getByRole('button', { name: 'Discard Local & Reload Latest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Discard & Reload' }));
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

  it('aborts pre-flight before calling upsertProduct when RuleSet is stale', async () => {
    const adminClient = await createInProcessAdminClient();

    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    if (!remoteRuleSet) {
      throw new Error('Expected remoteRuleSet to exist');
    }
    await adminClient.admin.upsertRuleSet(
      { ...remoteRuleSet, name: 'Remote RuleSet v2' },
      { expectedVersion: remoteRuleSet.version },
    );

    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    render(<App initialTab="rules" publishClient={adminClient} />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(upsertProductSpy).toHaveBeenCalledTimes(0);
    expect(upsertRuleSetSpy).toHaveBeenCalledTimes(0);
    expect(upsertWorkflowSpy).toHaveBeenCalledTimes(0);
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain('RuleSet:');
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('rule_custom_');
  });

  it('aborts pre-flight before calling upsertProduct or upsertRuleSet when Workflow is stale', async () => {
    const adminClient = await createInProcessAdminClient();

    const [remoteWorkflow] = await adminClient.admin.listWorkflows();
    if (!remoteWorkflow) {
      throw new Error('Expected remoteWorkflow to exist');
    }
    await adminClient.admin.upsertWorkflow(
      { ...remoteWorkflow, name: 'Remote Workflow v2' },
      { expectedVersion: remoteWorkflow.version },
    );

    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    render(<App initialTab="workflow" publishClient={adminClient} />);

    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(upsertProductSpy).toHaveBeenCalledTimes(0);
    expect(upsertRuleSetSpy).toHaveBeenCalledTimes(0);
    expect(upsertWorkflowSpy).toHaveBeenCalledTimes(0);
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain('Workflow:');
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain(
      'Remote Workflow v2',
    );
  });

  it('renders human-readable diffs for product fields, pricing rule IDs, and workflow state IDs plus JSON comparison', async () => {
    const adminClient = await createInProcessAdminClient();
    const [remoteProduct] = await adminClient.admin.listProducts();
    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    const [remoteWorkflow] = await adminClient.admin.listWorkflows();
    if (!remoteProduct || !remoteRuleSet || !remoteWorkflow) {
      throw new Error('Expected seeded MetroRide artifacts on server');
    }

    const firstRule = remoteRuleSet.rules[0];
    if (!firstRule) {
      throw new Error('Expected at least one rule in remoteRuleSet');
    }
    const firstStateId = Object.keys(remoteWorkflow.states)[0];
    const firstState = firstStateId ? remoteWorkflow.states[firstStateId] : undefined;
    if (!firstStateId || !firstState) {
      throw new Error('Expected at least one state in remoteWorkflow');
    }

    await adminClient.admin.upsertProduct(
      {
        ...remoteProduct,
        name: 'MetroRide Remote Renamed',
        active: false,
      },
      { expectedVersion: remoteProduct.version },
    );
    await adminClient.admin.upsertRuleSet(
      {
        ...remoteRuleSet,
        name: 'MetroRide Remote Rules',
        rules: [
          { ...firstRule, priority: firstRule.priority + 10 },
          ...remoteRuleSet.rules.slice(1),
          {
            id: 'remote_surge_cap',
            name: 'Remote Surge Cap',
            phase: 'fees_and_taxes',
            priority: 80,
            enabled: true,
            conditions: {},
            actions: [{ type: 'add_fixed', code: 'CAP', label: 'Cap Fee', amountMinor: 150 }],
          },
        ],
      },
      { expectedVersion: remoteRuleSet.version },
    );
    await adminClient.admin.upsertWorkflow(
      {
        ...remoteWorkflow,
        name: 'MetroRide Remote Workflow',
        states: {
          ...remoteWorkflow.states,
          [firstStateId]: {
            ...firstState,
            label: `${firstState.label} (Remote)`,
            transitions: [
              ...firstState.transitions,
              {
                event: 'FLAG_REVIEW',
                target: 'remote_review_hold',
                allowedActors: ['admin'],
              },
            ],
          },
          remote_review_hold: {
            id: 'remote_review_hold',
            label: 'Remote Review Hold',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
            transitions: [],
          },
        },
      },
      { expectedVersion: remoteWorkflow.version },
    );

    render(<App initialTab="rules" publishClient={adminClient} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });

    const bannerText = screen.getByTestId('publish-conflict-banner').textContent ?? '';
    // Product diffs
    expect(bannerText).toContain('name:');
    expect(bannerText).toContain('active:');
    // RuleSet diffs (added local rule, remote-only rule, modified rule)
    expect(bannerText).toMatch(/rule rule_custom_.*: added locally/);
    expect(bannerText).toContain('rule remote_surge_cap: removed locally / only on server');
    expect(bannerText).toContain(`rule ${firstRule.id}: modified`);
    // Workflow diffs (remote-only state, modified state)
    expect(bannerText).toContain('state remote_review_hold: removed locally / only on server');
    expect(bannerText).toContain(`state ${firstStateId}: modified`);
    // Collapsible JSON comparison
    expect(bannerText).toContain(`Compare JSON (${remoteProduct.id})`);
    expect(bannerText).toContain('MetroRide Remote Renamed');

    // Pure diff helper ignores object key ordering differences
    const reorderedRule = Object.fromEntries(Object.entries(firstRule).reverse());
    const noDiffWhenReordered = detectPublishConflicts(
      [remoteProduct],
      { ...remoteRuleSet, version: 1, rules: [reorderedRule as typeof firstRule] },
      remoteWorkflow,
      [remoteProduct],
      [{ ...remoteRuleSet, version: 2, rules: [firstRule] }],
      [remoteWorkflow],
    );
    expect(noDiffWhenReordered[0]?.diffLines).toEqual(['version: local v1 vs remote v2']);
  });

  it('Rebase My Changes onto Latest Versions updates versions while preserving local edits and enables clean publish', async () => {
    const adminClient = await createInProcessAdminClient();
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');

    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    if (!remoteRuleSet) {
      throw new Error('Expected remoteRuleSet to exist');
    }
    await adminClient.admin.upsertRuleSet(
      { ...remoteRuleSet, name: 'Server RuleSet v2' },
      { expectedVersion: remoteRuleSet.version },
    );

    render(<App initialTab="rules" publishClient={adminClient} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Rebase My Changes onto Latest Versions' }));
    await waitFor(() => {
      expect(screen.queryByTestId('publish-conflict-banner')).toBeNull();
      expect(screen.getByTestId('publish-status').textContent).toContain('Rebased local changes');
    });

    // Local added rule is preserved intact after rebase
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('rule_custom_');

    // Subsequent publish uses expectedVersion: 2 and advances to v3 cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));
    await waitFor(() => {
      expect(screen.getByTestId('publish-status').textContent).toContain('(v3)');
    });
    expect(upsertRuleSetSpy).toHaveBeenLastCalledWith(expect.objectContaining({ version: 2 }), {
      expectedVersion: 2,
    });
    const [serverRuleSet] = await adminClient.admin.listRuleSets();
    expect(serverRuleSet?.version).toBe(3);
    expect(serverRuleSet?.rules.some((r) => r.id.startsWith('rule_custom_'))).toBe(true);
  });

  it('Copy My Changes (JSON) writes workspace JSON to clipboard and falls back to inline textarea when unavailable', async () => {
    const adminClient = await createInProcessAdminClient();
    const [remoteRuleSet] = await adminClient.admin.listRuleSets();
    if (!remoteRuleSet) {
      throw new Error('Expected remoteRuleSet to exist');
    }
    await adminClient.admin.upsertRuleSet(
      { ...remoteRuleSet, name: 'Server RuleSet v2' },
      { expectedVersion: remoteRuleSet.version },
    );

    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      render(<App initialTab="rules" publishClient={adminClient} />);
      fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
      fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

      await waitFor(() => {
        expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
      });

      // Clipboard success path
      fireEvent.click(screen.getByRole('button', { name: 'Copy My Changes (JSON)' }));
      await waitFor(() => {
        expect(screen.getByTestId('conflict-copy-status').textContent).toContain('Copied');
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedPayload = JSON.parse(writeText.mock.calls[0]?.[0] as string) as {
        products: unknown[];
        ruleSet: { rules: Array<{ id: string }> };
        workflow: unknown;
      };
      expect(Array.isArray(copiedPayload.products)).toBe(true);
      expect(copiedPayload.ruleSet.rules.some((r) => r.id.startsWith('rule_custom_'))).toBe(true);
      expect(copiedPayload.workflow).toBeTruthy();
      expect(screen.queryByTestId('conflict-copy-fallback')).toBeNull();

      // Clipboard rejection fallback path
      writeText.mockRejectedValueOnce(new Error('Permission denied'));
      fireEvent.click(screen.getByRole('button', { name: 'Copy My Changes (JSON)' }));
      await waitFor(() => {
        expect(screen.getByTestId('conflict-copy-status').textContent).toContain(
          'Clipboard unavailable',
        );
        expect(screen.getByTestId('conflict-copy-fallback')).toBeTruthy();
      });
      const fallbackEl = screen.getByTestId('conflict-copy-fallback') as HTMLTextAreaElement;
      expect(fallbackEl.value).toContain('rule_custom_');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  });

  it('requires two-step confirmation before retrying with allowAutoIncrement: true on Force Publish Overwrite', async () => {
    const adminClient = await createInProcessAdminClient();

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

    const upsertProductSpy = vi.spyOn(adminClient.admin, 'upsertProduct');
    const upsertRuleSetSpy = vi.spyOn(adminClient.admin, 'upsertRuleSet');
    const upsertWorkflowSpy = vi.spyOn(adminClient.admin, 'upsertWorkflow');

    // Studio user adds a local rule and hits conflict on publish
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('publish-conflict-banner').textContent).toContain('RuleSet:');

    // First click opens confirmation prompt and does NOT overwrite server
    fireEvent.click(screen.getByRole('button', { name: 'Force Publish Overwrite' }));
    expect(screen.getByTestId('conflict-confirm-prompt')).toBeTruthy();
    expect(upsertProductSpy).not.toHaveBeenCalled();
    expect(upsertRuleSetSpy).not.toHaveBeenCalled();
    expect(upsertWorkflowSpy).not.toHaveBeenCalled();

    // Second confirmation click retries with { allowAutoIncrement: true } and publishes v3
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Force Overwrite' }));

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

  it('populates the structured diff UI on a residual TOCTOU 409 VERSION_CONFLICT during upsert', async () => {
    const adminClient = await createInProcessAdminClient();
    const originalUpsertRuleSet = adminClient.admin.upsertRuleSet.bind(adminClient.admin);
    let injectedRace = false;

    vi.spyOn(adminClient.admin, 'upsertRuleSet').mockImplementation(async (ruleSet, opts) => {
      if (!injectedRace) {
        injectedRace = true;
        // Simulate another admin racing in between pre-flight list and upsertRuleSet
        await originalUpsertRuleSet(
          { ...ruleSet, name: 'TOCTOU Remote v2' },
          { expectedVersion: ruleSet.version },
        );
      }
      return originalUpsertRuleSet(ruleSet, opts);
    });

    render(<App initialTab="rules" publishClient={adminClient} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Server' }));

    await waitFor(() => {
      expect(screen.getByTestId('publish-conflict-banner')).toBeTruthy();
    });

    const bannerText = screen.getByTestId('publish-conflict-banner').textContent ?? '';
    expect(bannerText).toContain('RuleSet:');
    expect(bannerText).toContain('local v1 vs remote v2');
    expect(bannerText).toContain('TOCTOU Remote v2');
    expect(screen.getByTestId('rule-sandbox').textContent).toContain('rule_custom_');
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
    expect(
      screen.queryByRole('button', { name: 'Rebase My Changes onto Latest Versions' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy My Changes (JSON)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard Local & Reload Latest' })).toBeNull();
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
