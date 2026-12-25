import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  runCli,
  runSimulateCommand,
  runSimulateInProcess,
  runValidateCommand,
  validateDomainDocument,
} from '../src';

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

  it('resolves domain directories relative to configPath directory even when invoked from another cwd', async () => {
    const projectDir = makeTempDir();
    const unrelatedCwd = makeTempDir();

    mkdirSync(path.join(projectDir, 'domain/products'), { recursive: true });
    mkdirSync(path.join(projectDir, 'domain/rulesets'), { recursive: true });
    mkdirSync(path.join(projectDir, 'domain/workflows'), { recursive: true });
    mkdirSync(path.join(projectDir, 'domain/screens'), { recursive: true });

    writeFileSync(
      path.join(projectDir, 'kinetik.config.json'),
      JSON.stringify({
        name: 'remote-workspace',
        domain: {
          productsDir: 'domain/products',
          ruleSetsDir: 'domain/rulesets',
          workflowsDir: 'domain/workflows',
          screensDir: 'domain/screens',
        },
      }),
    );
    writeFileSync(
      path.join(projectDir, 'domain/products/pass.json'),
      JSON.stringify(SAMPLE_PRODUCT),
    );
    writeFileSync(
      path.join(projectDir, 'domain/rulesets/pass.json'),
      JSON.stringify(SAMPLE_RULESET),
    );
    writeFileSync(
      path.join(projectDir, 'domain/workflows/pass.json'),
      JSON.stringify(SAMPLE_WORKFLOW),
    );
    writeFileSync(
      path.join(projectDir, 'domain/screens/home.mobile.json'),
      JSON.stringify({
        id: 'home-mobile',
        title: 'Home',
        target: 'mobile',
        patterns: ['bottom_sheet', 'floating_action_button'],
        minTouchTargetPx: 48,
      }),
    );

    const relConfigPath = path.relative(unrelatedCwd, path.join(projectDir, 'kinetik.config.json'));

    const result = runValidateCommand({
      cwd: unrelatedCwd,
      configPath: relConfigPath,
    });
    expect(result.ok).toBe(true);
    expect(result.checkedFiles).toBe(5);
    expect(result.validCount).toBe(5);
    expect(result.invalidCount).toBe(0);
    expect(result.warnings).toEqual([]);

    const cliOut: string[] = [];
    const exitCode = await runCli(['validate', '--config', relConfigPath, '--json'], {
      cwd: unrelatedCwd,
      stdout: (chunk) => cliOut.push(chunk),
    });
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(cliOut.join('')) as {
      ok: boolean;
      checkedFiles: number;
      warnings: unknown[];
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.checkedFiles).toBe(5);
    expect(parsed.warnings).toEqual([]);
  });

  it('emits warnings for missing or empty configured domain directories and fails under strict: true', async () => {
    const projectDir = makeTempDir();
    const unrelatedCwd = makeTempDir();

    mkdirSync(path.join(projectDir, 'domain/products'), { recursive: true });
    mkdirSync(path.join(projectDir, 'domain/rulesets'), { recursive: true });
    // domain/rulesets is intentionally empty; domain/workflows and domain/screens are intentionally missing

    writeFileSync(
      path.join(projectDir, 'kinetik.config.json'),
      JSON.stringify({
        name: 'partial-workspace',
        domain: {
          productsDir: 'domain/products',
          ruleSetsDir: 'domain/rulesets',
          workflowsDir: 'domain/workflows',
          screensDir: 'domain/screens',
        },
      }),
    );
    writeFileSync(
      path.join(projectDir, 'domain/products/pass.json'),
      JSON.stringify(SAMPLE_PRODUCT),
    );

    const relConfigPath = path.relative(unrelatedCwd, path.join(projectDir, 'kinetik.config.json'));

    const nonStrict = runValidateCommand({
      cwd: unrelatedCwd,
      configPath: relConfigPath,
    });
    expect(nonStrict.ok).toBe(true);
    expect(nonStrict.checkedFiles).toBe(2);
    expect(nonStrict.warnings).toHaveLength(3);
    expect(nonStrict.warnings.map((w) => w.code).sort()).toEqual([
      'DOMAIN_DIR_EMPTY',
      'DOMAIN_DIR_MISSING',
      'DOMAIN_DIR_MISSING',
    ]);

    const strictResult = runValidateCommand({
      cwd: unrelatedCwd,
      configPath: relConfigPath,
      strict: true,
    });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.warnings).toHaveLength(3);

    const cliOut: string[] = [];
    const exitStrict = await runCli(['validate', '--config', relConfigPath, '--strict', '--json'], {
      cwd: unrelatedCwd,
      stdout: (chunk) => cliOut.push(chunk),
    });
    expect(exitStrict).toBe(1);
    const parsedStrict = JSON.parse(cliOut.join('')) as {
      ok: boolean;
      warnings: Array<{ code: string }>;
    };
    expect(parsedStrict.ok).toBe(false);
    expect(parsedStrict.warnings).toHaveLength(3);
  });

  it('lists requiredCustomEffects on workflow validation and simulation, rejects missing params.name with MISSING_CUSTOM_EFFECT_NAME, and flags unknown handlers against registeredCustomEffects', () => {
    const customWorkflow = {
      ...SAMPLE_WORKFLOW,
      states: {
        Pay: {
          ...SAMPLE_WORKFLOW.states.Pay,
          onEnterEffects: [{ type: 'CUSTOM', params: { name: 'fraudScreen' } }],
          onExitEffects: [{ type: 'CUSTOM', params: { name: 'auditStepExit' } }],
          transitions: [
            {
              event: 'SUBMIT_PAYMENT',
              target: 'Receipt',
              allowedActors: ['customer'],
              effects: [
                { type: 'CAPTURE_PAYMENT' },
                { type: 'CUSTOM', params: { name: 'notifyWebhook' } },
                { type: 'CUSTOM', params: { name: 'fraudScreen' } },
              ],
            },
          ],
        },
        Receipt: SAMPLE_WORKFLOW.states.Receipt,
      },
    };

    const docVal = validateDomainDocument('workflow', customWorkflow);
    expect(docVal.valid).toBe(true);
    expect(docVal.requiredCustomEffects).toEqual(['auditStepExit', 'fraudScreen', 'notifyWebhook']);

    const sim = runSimulateInProcess({
      product: SAMPLE_PRODUCT,
      ruleSet: SAMPLE_RULESET,
      cart: { inputs: { quantity: 2 } },
      environment: { timestamp: '2026-12-23T15:00:00.000Z' },
      workflow: customWorkflow,
      events: [
        {
          event: 'SUBMIT_PAYMENT',
          actor: { id: 'cust_1', role: 'customer' },
          idempotencyKey: 'sim_custom_1',
        },
      ],
    });
    expect(sim.ok).toBe(true);
    expect(sim.workflowRun?.requiredCustomEffects).toEqual([
      'auditStepExit',
      'fraudScreen',
      'notifyWebhook',
    ]);

    const missingNameWorkflow = {
      ...SAMPLE_WORKFLOW,
      states: {
        Pay: {
          ...SAMPLE_WORKFLOW.states.Pay,
          transitions: [
            {
              event: 'SUBMIT_PAYMENT',
              target: 'Receipt',
              allowedActors: ['customer'],
              effects: [{ type: 'CUSTOM', params: {} }],
            },
          ],
        },
        Receipt: SAMPLE_WORKFLOW.states.Receipt,
      },
    };

    const missingNameVal = validateDomainDocument('workflow', missingNameWorkflow);
    expect(missingNameVal.valid).toBe(false);
    expect(missingNameVal.issues.map((i) => i.code)).toContain('MISSING_CUSTOM_EFFECT_NAME');

    const blankNameWorkflow = {
      ...SAMPLE_WORKFLOW,
      states: {
        Pay: {
          ...SAMPLE_WORKFLOW.states.Pay,
          onEnterEffects: [{ type: 'CUSTOM', params: { name: '   ' } }],
        },
        Receipt: SAMPLE_WORKFLOW.states.Receipt,
      },
    };
    const blankNameVal = validateDomainDocument('workflow', blankNameWorkflow);
    expect(blankNameVal.valid).toBe(false);
    expect(blankNameVal.issues.map((i) => i.code)).toContain('MISSING_CUSTOM_EFFECT_NAME');

    const simMissing = runSimulateInProcess({
      product: SAMPLE_PRODUCT,
      ruleSet: SAMPLE_RULESET,
      cart: { inputs: { quantity: 1 } },
      workflow: missingNameWorkflow,
    });
    expect(simMissing.ok).toBe(false);
    expect(simMissing.error?.message).toContain('MISSING_CUSTOM_EFFECT_NAME');

    // Check against registeredCustomEffects
    const unknownHandlerVal = validateDomainDocument('workflow', customWorkflow, {
      registeredCustomEffects: ['auditStepExit', 'fraudScreen'],
    });
    expect(unknownHandlerVal.valid).toBe(false);
    expect(unknownHandlerVal.requiredCustomEffects).toEqual([
      'auditStepExit',
      'fraudScreen',
      'notifyWebhook',
    ]);
    expect(unknownHandlerVal.issues.map((i) => i.code)).toEqual(['UNKNOWN_CUSTOM_EFFECT']);
    expect(unknownHandlerVal.issues[0]?.message).toContain('notifyWebhook');

    const allRegisteredVal = validateDomainDocument('workflow', customWorkflow, {
      registeredCustomEffects: ['auditStepExit', 'fraudScreen', 'notifyWebhook'],
    });
    expect(allRegisteredVal.valid).toBe(true);
    expect(allRegisteredVal.issues).toEqual([]);

    const dir = makeTempDir();
    const wfPath = path.join(dir, 'custom-wf.json');
    writeFileSync(wfPath, JSON.stringify(customWorkflow));
    const cmdUnknown = runValidateCommand({
      cwd: dir,
      file: wfPath,
      kind: 'workflow',
      registeredCustomEffects: ['fraudScreen'],
    });
    expect(cmdUnknown.ok).toBe(false);
    expect(cmdUnknown.results[0]?.issues.map((i) => i.code)).toEqual([
      'UNKNOWN_CUSTOM_EFFECT',
      'UNKNOWN_CUSTOM_EFFECT',
    ]);
  });
});
