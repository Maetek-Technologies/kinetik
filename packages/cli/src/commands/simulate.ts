import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CartContextSchema,
  EnvironmentContextSchema,
  type MonotonicityCheck,
  type QuoteResult,
  type RuleInvariantReport,
  type RuleInvariantScenario,
  type RuleRegressionReport,
  type WorkflowEffect,
  checkRuleInvariants,
  compareRuleSetRegression,
  createCheckoutSession,
  evaluatePricing,
  transitionSession,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { z } from 'zod';
import { collectCustomEffectNames } from './validate';

const SimulationEventSchema = z.object({
  event: z.string().min(1),
  actor: z.object({
    id: z.string().min(1),
    role: z.enum(['customer', 'operator', 'admin', 'system']),
  }),
  payload: z.record(z.string(), z.unknown()).optional(),
  idempotencyKey: z.string().min(1).optional(),
  timestamp: z.string().min(1).optional(),
});

export const SimulationInputSchema = z.object({
  product: z.unknown(),
  ruleSet: z.unknown(),
  cart: z.unknown(),
  environment: z.unknown().optional(),
  workflow: z.unknown().optional(),
  registeredCustomEffects: z.array(z.string()).optional(),
  session: z
    .object({
      id: z.string().min(1).optional(),
      productId: z.string().min(1).optional(),
      quoteId: z.string().min(1).optional(),
      timestamp: z.string().min(1).optional(),
      initialContext: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  events: z.array(SimulationEventSchema).optional(),
});

export interface SimulatedTransitionStep {
  event: string;
  fromState: string;
  toState: string;
  effects: WorkflowEffect[];
}

export interface WorkflowSimulationSummary {
  initialState: string;
  finalState: string;
  steps: SimulatedTransitionStep[];
  requiredCustomEffects: string[];
  error?: {
    event: string;
    message: string;
  };
}

export interface SimulateResult {
  ok: boolean;
  command: 'simulate';
  quote?: QuoteResult;
  workflowRun?: WorkflowSimulationSummary;
  invariants?: RuleInvariantReport;
  regression?: RuleRegressionReport;
  error?: {
    message: string;
  };
}

export interface SimulateCommandOptions {
  cwd: string;
  inputPath: string;
  invariants?: boolean;
  candidatePath?: string;
  maxDeltaMinor?: number;
  maxDeltaPercent?: number;
}

/**
 * Evaluates pricing rules and optional workflow transitions strictly in-process
 * using `@maetek/kinetik-core` with zero server startup.
 */
export function runSimulateInProcess(input: unknown): SimulateResult {
  try {
    const spec = SimulationInputSchema.parse(input);
    const product = validateProduct(spec.product);
    const ruleSet = validateRuleSet(spec.ruleSet);
    const cart = CartContextSchema.parse(spec.cart);
    const environment = EnvironmentContextSchema.parse(
      spec.environment ?? { timestamp: '2026-01-01T12:00:00.000Z' },
    );

    const quote = evaluatePricing(product, cart, environment, ruleSet);

    if (!spec.workflow) {
      return {
        ok: true,
        command: 'simulate',
        quote,
      };
    }

    const workflow = validateWorkflow(spec.workflow);
    const customEffects = collectCustomEffectNames(workflow, spec.registeredCustomEffects);
    if (customEffects.issues.length > 0) {
      const summaryMessage = customEffects.issues
        .map((issue) => `${issue.code} (${issue.path}): ${issue.message}`)
        .join('; ');
      return {
        ok: false,
        command: 'simulate',
        quote,
        workflowRun: {
          initialState: workflow.initialState,
          finalState: workflow.initialState,
          steps: [],
          requiredCustomEffects: customEffects.requiredCustomEffects,
          error: {
            event: '$workflow',
            message: summaryMessage,
          },
        },
        error: {
          message: summaryMessage,
        },
      };
    }

    const timestamp = spec.session?.timestamp ?? environment.timestamp;
    const { session: initialSession } = createCheckoutSession(workflow, {
      id: spec.session?.id ?? 'sim_session_1',
      productId: spec.session?.productId ?? product.id,
      quoteId: spec.session?.quoteId ?? 'sim_quote_1',
      timestamp,
      initialContext: {
        currency: quote.currency,
        quotedTotalMinor: quote.totalMinor,
        ...(spec.session?.initialContext ?? {}),
      },
    });

    let currentSession = initialSession;
    const steps: SimulatedTransitionStep[] = [];

    for (const step of spec.events ?? []) {
      const fromState = currentSession.currentState;
      try {
        const result = transitionSession(workflow, currentSession, {
          event: step.event,
          actor: step.actor,
          payload: step.payload,
          idempotencyKey: step.idempotencyKey,
          timestamp: step.timestamp ?? timestamp,
        });
        currentSession = result.session;
        steps.push({
          event: step.event,
          fromState,
          toState: result.transition.target,
          effects: result.effectsToExecute,
        });
      } catch (error) {
        return {
          ok: false,
          command: 'simulate',
          quote,
          workflowRun: {
            initialState: initialSession.currentState,
            finalState: currentSession.currentState,
            steps,
            requiredCustomEffects: customEffects.requiredCustomEffects,
            error: {
              event: step.event,
              message: error instanceof Error ? error.message : String(error),
            },
          },
        };
      }
    }

    return {
      ok: true,
      command: 'simulate',
      quote,
      workflowRun: {
        initialState: initialSession.currentState,
        finalState: currentSession.currentState,
        steps,
        requiredCustomEffects: customEffects.requiredCustomEffects,
      },
    };
  } catch (error) {
    return {
      ok: false,
      command: 'simulate',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

const InvariantInputSchema = z.object({
  product: z.unknown(),
  ruleSet: z.unknown(),
  scenarios: z.array(
    z.object({
      id: z.string().min(1),
      description: z.string().optional(),
      cart: z.record(z.string(), z.unknown()),
      environment: z.record(z.string(), z.unknown()).optional(),
      expectEligible: z.boolean().optional(),
      minTotalMinor: z.number().int().optional(),
      maxTotalMinor: z.number().int().optional(),
    }),
  ),
  options: z
    .object({
      requireNonNegativeTotals: z.boolean().optional(),
      requireLineItemSumMatch: z.boolean().optional(),
      monotonicity: z
        .array(
          z.object({
            lowerScenarioId: z.string().min(1),
            higherScenarioId: z.string().min(1),
            allowEqual: z.boolean().optional(),
            label: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** Runs rule invariant checks across a scenario matrix strictly in-process. */
export function runInvariantsInProcess(input: unknown): SimulateResult {
  try {
    const spec = InvariantInputSchema.parse(input);
    const product = validateProduct(spec.product);
    const ruleSet = validateRuleSet(spec.ruleSet);
    const scenarios: RuleInvariantScenario[] = spec.scenarios.map((s) => ({
      id: s.id,
      description: s.description,
      cart: CartContextSchema.parse(s.cart),
      environment: s.environment ? EnvironmentContextSchema.parse(s.environment) : undefined,
      expectEligible: s.expectEligible,
      minTotalMinor: s.minTotalMinor,
      maxTotalMinor: s.maxTotalMinor,
    }));
    const report = checkRuleInvariants(product, ruleSet, scenarios, {
      requireNonNegativeTotals: spec.options?.requireNonNegativeTotals,
      requireLineItemSumMatch: spec.options?.requireLineItemSumMatch,
      monotonicity: spec.options?.monotonicity as MonotonicityCheck[] | undefined,
    });
    return {
      ok: report.ok,
      command: 'simulate',
      invariants: report,
    };
  } catch (error) {
    return {
      ok: false,
      command: 'simulate',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** Runs baseline-vs-candidate ruleset regression testing across a batch of scenarios. */
export function runRegressionInProcess(
  input: unknown,
  candidateRuleSetDoc: unknown,
  options?: { maxDeltaMinor?: number; maxDeltaPercent?: number },
): SimulateResult {
  try {
    const spec = InvariantInputSchema.parse(input);
    const product = validateProduct(spec.product);
    const baselineRuleSet = validateRuleSet(spec.ruleSet);
    const candidateRuleSet = validateRuleSet(candidateRuleSetDoc);
    const scenarios: RuleInvariantScenario[] = spec.scenarios.map((s) => ({
      id: s.id,
      description: s.description,
      cart: CartContextSchema.parse(s.cart),
      environment: s.environment ? EnvironmentContextSchema.parse(s.environment) : undefined,
      expectEligible: s.expectEligible,
      minTotalMinor: s.minTotalMinor,
      maxTotalMinor: s.maxTotalMinor,
    }));
    const report = compareRuleSetRegression(product, baselineRuleSet, candidateRuleSet, scenarios, {
      maxDeltaMinor: options?.maxDeltaMinor,
      maxDeltaPercent: options?.maxDeltaPercent,
    });
    return {
      ok: report.ok,
      command: 'simulate',
      regression: report,
    };
  } catch (error) {
    return {
      ok: false,
      command: 'simulate',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** Loads a JSON simulation payload from disk and executes it in-process. */
export function runSimulateCommand(options: SimulateCommandOptions): SimulateResult {
  try {
    const resolvedPath = path.resolve(options.cwd, options.inputPath);
    const raw = JSON.parse(readFileSync(resolvedPath, 'utf8')) as unknown;
    if (options.candidatePath) {
      const candidateRaw = JSON.parse(
        readFileSync(path.resolve(options.cwd, options.candidatePath), 'utf8'),
      ) as unknown;
      return runRegressionInProcess(raw, candidateRaw, {
        maxDeltaMinor: options.maxDeltaMinor,
        maxDeltaPercent: options.maxDeltaPercent,
      });
    }
    if (options.invariants) {
      return runInvariantsInProcess(raw);
    }
    return runSimulateInProcess(raw);
  } catch (error) {
    return {
      ok: false,
      command: 'simulate',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
