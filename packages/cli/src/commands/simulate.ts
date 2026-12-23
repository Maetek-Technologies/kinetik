import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CartContextSchema,
  EnvironmentContextSchema,
  type QuoteResult,
  type WorkflowEffect,
  createCheckoutSession,
  evaluatePricing,
  transitionSession,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { z } from 'zod';

const SimulationEventSchema = z.object({
  event: z.string().min(1),
  actor: z.object({
    id: z.string().min(1),
    role: z.enum(['customer', 'operator', 'admin', 'system']),
  }),
  payload: z.record(z.unknown()).optional(),
  idempotencyKey: z.string().min(1).optional(),
  timestamp: z.string().min(1).optional(),
});

export const SimulationInputSchema = z.object({
  product: z.unknown(),
  ruleSet: z.unknown(),
  cart: z.unknown(),
  environment: z.unknown().optional(),
  workflow: z.unknown().optional(),
  session: z
    .object({
      id: z.string().min(1).optional(),
      productId: z.string().min(1).optional(),
      quoteId: z.string().min(1).optional(),
      timestamp: z.string().min(1).optional(),
      initialContext: z.record(z.unknown()).optional(),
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
  error?: {
    message: string;
  };
}

export interface SimulateCommandOptions {
  cwd: string;
  inputPath: string;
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

/** Loads a JSON simulation payload from disk and executes it in-process. */
export function runSimulateCommand(options: SimulateCommandOptions): SimulateResult {
  try {
    const resolvedPath = path.resolve(options.cwd, options.inputPath);
    const raw = JSON.parse(readFileSync(resolvedPath, 'utf8')) as unknown;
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
