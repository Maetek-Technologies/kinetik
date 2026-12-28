import { z } from 'zod';
import { CurrencyCodeSchema, MinorUnitsSchema, RoundingModeSchema } from '../primitives/money';

export const ConditionOperatorSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'between',
  'exists',
  'within_polygon',
  'within_radius_km',
]);

export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;

export const RuleConditionSchema = z
  .object({
    fact: z.string().min(1, 'Condition fact path must be non-empty'),
    operator: ConditionOperatorSchema,
    value: z.unknown().optional(),
    valueFromFact: z.string().min(1, 'Condition valueFromFact path must be non-empty').optional(),
  })
  .superRefine((condition, ctx) => {
    if (
      condition.operator !== 'exists' &&
      condition.value === undefined &&
      condition.valueFromFact === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: `Condition for operator "${condition.operator}" must provide either "value" or "valueFromFact"`,
      });
    }
  });

export type RuleCondition = z.infer<typeof RuleConditionSchema>;

export interface ConditionGroup {
  all?: Array<RuleCondition | ConditionGroup>;
  any?: Array<RuleCondition | ConditionGroup>;
  not?: RuleCondition | ConditionGroup;
}

/**
 * Condition tree of a definition that is already stored. Unknown keys are dropped, so a malformed
 * node becomes `{}` and always matches: that is how these versions were priced when they were
 * published, and it must not change under running sessions. Use `ConditionGroupSchema` for anything
 * that is about to be published.
 */
export const StoredConditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.object({
    all: z.array(z.union([RuleConditionSchema, StoredConditionGroupSchema])).optional(),
    any: z.array(z.union([RuleConditionSchema, StoredConditionGroupSchema])).optional(),
    not: z.union([RuleConditionSchema, StoredConditionGroupSchema]).optional(),
  }),
);

/** Issue code of a condition tree that Kinetik would misread, usually as "always matches". */
export const MALFORMED_CONDITION_CODE = 'MALFORMED_CONDITION';

export interface ConditionIssue {
  /** Location inside the condition tree; empty for the tree itself. */
  path: (string | number)[];
  code: typeof MALFORMED_CONDITION_CODE;
  message: string;
}

const GROUP_KEYS: ReadonlySet<string> = new Set(['all', 'any', 'not']);
const LEAF_KEYS: ReadonlySet<string> = new Set(['fact', 'operator', 'value', 'valueFromFact']);

function quoteKeys(keys: string[]): string {
  return keys.map((key) => `"${key}"`).join(', ');
}

function collectConditionIssues(
  node: unknown,
  path: (string | number)[],
  issues: ConditionIssue[],
): void {
  const report = (message: string, at: (string | number)[] = path) => {
    issues.push({ path: at, code: MALFORMED_CONDITION_CODE, message });
  };
  const isRoot = path.length === 0;

  if (typeof node !== 'object' || node === null || Array.isArray(node)) {
    report('Expected an object with "all", "any" or "not"');
    return;
  }
  const record = node as Record<string, unknown>;
  // A key set to undefined is the same as a missing key, as in JSON.
  const keys = Object.keys(record).filter((key) => record[key] !== undefined);
  const groupKeys = keys.filter((key) => GROUP_KEYS.has(key));
  const leafKeys = keys.filter((key) => LEAF_KEYS.has(key));
  const unknownKeys = keys.filter((key) => !GROUP_KEYS.has(key) && !LEAF_KEYS.has(key));

  if (keys.length === 0) {
    if (!isRoot) {
      report(
        'An empty condition always matches. Only the top level may be {}; remove this entry or give it a "fact" and an "operator"',
      );
    }
    return;
  }

  if (groupKeys.length > 0) {
    const ignored = [...leafKeys, ...unknownKeys];
    if (ignored.length > 0) {
      report(`${quoteKeys(ignored)} next to ${quoteKeys(groupKeys)} would be ignored`);
    }
    for (const key of ['all', 'any'] as const) {
      const children = record[key];
      if (children === undefined) {
        continue;
      }
      if (!Array.isArray(children)) {
        report(`"${key}" must be a list of conditions`, [...path, key]);
        continue;
      }
      children.forEach((child, index) => {
        collectConditionIssues(child, [...path, key, index], issues);
      });
    }
    if (record.not !== undefined) {
      collectConditionIssues(record.not, [...path, 'not'], issues);
    }
    return;
  }

  if (isRoot) {
    report(
      leafKeys.length > 0
        ? 'A single condition must be wrapped in "all", "any" or "not", for example { "all": [{ "fact": ..., "operator": ..., "value": ... }] }. Unwrapped it would always match'
        : `Unknown key ${quoteKeys(unknownKeys)}: expected "all", "any" or "not". It would be ignored and always match`,
    );
    return;
  }

  if (unknownKeys.length > 0) {
    report(
      `Unknown key ${quoteKeys(unknownKeys)}: a condition has "fact", "operator" and "value" or "valueFromFact"; a group has "all", "any" or "not"`,
    );
  }
  const parsed = RuleConditionSchema.safeParse(record);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      report(
        issue.path[0] === 'operator'
          ? `Unknown operator ${JSON.stringify(record.operator) ?? '(missing)'}. Expected one of: ${ConditionOperatorSchema.options.join(', ')}`
          : issue.message,
        [...path, ...issue.path.map((part) => (typeof part === 'symbol' ? String(part) : part))],
      );
    }
  }
}

/**
 * Lists the parts of a raw condition tree (a rule's `conditions` or a transition's `guard`) that
 * Kinetik would drop or misread. `{}` at the top level means "always" and is fine. Pass the
 * document as written: parsing it with a `Stored*` schema removes the evidence.
 */
export function findConditionIssues(conditions: unknown): ConditionIssue[] {
  const issues: ConditionIssue[] = [];
  collectConditionIssues(conditions, [], issues);
  return issues;
}

/** True for a top-level `{}`, the documented way to say "always". */
export function isUnconditional(conditions: ConditionGroup): boolean {
  return Object.values(conditions).every((value) => value === undefined);
}

/**
 * Condition tree as it may be published. Rejects everything `findConditionIssues` reports, with
 * `MALFORMED_CONDITION` in `params.kinetikCode`.
 */
export const ConditionGroupSchema = z
  .unknown()
  .superRefine((conditions, ctx) => {
    for (const issue of findConditionIssues(conditions)) {
      ctx.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
        params: { kinetikCode: issue.code },
        // Later checks would see the raw tree and report it a second time.
        continue: false,
      });
    }
  })
  .pipe(StoredConditionGroupSchema) as unknown as z.ZodType<ConditionGroup>;

export const PricingPhaseSchema = z.enum([
  'eligibility',
  'base_rate',
  'modifiers',
  'fees_and_taxes',
]);

export type PricingPhase = z.infer<typeof PricingPhaseSchema>;

export const PricingActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('reject'),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
  z.object({
    type: z.literal('add_fixed'),
    code: z.string().min(1),
    label: z.string().min(1),
    amountMinor: MinorUnitsSchema,
  }),
  z.object({
    type: z.literal('add_per_unit'),
    code: z.string().min(1),
    label: z.string().min(1),
    fact: z.string().min(1),
    rateMinor: MinorUnitsSchema,
    minUnits: z.number().finite().min(0).optional(),
    maxUnits: z.number().finite().min(0).optional(),
    roundingMode: RoundingModeSchema.optional(),
  }),
  z.object({
    type: z.literal('multiply_subtotal'),
    code: z.string().min(1),
    label: z.string().min(1),
    factor: z.number().finite().positive('Multiplier factor must be > 0'),
    roundingMode: RoundingModeSchema.optional(),
  }),
  z.object({
    type: z.literal('add_percentage'),
    code: z.string().min(1),
    label: z.string().min(1),
    rate: z.number().finite(),
    basis: z.enum(['subtotal', 'base_rate']).default('subtotal'),
    roundingMode: RoundingModeSchema.optional(),
  }),
  z.object({
    type: z.literal('enforce_minimum'),
    code: z.string().min(1),
    label: z.string().min(1),
    minAmountMinor: MinorUnitsSchema.min(0),
  }),
  z.object({
    type: z.literal('enforce_maximum'),
    code: z.string().min(1),
    label: z.string().min(1),
    maxAmountMinor: MinorUnitsSchema.min(0),
  }),
]);

export type PricingAction = z.infer<typeof PricingActionSchema>;

const buildCommerceRuleSchema = (conditions: z.ZodType<ConditionGroup>) =>
  z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      description: z.string().optional(),
      phase: PricingPhaseSchema,
      priority: z.number().int().default(0),
      enabled: z.boolean().default(true),
      conditions,
      actions: z.array(PricingActionSchema).min(1, 'Rule must define at least one action'),
    })
    .superRefine((rule, ctx) => {
      for (let i = 0; i < rule.actions.length; i += 1) {
        const action = rule.actions[i];
        if (!action) {
          continue;
        }

        if (rule.phase === 'eligibility' && action.type !== 'reject') {
          ctx.addIssue({
            code: 'custom',
            path: ['actions', i, 'type'],
            message: `Eligibility phase rules may only use "reject" actions, received "${action.type}"`,
          });
        }

        if (rule.phase !== 'eligibility' && action.type === 'reject') {
          ctx.addIssue({
            code: 'custom',
            path: ['actions', i, 'type'],
            message: `"reject" actions are only allowed in the "eligibility" phase, not "${rule.phase}"`,
          });
        }

        if (
          action.type === 'add_per_unit' &&
          action.minUnits !== undefined &&
          action.maxUnits !== undefined &&
          action.minUnits > action.maxUnits
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['actions', i, 'minUnits'],
            message: `minUnits (${action.minUnits}) cannot be greater than maxUnits (${action.maxUnits})`,
          });
        }
      }
    });

export const CommerceRuleSchema = buildCommerceRuleSchema(ConditionGroupSchema);

export type CommerceRule = z.infer<typeof CommerceRuleSchema>;

const buildRuleSetSchema = (rule: typeof CommerceRuleSchema) =>
  z
    .object({
      id: z.string().min(1),
      tenantId: z.string().min(1),
      name: z.string().min(1),
      version: z.number().int().positive().default(1),
      currency: CurrencyCodeSchema,
      roundingMode: RoundingModeSchema.default('half_even'),
      rules: z.array(rule),
      metadata: z.record(z.string(), z.unknown()).optional(),
      createdAt: z.string().min(1).optional(),
      createdBy: z.string().min(1).optional(),
    })
    .superRefine((ruleSet, ctx) => {
      const seenIds = new Set<string>();
      for (let i = 0; i < ruleSet.rules.length; i += 1) {
        const rule = ruleSet.rules[i];
        if (!rule) {
          continue;
        }
        if (seenIds.has(rule.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['rules', i, 'id'],
            message: `Duplicate rule id "${rule.id}" in ruleset "${ruleSet.id}"`,
          });
        }
        seenIds.add(rule.id);
      }
    });

/** A ruleset as it may be published. */
export const RuleSetSchema = buildRuleSetSchema(CommerceRuleSchema);

/**
 * Same shape as `RuleSetSchema`, but malformed conditions are read the way they always were
 * instead of being rejected. For ruleset versions read back from storage: quotes and sessions
 * that use them keep their prices (see `auditRuleSetPublishRules`).
 */
export const StoredRuleSetSchema = buildRuleSetSchema(
  buildCommerceRuleSchema(StoredConditionGroupSchema),
);

export type RuleSet = z.infer<typeof RuleSetSchema>;

export interface RuleSetIssue {
  path: string;
  message: string;
  code: string;
}

/**
 * Lists what a stored ruleset version would fail if it were published today (currently
 * `MALFORMED_CONDITION`). Stored versions are not rejected for these.
 */
export function auditRuleSetPublishRules(ruleSet: Pick<RuleSet, 'rules'>): RuleSetIssue[] {
  return ruleSet.rules.flatMap((rule, index) =>
    findConditionIssues(rule.conditions).map((issue) => ({
      path: ['rules', index, 'conditions', ...issue.path].join('.'),
      code: issue.code,
      message: `Rule "${rule.id}": ${issue.message}`,
    })),
  );
}

export const CartContextSchema = z.object({
  quantity: z.number().int().positive().default(1),
  inputs: z.record(z.string(), z.unknown()).default({}),
  metrics: z.record(z.string(), z.unknown()).optional(),
  promoCodes: z.array(z.string()).optional(),
  customer: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type CartContext = z.infer<typeof CartContextSchema>;

export const EnvironmentContextSchema = z.object({
  timestamp: z.string().min(1),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  demandRatio: z.number().finite().min(0).optional(),
  region: z.string().min(1).optional(),
  geofences: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type EnvironmentContext = z.infer<typeof EnvironmentContextSchema>;
