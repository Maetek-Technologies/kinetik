import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, runSimulateCommand, runValidateCommand } from '../src';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kinetik-cli-val-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_PRODUCT = {
  id: 'prod_pass',
  tenantId: 'tnt_demo',
  slug: 'day-pass',
  name: 'Day Pass',
  archetype: 'digital',
  baseCurrency: 'USD',
  active: true,
  inputSchema: {
    type: 'object',
    properties: {
      quantity: { type: 'number', minimum: 1 },
    },
    required: ['quantity'],
  },
  fulfillmentConfig: {
    deliveryMethod: 'email',
  },
};

const SAMPLE_RULESET = {
  id: 'rs_pass',
  tenantId: 'tnt_demo',
  name: 'Day Pass Rules',
  version: 1,
  currency: 'USD',
  rules: [
    {
      id: 'base_rate',
      name: 'Base Rate',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: { all: [] },
      actions: [
        {
          type: 'add_per_unit',
          code: 'PASS_UNIT',
          label: 'Day Pass',
          fact: 'inputs.quantity',
          rateMinor: 1500,
        },
      ],
    },
  ],
};

const SAMPLE_WORKFLOW = {
  id: 'wf_pass',
  tenantId: 'tnt_demo',
  name: 'Linear Checkout',
  version: 1,
  initialState: 'Pay',
  states: {
    Pay: {
      id: 'Pay',
      label: 'Pay',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Pay' },
      transitions: [
        {
          event: 'SUBMIT_PAYMENT',
          target: 'Receipt',
          allowedActors: ['customer'],
          effects: [{ type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    Receipt: {
      id: 'Receipt',
      label: 'Receipt',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Receipt' },
      transitions: [],
    },
  },
};

describe('validate & simulate commands', () => {
  it('validates domain directories and emits clean JSON via runCli --json', async () => {
    const dir = makeTempDir();
    mkdirSync(path.join(dir, 'config/products'), { recursive: true });
    mkdirSync(path.join(dir, 'config/rulesets'), { recursive: true });
    mkdirSync(path.join(dir, 'config/workflows'), { recursive: true });
    mkdirSync(path.join(dir, 'config/screens'), { recursive: true });

    writeFileSync(path.join(dir, 'config/products/pass.json'), JSON.stringify(SAMPLE_PRODUCT));
    writeFileSync(path.join(dir, 'config/rulesets/pass.json'), JSON.stringify(SAMPLE_RULESET));
    writeFileSync(path.join(dir, 'config/workflows/pass.json'), JSON.stringify(SAMPLE_WORKFLOW));
    writeFileSync(
      path.join(dir, 'config/screens/home.mobile.json'),
      JSON.stringify({
        id: 'home-mobile',
        title: 'Home',
        target: 'mobile',
        patterns: ['bottom_sheet', 'floating_action_button'],
        minTouchTargetPx: 48,
      }),
    );

    const validOut: string[] = [];
    const exitOk = await runCli(['validate', '--json'], {
      cwd: dir,
      stdout: (chunk) => validOut.push(chunk),
    });
    expect(exitOk).toBe(0);
    const parsedOk = JSON.parse(validOut.join('')) as { ok: boolean; checkedFiles: number };
    expect(parsedOk.ok).toBe(true);
    expect(parsedOk.checkedFiles).toBe(4);
    expect(validOut.join('')).not.toContain('\x1b[');

    // Add a workflow with a dangling transition and verify failure
    const badWorkflow = {
      ...SAMPLE_WORKFLOW,
      states: {
        Pay: {
          ...SAMPLE_WORKFLOW.states.Pay,
          transitions: [
            {
              event: 'BROKEN',
              target: 'NonExistent',
              allowedActors: ['customer'],
              effects: [],
            },
          ],
        },
      },
    };
    const badFile = path.join(dir, 'config/workflows/bad.json');
    writeFileSync(badFile, JSON.stringify(badWorkflow));

    const result = runValidateCommand({ cwd: dir, file: badFile, kind: 'workflow' });
    expect(result.ok).toBe(false);
    expect(result.results[0]?.issues.length).toBeGreaterThan(0);
  });

  it('runs deterministic pricing and workflow simulation in-process', () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, 'sim.json');
    writeFileSync(
      inputPath,
      JSON.stringify({
        product: SAMPLE_PRODUCT,
        ruleSet: SAMPLE_RULESET,
        cart: { inputs: { quantity: 3 } },
        environment: { timestamp: '2026-12-23T15:00:00.000Z' },
        workflow: SAMPLE_WORKFLOW,
        events: [
          {
            event: 'SUBMIT_PAYMENT',
            actor: { id: 'cust_1', role: 'customer' },
            idempotencyKey: 'sim_key_1',
          },
        ],
      }),
    );

    const sim = runSimulateCommand({ cwd: dir, inputPath });
    expect(sim.ok).toBe(true);
    expect(sim.quote?.eligible).toBe(true);
    expect(sim.quote?.totalMinor).toBe(4500);
    expect(sim.workflowRun?.initialState).toBe('Pay');
    expect(sim.workflowRun?.finalState).toBe('Receipt');
    expect(sim.workflowRun?.steps[0]?.effects.map((e) => e.type)).toEqual(['CAPTURE_PAYMENT']);
  });
});
