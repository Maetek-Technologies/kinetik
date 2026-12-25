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

export const ConditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.object({
    all: z.array(z.union([RuleConditionSchema, ConditionGroupSchema])).optional(),
    any: z.array(z.union([RuleConditionSchema, ConditionGroupSchema])).optional(),
    not: z.union([RuleConditionSchema, ConditionGroupSchema]).optional(),
  }),
);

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

export const CommerceRuleSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    phase: PricingPhaseSchema,
    priority: z.number().int().default(0),
    enabled: z.boolean().default(true),
    conditions: ConditionGroupSchema,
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

export type CommerceRule = z.infer<typeof CommerceRuleSchema>;

export const RuleSetSchema = z
  .object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    name: z.string().min(1),
    version: z.number().int().positive().default(1),
    currency: CurrencyCodeSchema,
    roundingMode: RoundingModeSchema.default('half_even'),
    rules: z.array(CommerceRuleSchema),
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

export type RuleSet = z.infer<typeof RuleSetSchema>;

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
