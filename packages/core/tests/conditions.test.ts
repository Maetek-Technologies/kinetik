import { describe, expect, it } from 'vitest';
import {
  type CheckoutWorkflow,
  CheckoutWorkflowSchema,
  ConditionGroupSchema,
  KinetikValidationError,
  type RuleSet,
  RuleSetSchema,
  auditRuleSetPublishRules,
  auditWorkflowPublishRules,
  canTransition,
  createCheckoutSession,
  evaluatePricing,
  findConditionIssues,
  safeValidateRuleSet,
  safeValidateStoredWorkflow,
  safeValidateWorkflow,
  validateRuleSet,
  validateStoredRuleSet,
  validateStoredWorkflow,
  validateWorkflowGraph,
} from '../src/index';
import { metrorideStandardProduct } from './fixtures/metroride';

const LEAF = { fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' };
const NIGHT_LEAF = { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' };

const ruleSet = (conditions: unknown) =>
  ({
    id: 'rs',
    tenantId: metrorideStandardProduct.tenantId,
    name: 'rs',
    version: 1,
    currency: 'USD',
    rules: [
      {
        id: 'xl_fee',
        name: 'XL fee',
        phase: 'base_rate',
        conditions,
        actions: [{ type: 'add_fixed', code: 'XL', label: 'XL', amountMinor: 500 }],
      },
    ],
  }) as unknown as RuleSet;

const workflow = (guard: unknown) =>
  ({
    id: 'wf',
    tenantId: 'tnt',
    name: 'wf',
    version: 1,
    initialState: 'Open',
    states: {
      Open: {
        id: 'Open',
        label: 'Open',
        terminal: false,
        uiStepSchema: { stepType: 'collect_inputs' },
        transitions: [{ event: 'FINISH', target: 'Done', allowedActors: ['operator'], guard }],
      },
      Done: {
        id: 'Done',
        label: 'Done',
        terminal: true,
        uiStepSchema: { stepType: 'receipt' },
        transitions: [],
      },
    },
  }) as unknown as CheckoutWorkflow;

function publishIssues(result: { success: boolean; error?: KinetikValidationError }) {
  return result.error?.issues.map(({ code, path }) => ({ code, path })) ?? [];
}

const price = (definition: RuleSet) =>
  evaluatePricing(
    metrorideStandardProduct,
    { quantity: 1, inputs: { vehicleTier: 'standard' } },
    { timestamp: '2026-12-27T10:00:00.000Z' },
    definition,
  ).totalMinor;

describe('malformed conditions', () => {
  const malformed: [string, unknown, string[]][] = [
    ['a bare condition', LEAF, ['']],
    ['an unknown operator', { all: [{ ...LEAF, operator: 'more_than' }] }, ['.all.0.operator']],
    ['a nested empty condition', { all: [{}] }, ['.all.0']],
    ['an empty "not"', { not: {} }, ['.not']],
    ['an unknown top-level key', { al: [LEAF] }, ['']],
    ['a condition next to a group', { all: [LEAF], ...LEAF }, ['']],
    ['a misspelled group key', { all: [LEAF], nto: LEAF }, ['']],
    [
      'a misspelled value of "exists"',
      { all: [{ fact: 'a', operator: 'exists', valeu: false }] },
      ['.all.0'],
    ],
    ['a missing value', { any: [{ fact: 'a', operator: 'eq' }] }, ['.any.0.value']],
    ['a missing fact', { any: [{ operator: 'eq', value: 1 }] }, ['.any.0.fact']],
    ['a list that is not a list', { all: LEAF }, ['.all']],
    [
      'a deeply nested problem',
      { any: [LEAF, { not: { all: [LEAF, {}] } }] },
      ['.any.1.not.all.1'],
    ],
    ['a list', [LEAF], ['']],
    ['null', null, ['']],
  ];

  it.each(malformed)('refuses to publish %s', (_name, conditions, paths) => {
    expect(publishIssues(safeValidateRuleSet(ruleSet(conditions)))).toEqual(
      paths.map((path) => ({ code: 'MALFORMED_CONDITION', path: `rules.0.conditions${path}` })),
    );
    const guardIssues = paths.map((path) => ({
      code: 'MALFORMED_CONDITION',
      path: `states.Open.transitions.0.guard${path}`,
    }));
    expect(publishIssues(safeValidateWorkflow(workflow(conditions)))).toEqual(guardIssues);
    // Callers such as Studio check an unparsed workflow.
    expect(
      validateWorkflowGraph(workflow(conditions)).map(({ code, path }) => ({ code, path })),
    ).toEqual(guardIssues);
    expect(ConditionGroupSchema.safeParse(conditions).success).toBe(false);
  });

  it.each([
    ['{}', {}],
    ['undefined keys', { all: undefined }],
    ['an empty list', { all: [] }],
    ['nested groups', { all: [LEAF, { any: [LEAF, { not: NIGHT_LEAF }] }], not: LEAF }],
    ['"exists" without a value', { all: [{ fact: 'a', operator: 'exists' }] }],
  ])('accepts %s', (_name, conditions) => {
    expect(findConditionIssues(conditions)).toEqual([]);
    expect(validateRuleSet(ruleSet(conditions)).rules[0]?.conditions).toEqual(conditions);
    expect(safeValidateWorkflow(workflow(conditions)).success).toBe(true);
  });

  it('still requires conditions on a rule and keeps the guard optional', () => {
    expect(publishIssues(safeValidateRuleSet(ruleSet(undefined)))).toHaveLength(1);
    expect(safeValidateWorkflow(workflow(undefined)).success).toBe(true);
  });

  it('explains how to fix a bare condition and keeps the code on the Zod issue', () => {
    const parsed = RuleSetSchema.safeParse(ruleSet(LEAF));
    expect(parsed.error?.issues[0]).toMatchObject({
      message: expect.stringContaining('must be wrapped in "all", "any" or "not"'),
      params: { kinetikCode: 'MALFORMED_CONDITION' },
    });
    expect(CheckoutWorkflowSchema.safeParse(workflow(LEAF)).error?.issues[0]).toMatchObject({
      params: { kinetikCode: 'MALFORMED_CONDITION' },
    });
    expect(() => validateRuleSet(ruleSet(LEAF))).toThrow(KinetikValidationError);
  });
});

describe('stored definitions with malformed conditions', () => {
  it.each([
    ['a bare condition', LEAF, ''],
    ['an unknown operator', { all: [{ ...LEAF, operator: 'more_than' }] }, '.all.0.operator'],
  ])('keeps the price of a ruleset with %s and reports it', (_name, conditions, path) => {
    const stored = ruleSet(conditions);
    expect(price(stored)).toBe(500);
    expect(price(validateStoredRuleSet(stored))).toBe(500);
    expect(auditRuleSetPublishRules(stored)).toEqual([
      expect.objectContaining({
        code: 'MALFORMED_CONDITION',
        path: `rules.0.conditions${path}`,
        message: expect.stringContaining('xl_fee'),
      }),
    ]);
  });

  it('reports what an earlier release saved for an unknown operator', () => {
    expect(auditRuleSetPublishRules(ruleSet({ all: [{}] }))).toHaveLength(1);
    // A bare condition was saved as {}, which cannot be told apart from an intended "always".
    expect(auditRuleSetPublishRules(ruleSet({}))).toEqual([]);
  });

  it('still rejects a stored ruleset that is broken in another way', () => {
    expect(() => validateStoredRuleSet({ ...ruleSet({}), currency: 'x' })).toThrow(
      KinetikValidationError,
    );
  });

  it('keeps sessions running on a workflow with a malformed guard and reports it', () => {
    const stored = workflow(NIGHT_LEAF);
    expect(safeValidateStoredWorkflow(stored).success).toBe(true);
    expect(validateWorkflowGraph(stored, { rules: 'structural' })).toEqual([]);
    expect(auditWorkflowPublishRules(stored)).toEqual(validateWorkflowGraph(stored));
    expect(auditWorkflowPublishRules(stored)).toHaveLength(1);

    const { session } = createCheckoutSession(stored, {
      id: 'ses',
      productId: 'prod',
      timestamp: '2026-12-27T10:00:00.000Z',
    });
    const attempt = { event: 'FINISH', actor: { id: 'drv', role: 'operator' as const } };
    for (const definition of [stored, validateStoredWorkflow(stored)]) {
      expect(canTransition(definition, session, attempt).allowed).toBe(true);
    }
  });
});
