import { type EligibilityRejection, KinetikRuleError, KinetikValidationError } from '../errors';
import {
  GeoPointSchema,
  GeoPolygonSchema,
  isPointInPolygon,
  isPointWithinRadiusKm,
} from '../primitives/geo';
import { type CurrencyCode, multiplyMinorUnits, roundMinorUnits } from '../primitives/money';
import { type Product, ProductSchema } from '../products/schema';
import {
  type CartContext,
  CartContextSchema,
  type CommerceRule,
  type ConditionGroup,
  type EnvironmentContext,
  EnvironmentContextSchema,
  type PricingAction,
  type PricingPhase,
  type RuleCondition,
  type RuleSet,
  RuleSetSchema,
  StoredRuleSetSchema,
} from './schema';

export const PRICING_PHASE_ORDER: readonly PricingPhase[] = [
  'eligibility',
  'base_rate',
  'modifiers',
  'fees_and_taxes',
] as const;

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ConditionEvalDetail {
  fact: string;
  operator: RuleCondition['operator'];
  expected: unknown;
  actual: unknown;
  matched: boolean;
}

export interface ConditionEvaluationResult {
  matched: boolean;
  details: ConditionEvalDetail[];
}

export interface QuoteLineItem {
  code: string;
  label: string;
  amountMinor: number;
  ruleId: string;
  ruleName: string;
  phase: Exclude<PricingPhase, 'eligibility'>;
  metadata?: Record<string, unknown>;
}

export interface RuleTraceEntry {
  ruleId: string;
  ruleName: string;
  phase: PricingPhase;
  priority: number;
  matched: boolean;
  conditionResults: ConditionEvalDetail[];
  lineItemsAdded: QuoteLineItem[];
  rejections: EligibilityRejection[];
  subtotalBeforeMinor: number;
  subtotalAfterMinor: number;
}

export interface QuotePhaseTotals {
  base_rate: number;
  modifiers: number;
  fees_and_taxes: number;
}

export interface QuoteResult {
  eligible: boolean;
  currency: CurrencyCode;
  rejections: EligibilityRejection[];
  lineItems: QuoteLineItem[];
  subtotalMinor: number;
  totalMinor: number;
  phaseTotals: QuotePhaseTotals;
  trace: RuleTraceEntry[];
  ruleSetId: string;
  ruleSetVersion: number;
  productId: string;
  evaluatedAt: string;
}

export function resolveFact(context: Record<string, unknown>, path: string): unknown {
  if (!path) {
    return undefined;
  }

  const segments = path.split('.');
  let current: unknown = context;

  for (const segment of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      return undefined;
    }
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else {
      const record = current as Record<string, unknown>;
      if (!Object.hasOwn(record, segment)) {
        return undefined;
      }
      current = record[segment];
    }
  }

  return current;
}

function isConditionGroup(node: RuleCondition | ConditionGroup): node is ConditionGroup {
  return !('fact' in node && 'operator' in node);
}

function evaluateSingleCondition(
  condition: RuleCondition,
  context: Record<string, unknown>,
): ConditionEvalDetail {
  const actual = resolveFact(context, condition.fact);
  const expected = condition.valueFromFact
    ? resolveFact(context, condition.valueFromFact)
    : condition.value;
  let matched = false;

  switch (condition.operator) {
    case 'eq':
      matched =
        condition.valueFromFact && actual === undefined && expected === undefined
          ? false
          : actual === expected;
      break;
    case 'neq':
      matched =
        condition.valueFromFact && actual === undefined && expected === undefined
          ? false
          : actual !== expected;
      break;
    case 'gt':
      matched =
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        Number.isFinite(actual) &&
        actual > expected;
      break;
    case 'gte':
      matched =
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        Number.isFinite(actual) &&
        actual >= expected;
      break;
    case 'lt':
      matched =
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        Number.isFinite(actual) &&
        actual < expected;
      break;
    case 'lte':
      matched =
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        Number.isFinite(actual) &&
        actual <= expected;
      break;
    case 'in':
      matched = Array.isArray(expected) && expected.includes(actual);
      break;
    case 'not_in':
      matched = Array.isArray(expected) && !expected.includes(actual);
      break;
    case 'between': {
      if (
        typeof actual === 'number' &&
        Number.isFinite(actual) &&
        Array.isArray(expected) &&
        expected.length === 2 &&
        typeof expected[0] === 'number' &&
        typeof expected[1] === 'number'
      ) {
        matched = actual >= expected[0] && actual <= expected[1];
      }
      break;
    }
    case 'exists': {
      const shouldExist = expected === undefined ? true : Boolean(expected);
      const exists = actual !== undefined && actual !== null;
      matched = exists === shouldExist;
      break;
    }
    case 'within_polygon': {
      const point = GeoPointSchema.safeParse(actual);
      let polygonInput: unknown = expected;
      if (typeof expected === 'string') {
        polygonInput = resolveFact(context, expected);
      }
      const polygon = GeoPolygonSchema.safeParse(polygonInput);
      if (point.success && polygon.success) {
        matched = isPointInPolygon(point.data, polygon.data);
      }
      break;
    }
    case 'within_radius_km': {
      const point = GeoPointSchema.safeParse(actual);
      if (
        point.success &&
        expected !== null &&
        typeof expected === 'object' &&
        'center' in expected &&
        'radiusKm' in expected
      ) {
        const spec = expected as { center: unknown; radiusKm: unknown };
        const center = GeoPointSchema.safeParse(spec.center);
        if (center.success && typeof spec.radiusKm === 'number') {
          matched = isPointWithinRadiusKm(point.data, center.data, spec.radiusKm);
        }
      }
      break;
    }
  }

  return {
    fact: condition.fact,
    operator: condition.operator,
    expected,
    actual,
    matched,
  };
}

export function evaluateConditionGroup(
  group: ConditionGroup,
  context: Record<string, unknown>,
): ConditionEvaluationResult {
  const details: ConditionEvalDetail[] = [];

  let allMatched = true;
  if (group.all && group.all.length > 0) {
    for (const node of group.all) {
      if (isConditionGroup(node)) {
        const sub = evaluateConditionGroup(node, context);
        details.push(...sub.details);
        if (!sub.matched) {
          allMatched = false;
        }
      } else {
        const detail = evaluateSingleCondition(node, context);
        details.push(detail);
        if (!detail.matched) {
          allMatched = false;
        }
      }
    }
  }

  let anyMatched = true;
  if (group.any && group.any.length > 0) {
    anyMatched = false;
    for (const node of group.any) {
      if (isConditionGroup(node)) {
        const sub = evaluateConditionGroup(node, context);
        details.push(...sub.details);
        if (sub.matched) {
          anyMatched = true;
        }
      } else {
        const detail = evaluateSingleCondition(node, context);
        details.push(detail);
        if (detail.matched) {
          anyMatched = true;
        }
      }
    }
  }

  let notMatched = true;
  if (group.not !== undefined) {
    if (isConditionGroup(group.not)) {
      const sub = evaluateConditionGroup(group.not, context);
      details.push(...sub.details);
      notMatched = !sub.matched;
    } else {
      const detail = evaluateSingleCondition(group.not, context);
      details.push(detail);
      notMatched = !detail.matched;
    }
  }

  return {
    matched: allMatched && anyMatched && notMatched,
    details,
  };
}

function buildEvaluationContext(
  product: Product,
  cartContext: CartContext,
  environmentContext: EnvironmentContext,
): Record<string, unknown> {
  return {
    product,
    cart: cartContext,
    quantity: cartContext.quantity,
    inputs: cartContext.inputs,
    metrics: cartContext.metrics ?? {},
    promoCodes: cartContext.promoCodes ?? [],
    customer: cartContext.customer ?? {},
    env: environmentContext,
  };
}

function formatZodError(
  label: string,
  issues: {
    path: (string | number | symbol)[];
    message: string;
    code: string;
    params?: Record<string, unknown>;
  }[],
): KinetikValidationError {
  return new KinetikValidationError(
    `Invalid ${label}`,
    issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
      code: typeof issue.params?.kinetikCode === 'string' ? issue.params.kinetikCode : issue.code,
    })),
  );
}

export function validateRuleSet(input: unknown): RuleSet {
  const parsed = RuleSetSchema.safeParse(input);
  if (!parsed.success) {
    throw formatZodError('ruleset definition', parsed.error.issues);
  }
  return parsed.data;
}

export function safeValidateRuleSet(
  input: unknown,
): { success: true; data: RuleSet } | { success: false; error: KinetikValidationError } {
  const parsed = RuleSetSchema.safeParse(input);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }
  return {
    success: false,
    error: formatZodError('ruleset definition', parsed.error.issues),
  };
}

/**
 * Checks a ruleset version that is already stored. A malformed condition is read as before
 * (usually as "always matches") instead of being rejected, so quotes and sessions that use the
 * version keep working. Use `validateRuleSet` for anything that is about to be published, and
 * `auditRuleSetPublishRules` to list what a stored version would fail today.
 */
export function validateStoredRuleSet(input: unknown): RuleSet {
  const parsed = StoredRuleSetSchema.safeParse(input);
  if (!parsed.success) {
    throw formatZodError('ruleset definition', parsed.error.issues);
  }
  return parsed.data;
}

function sortRulesDeterministically(rules: CommerceRule[]): CommerceRule[] {
  return rules
    .map((rule, index) => ({ rule, index }))
    .filter((entry) => entry.rule.enabled)
    .sort((a, b) => a.rule.priority - b.rule.priority || a.index - b.index)
    .map((entry) => entry.rule);
}

function applyPricingAction(
  action: Exclude<PricingAction, { type: 'reject' }>,
  rule: CommerceRule,
  phase: Exclude<PricingPhase, 'eligibility'>,
  context: Record<string, unknown>,
  defaultRounding: RuleSet['roundingMode'],
  currentRunningTotalMinor: number,
  preFeeSubtotalMinor: number,
  baseRateTotalMinor: number,
): QuoteLineItem | null {
  switch (action.type) {
    case 'add_fixed': {
      return {
        code: action.code,
        label: action.label,
        amountMinor: action.amountMinor,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
      };
    }
    case 'add_per_unit': {
      const rawUnits = resolveFact(context, action.fact);
      if (typeof rawUnits !== 'number' || !Number.isFinite(rawUnits)) {
        throw new KinetikRuleError(
          'INVALID_METRIC_FACT',
          `Rule "${rule.id}" expected numeric fact "${action.fact}" for add_per_unit action "${action.code}"`,
          { ruleId: rule.id, fact: action.fact, actual: rawUnits },
        );
      }

      if (rawUnits < 0) {
        throw new KinetikRuleError(
          'INVALID_METRIC_FACT',
          `Rule "${rule.id}" received a negative value for fact "${action.fact}" in add_per_unit action "${action.code}"`,
          { ruleId: rule.id, fact: action.fact, actual: rawUnits },
        );
      }

      let units = rawUnits;
      if (action.minUnits !== undefined && units < action.minUnits) {
        units = action.minUnits;
      }
      if (action.maxUnits !== undefined && units > action.maxUnits) {
        units = action.maxUnits;
      }

      const mode = action.roundingMode ?? defaultRounding;
      const amountMinor = roundMinorUnits(units * action.rateMinor, mode);

      return {
        code: action.code,
        label: action.label,
        amountMinor,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        metadata: {
          fact: action.fact,
          rawUnits,
          billedUnits: units,
          rateMinor: action.rateMinor,
          roundingMode: mode,
        },
      };
    }
    case 'multiply_subtotal': {
      const mode = action.roundingMode ?? defaultRounding;
      const nextSubtotal = multiplyMinorUnits(currentRunningTotalMinor, action.factor, mode);
      const delta = nextSubtotal - currentRunningTotalMinor;
      return {
        code: action.code,
        label: action.label,
        amountMinor: delta,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        metadata: {
          factor: action.factor,
          basisMinor: currentRunningTotalMinor,
          roundingMode: mode,
        },
      };
    }
    case 'add_percentage': {
      const mode = action.roundingMode ?? defaultRounding;
      const basisMinor = action.basis === 'base_rate' ? baseRateTotalMinor : preFeeSubtotalMinor;
      const amountMinor = multiplyMinorUnits(basisMinor, action.rate, mode);
      return {
        code: action.code,
        label: action.label,
        amountMinor,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        metadata: {
          rate: action.rate,
          basis: action.basis,
          basisMinor,
          roundingMode: mode,
        },
      };
    }
    case 'enforce_minimum': {
      if (currentRunningTotalMinor >= action.minAmountMinor) {
        return null;
      }
      return {
        code: action.code,
        label: action.label,
        amountMinor: action.minAmountMinor - currentRunningTotalMinor,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        metadata: {
          minAmountMinor: action.minAmountMinor,
          previousMinor: currentRunningTotalMinor,
        },
      };
    }
    case 'enforce_maximum': {
      if (currentRunningTotalMinor <= action.maxAmountMinor) {
        return null;
      }
      return {
        code: action.code,
        label: action.label,
        amountMinor: action.maxAmountMinor - currentRunningTotalMinor,
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        metadata: {
          maxAmountMinor: action.maxAmountMinor,
          previousMinor: currentRunningTotalMinor,
        },
      };
    }
  }
}

export interface EvaluatePricingOptions {
  skipEligibility?: boolean;
}

export function evaluatePricing(
  productInput: Product,
  cartContextInput: CartContext,
  environmentContextInput: EnvironmentContext,
  ruleSetInput: RuleSet,
  options?: EvaluatePricingOptions,
): QuoteResult {
  const productParsed = ProductSchema.safeParse(productInput);
  if (!productParsed.success) {
    throw formatZodError('product definition', productParsed.error.issues);
  }
  const cartParsed = CartContextSchema.safeParse(cartContextInput);
  if (!cartParsed.success) {
    throw formatZodError('cart context', cartParsed.error.issues);
  }
  const envParsed = EnvironmentContextSchema.safeParse(environmentContextInput);
  if (!envParsed.success) {
    throw formatZodError('environment context', envParsed.error.issues);
  }
  // The ruleset comes from storage or was validated by the caller; see validateStoredRuleSet.
  const ruleSetParsed = StoredRuleSetSchema.safeParse(ruleSetInput);
  if (!ruleSetParsed.success) {
    throw formatZodError('ruleset definition', ruleSetParsed.error.issues);
  }

  const product = productParsed.data;
  const cartContext = cartParsed.data;
  const environmentContext = envParsed.data;
  const ruleSet = ruleSetParsed.data;

  if (product.baseCurrency !== ruleSet.currency) {
    throw new KinetikRuleError(
      'CURRENCY_MISMATCH',
      `Product currency "${product.baseCurrency}" does not match ruleset currency "${ruleSet.currency}"`,
      {
        productId: product.id,
        productCurrency: product.baseCurrency,
        ruleSetId: ruleSet.id,
        ruleSetCurrency: ruleSet.currency,
      },
    );
  }

  const evaluationContext = buildEvaluationContext(product, cartContext, environmentContext);
  const trace: RuleTraceEntry[] = [];
  const rejections: EligibilityRejection[] = [];
  const lineItems: QuoteLineItem[] = [];
  const phaseTotals: QuotePhaseTotals = {
    base_rate: 0,
    modifiers: 0,
    fees_and_taxes: 0,
  };

  let runningTotalMinor = 0;

  // Phase 1: Eligibility — evaluate all enabled eligibility rules to capture every rejection.
  if (options?.skipEligibility !== true) {
    const eligibilityRules = sortRulesDeterministically(
      ruleSet.rules.filter((rule) => rule.phase === 'eligibility'),
    );

    for (const rule of eligibilityRules) {
      const condResult = evaluateConditionGroup(rule.conditions, evaluationContext);
      const ruleRejections: EligibilityRejection[] = [];

      if (condResult.matched) {
        for (const action of rule.actions) {
          if (action.type === 'reject') {
            const rejection: EligibilityRejection = {
              code: action.code,
              message: action.message,
              ruleId: rule.id,
              ruleName: rule.name,
            };
            ruleRejections.push(rejection);
            rejections.push(rejection);
          }
        }
      }

      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        phase: 'eligibility',
        priority: rule.priority,
        matched: condResult.matched,
        conditionResults: condResult.details,
        lineItemsAdded: [],
        rejections: ruleRejections,
        subtotalBeforeMinor: 0,
        subtotalAfterMinor: 0,
      });
    }

    if (rejections.length > 0) {
      return {
        eligible: false,
        currency: ruleSet.currency,
        rejections,
        lineItems: [],
        subtotalMinor: 0,
        totalMinor: 0,
        phaseTotals: { base_rate: 0, modifiers: 0, fees_and_taxes: 0 },
        trace,
        ruleSetId: ruleSet.id,
        ruleSetVersion: ruleSet.version,
        productId: product.id,
        evaluatedAt: environmentContext.timestamp,
      };
    }
  }

  // Phases 2–4: base_rate -> modifiers -> fees_and_taxes
  const pricingPhases: readonly Exclude<PricingPhase, 'eligibility'>[] = [
    'base_rate',
    'modifiers',
    'fees_and_taxes',
  ];

  for (const phase of pricingPhases) {
    const phaseRules = sortRulesDeterministically(
      ruleSet.rules.filter((rule) => rule.phase === phase),
    );

    for (const rule of phaseRules) {
      const subtotalBeforeMinor = runningTotalMinor;
      const condResult = evaluateConditionGroup(rule.conditions, evaluationContext);
      const lineItemsAdded: QuoteLineItem[] = [];

      if (condResult.matched) {
        for (const action of rule.actions) {
          if (action.type === 'reject') {
            continue;
          }
          const item = applyPricingAction(
            action,
            rule,
            phase,
            evaluationContext,
            ruleSet.roundingMode,
            runningTotalMinor,
            phaseTotals.base_rate + phaseTotals.modifiers,
            phaseTotals.base_rate,
          );
          if (item !== null) {
            lineItemsAdded.push(item);
            lineItems.push(item);
            phaseTotals[phase] += item.amountMinor;
            runningTotalMinor += item.amountMinor;
          }
        }
      }

      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        phase,
        priority: rule.priority,
        matched: condResult.matched,
        conditionResults: condResult.details,
        lineItemsAdded,
        rejections: [],
        subtotalBeforeMinor,
        subtotalAfterMinor: runningTotalMinor,
      });
    }
  }

  const subtotalMinor = phaseTotals.base_rate + phaseTotals.modifiers;
  const totalMinor = subtotalMinor + phaseTotals.fees_and_taxes;

  return {
    eligible: true,
    currency: ruleSet.currency,
    rejections: [],
    lineItems,
    subtotalMinor,
    totalMinor,
    phaseTotals,
    trace,
    ruleSetId: ruleSet.id,
    ruleSetVersion: ruleSet.version,
    productId: product.id,
    evaluatedAt: environmentContext.timestamp,
  };
}

export const RuleEngine = {
  evaluate: evaluatePricing,
  validateRuleSet,
  safeValidateRuleSet,
  validateStoredRuleSet,
  evaluateConditionGroup,
  resolveFact,
} as const;
