import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type StoredQuote,
  createCheckoutSession,
  evaluatePricing,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_TOOLS, handleMcpRequest, runCli } from '../src';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kinetik-cli-chaos-'));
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

const PRODUCT = validateProduct({
  id: 'prod_ride',
  tenantId: 'tnt_chaos',
  slug: 'ride-chaos',
  name: 'Chaos Ride',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  active: true,
  inputSchema: { type: 'object', properties: {} },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: false,
    supportsLiveMetering: true,
  },
});

const RULESET = validateRuleSet({
  id: 'rs_ride',
  tenantId: 'tnt_chaos',
  name: 'Ride Rules',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'dist',
      name: 'Distance',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_per_unit',
          code: 'DIST',
          label: 'Distance',
          fact: 'metrics.distanceMiles',
          rateMinor: 250,
        },
      ],
    },
  ],
});

const CANDIDATE_RULESET = validateRuleSet({
  ...RULESET,
  version: 2,
  rules: [
    {
      ...RULESET.rules[0],
      actions: [
        {
          type: 'add_per_unit',
          code: 'DIST',
          label: 'Distance',
          fact: 'metrics.distanceMiles',
          rateMinor: 350,
        },
      ],
    },
  ],
});

const WORKFLOW = validateWorkflow({
  id: 'wf_chaos',
  tenantId: 'tnt_chaos',
  name: 'Chaos Flow',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Quote',
      uiStepSchema: { stepType: 'payment_authorization' },
      transitions: [
        {
          event: 'HOLD',
          target: 'Held',
          allowedActors: ['customer'],
          effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
        },
      ],
    },
    Held: {
      id: 'Held',
      label: 'Held',
      uiStepSchema: { stepType: 'live_fulfillment' },
      transitions: [
        {
          event: 'FINISH',
          target: 'Done',
          allowedActors: ['operator'],
          effects: [{ type: 'ASSIGN_OPERATOR' }, { type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    Done: {
      id: 'Done',
      label: 'Done',
      terminal: true,
      uiStepSchema: { stepType: 'receipt' },
    },
  },
});

describe('CLI chaos simulation, invariants, replay, and new MCP tools', () => {
  it('runs kinetik simulate --chaos --json and proves single-charge safety under indeterminate timeouts', async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, 'chaos.json');
    writeFileSync(
      inputPath,
      JSON.stringify({
        product: PRODUCT,
        ruleSet: RULESET,
        cart: { quantity: 1, inputs: {}, metrics: { distanceMiles: 4 } },
        workflow: WORKFLOW,
        events: [
          {
            event: 'HOLD',
            actor: { id: 'rider_1', role: 'customer' },
            payload: { paymentMethodId: 'pm_card' },
          },
          { event: 'FINISH', actor: { id: 'driver_1', role: 'operator' }, payload: {} },
        ],
      }),
    );

    const out: string[] = [];
    const code = await runCli(['simulate', '--input', inputPath, '--chaos', '--json'], {
      cwd: dir,
      stdout: (chunk) => out.push(chunk),
    });

    expect(code).toBe(0);
    const parsed = JSON.parse(out.join(''));
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe('chaos');
    expect(parsed.finalState).toBe('Done');
    expect(parsed.retriesPerformed).toBe(2);
    expect(parsed.paymentIntents).toHaveLength(1);
    expect(parsed.invariants.singleChargePreserved).toBe(true);
  });

  it('runs kinetik simulate --invariants and --candidate regression checks', async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, 'invariants.json');
    const candidatePath = path.join(dir, 'candidate.json');

    writeFileSync(
      inputPath,
      JSON.stringify({
        product: PRODUCT,
        ruleSet: RULESET,
        scenarios: [
          { id: 'short', cart: { quantity: 1, inputs: {}, metrics: { distanceMiles: 2 } } },
          { id: 'long', cart: { quantity: 1, inputs: {}, metrics: { distanceMiles: 10 } } },
        ],
        options: {
          monotonicity: [{ lowerScenarioId: 'short', higherScenarioId: 'long', allowEqual: false }],
        },
      }),
    );
    writeFileSync(candidatePath, JSON.stringify(CANDIDATE_RULESET));

    const outInv: string[] = [];
    expect(
      await runCli(['simulate', '--input', inputPath, '--invariants', '--json'], {
        cwd: dir,
        stdout: (c) => outInv.push(c),
      }),
    ).toBe(0);
    expect(JSON.parse(outInv.join('')).invariants.ok).toBe(true);

    const outReg: string[] = [];
    expect(
      await runCli(
        [
          'simulate',
          '--input',
          inputPath,
          '--candidate',
          candidatePath,
          '--max-delta-minor',
          '100',
          '--json',
        ],
        {
          cwd: dir,
          stdout: (c) => outReg.push(c),
        },
      ),
    ).toBe(1);
    expect(JSON.parse(outReg.join('')).regression.violationCount).toBe(2);
  });

  it('runs kinetik replay --input and exposes 13 MCP tools including replay & invariants', async () => {
    expect(MCP_TOOLS).toHaveLength(13);

    const cart = { quantity: 1, inputs: {}, metrics: { distanceMiles: 4 } };
    const env = { timestamp: '2026-12-24T12:00:00.000Z' };
    const result = evaluatePricing(PRODUCT, cart, env, RULESET);
    const quote: StoredQuote = {
      id: 'qt_r',
      tenantId: 'tnt_chaos',
      productId: PRODUCT.id,
      productSlug: PRODUCT.slug,
      ruleSetId: RULESET.id,
      ruleSetVersion: 1,
      cartContext: cart,
      environmentContext: env,
      result,
      createdAt: env.timestamp,
      expiresAt: '2026-12-24T12:15:00.000Z',
    };
    const { session } = createCheckoutSession(WORKFLOW, {
      id: 'sess_r',
      productId: PRODUCT.id,
      quoteId: quote.id,
      timestamp: env.timestamp,
    });

    const dir = makeTempDir();
    const replayPath = path.join(dir, 'replay.json');
    const candidatePath = path.join(dir, 'cand.json');
    writeFileSync(
      replayPath,
      JSON.stringify({ session, quote, product: PRODUCT, pinnedRuleSet: RULESET }),
    );
    writeFileSync(candidatePath, JSON.stringify(CANDIDATE_RULESET));

    const out: string[] = [];
    const code = await runCli(
      ['replay', '--input', replayPath, '--candidate', candidatePath, '--json'],
      { cwd: dir, stdout: (c) => out.push(c) },
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join(''));
    expect(parsed.replay.initialQuote.deterministicMatch).toBe(true);
    expect(parsed.replay.candidateComparison.initialQuote.deltaMinor).toBe(400);

    // MCP kinetik_replay_pricing
    const mcpReplay = handleMcpRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'kinetik_replay_pricing',
        arguments: {
          session,
          quote,
          product: PRODUCT,
          pinnedRuleSet: RULESET,
          candidateRuleSet: CANDIDATE_RULESET,
        },
      },
    });
    const replayText = (mcpReplay?.result as { content: Array<{ text: string }> }).content[0]?.text;
    expect(JSON.parse(replayText ?? '{}').replay.initialQuote.deterministicMatch).toBe(true);

    // MCP kinetik_check_rule_invariants
    const mcpInv = handleMcpRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'kinetik_check_rule_invariants',
        arguments: {
          product: PRODUCT,
          ruleSet: RULESET,
          scenarios: [{ id: 's1', cart, expectEligible: true }],
        },
      },
    });
    const invText = (mcpInv?.result as { content: Array<{ text: string }> }).content[0]?.text;
    expect(JSON.parse(invText ?? '{}').invariants.ok).toBe(true);
  });
});
