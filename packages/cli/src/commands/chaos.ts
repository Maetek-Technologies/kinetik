import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  type MemoryPaymentFault,
  type MemoryPaymentOperationLogEntry,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  CartContextSchema,
  type CheckoutSession,
  EnvironmentContextSchema,
  type PaymentIntentRecord,
  type QuoteResult,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { createKinetikServer } from '@maetek/kinetik-server';
import { z } from 'zod';

const ChaosFaultSchema = z.object({
  operation: z.enum(['createHold', 'capture', 'releaseHold', 'refund']),
  mode: z.enum([
    'indeterminate_before',
    'indeterminate_after',
    'declined',
    'increment_unavailable',
    'increment_declined',
    'capture_authorized_shortfall',
  ]),
  times: z.number().int().positive().optional(),
  matchSessionId: z.string().min(1).optional(),
  message: z.string().optional(),
});

export const ChaosSimulationInputSchema = z.object({
  product: z.unknown(),
  ruleSet: z.unknown(),
  cart: z.record(z.string(), z.unknown()),
  environment: z.record(z.string(), z.unknown()).optional(),
  workflow: z.unknown(),
  stock: z.record(z.string(), z.number().int().min(0)).optional(),
  faults: z.array(ChaosFaultSchema).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  session: z
    .object({
      initialContext: z.record(z.string(), z.unknown()).optional(),
      timestamp: z.string().min(1).optional(),
    })
    .optional(),
  events: z
    .array(
      z.object({
        event: z.string().min(1),
        actor: z.object({
          id: z.string().min(1),
          role: z.enum(['customer', 'operator', 'admin', 'system']),
        }),
        payload: z.record(z.string(), z.unknown()).optional(),
        idempotencyKey: z.string().min(1).optional(),
      }),
    )
    .default([]),
});

export interface ChaosSimulationResult {
  ok: boolean;
  command: 'simulate';
  mode: 'chaos';
  quote?: QuoteResult;
  finalState?: string;
  retriesPerformed: number;
  faultsInjected: MemoryPaymentFault[];
  paymentIntents: PaymentIntentRecord[];
  operationLog: MemoryPaymentOperationLogEntry[];
  invariants: {
    singleChargePreserved: boolean;
    details: string[];
  };
  error?: {
    event?: string;
    code?: string;
    message: string;
  };
}

const DEFAULT_CHAOS_FAULTS: MemoryPaymentFault[] = [
  { operation: 'createHold', mode: 'indeterminate_after', times: 1 },
  { operation: 'capture', mode: 'indeterminate_after', times: 1 },
];

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Verifies ledger integrity and total captured bounds across single- and multi-intent
 * (hold + shortfall) chaos simulations.
 */
export function evaluateChaosPaymentInvariant(
  session: CheckoutSession | null,
  paymentIntents: readonly PaymentIntentRecord[],
  operationLog: readonly MemoryPaymentOperationLogEntry[],
): { singleChargePreserved: boolean; details: string[] } {
  const capturedIntents = paymentIntents.filter((intent) => intent.status === 'captured');
  const totalCapturedMinor = capturedIntents.reduce(
    (sum, intent) => sum + intent.capturedAmountMinor,
    0,
  );

  const ctx = session?.context ?? {};
  const rawLedger = Array.isArray(ctx.paymentIntents) ? ctx.paymentIntents : [];
  const ledgerEntries = rawLedger.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).paymentIntentId === 'string',
  );

  const usedLedgerIndices = new Set<number>();
  const orphanIntentIds: string[] = [];
  const mismatchedAmountIntentIds: string[] = [];
  for (const intent of capturedIntents) {
    const matchIndex = ledgerEntries.findIndex(
      (entry, idx) => !usedLedgerIndices.has(idx) && entry.paymentIntentId === intent.id,
    );
    if (matchIndex < 0) {
      orphanIntentIds.push(intent.id);
      continue;
    }
    usedLedgerIndices.add(matchIndex);
    const ledgerCaptured = asFiniteNumber(ledgerEntries[matchIndex]?.capturedAmountMinor);
    if (ledgerCaptured !== undefined && ledgerCaptured !== intent.capturedAmountMinor) {
      mismatchedAmountIntentIds.push(intent.id);
    }
  }

  const contextCapturedMinor = asFiniteNumber(ctx.capturedAmountMinor);
  const contextCapturedMatches =
    contextCapturedMinor === undefined || totalCapturedMinor === contextCapturedMinor;

  const rawTipMinor = asFiniteNumber(ctx.tipMinor);
  const tipMinor = rawTipMinor !== undefined && rawTipMinor > 0 ? rawTipMinor : 0;
  const finalChargeMinor = asFiniteNumber(ctx.finalChargeMinor);
  const finalTotalMinor = asFiniteNumber(ctx.finalTotalMinor);
  const quotedTotalMinor = asFiniteNumber(ctx.quotedTotalMinor);
  // `finalChargeMinor` already includes `tipMinor` in effect-executor.ts.
  const expectedTotalDue =
    finalChargeMinor !== undefined
      ? finalChargeMinor
      : finalTotalMinor !== undefined
        ? finalTotalMinor + tipMinor
        : quotedTotalMinor !== undefined
          ? quotedTotalMinor + tipMinor
          : undefined;
  const withinExpectedTotal =
    expectedTotalDue === undefined || totalCapturedMinor <= expectedTotalDue;

  const singleChargePreserved =
    orphanIntentIds.length === 0 &&
    mismatchedAmountIntentIds.length === 0 &&
    contextCapturedMatches &&
    withinExpectedTotal;

  const details = [
    `Total payment intents created: ${paymentIntents.length}`,
    `Captured intents: ${capturedIntents.length}`,
    `Total captured minor: ${totalCapturedMinor}`,
    ...(contextCapturedMinor !== undefined
      ? [`Session captured minor: ${contextCapturedMinor}`]
      : []),
    ...(expectedTotalDue !== undefined ? [`Expected total due minor: ${expectedTotalDue}`] : []),
    ...(orphanIntentIds.length > 0
      ? [`Orphan captured intents missing from session ledger: ${orphanIntentIds.join(', ')}`]
      : []),
    ...(mismatchedAmountIntentIds.length > 0
      ? [
          `Captured amount mismatch between adapter and session ledger: ${mismatchedAmountIntentIds.join(', ')}`,
        ]
      : []),
    ...(!contextCapturedMatches
      ? [
          `Captured total mismatch: adapter=${totalCapturedMinor}, session.context.capturedAmountMinor=${contextCapturedMinor}`,
        ]
      : []),
    ...(!withinExpectedTotal
      ? [
          `Captured total exceeds expected total due: captured=${totalCapturedMinor}, expected=${expectedTotalDue}`,
        ]
      : []),
    `Idempotent cache replays: ${operationLog.filter((entry) => entry.replayedFromCache).length}`,
  ];

  return { singleChargePreserved, details };
}

/**
 * Runs an end-to-end checkout workflow against an in-process `@maetek/kinetik-server`
 * with structured payment faults injected into `MemoryPaymentAdapter`, automatically retrying
 * `PAYMENT_INDETERMINATE` (HTTP 503) with identical idempotency keys to prove single-charge safety.
 */
export async function runChaosSimulation(input: unknown): Promise<ChaosSimulationResult> {
  const faultsInjected: MemoryPaymentFault[] = [];
  let retriesPerformed = 0;

  try {
    const spec = ChaosSimulationInputSchema.parse(input);
    const product = validateProduct(spec.product);
    const ruleSet = validateRuleSet(spec.ruleSet);
    const workflow = validateWorkflow(spec.workflow);
    const cart = CartContextSchema.parse(spec.cart);
    const environment = EnvironmentContextSchema.parse(
      spec.environment ?? { timestamp: '2026-01-01T12:00:00.000Z' },
    );

    const tenantId = product.tenantId;
    const timestamp = spec.session?.timestamp ?? environment.timestamp;
    const faults = spec.faults ?? DEFAULT_CHAOS_FAULTS;
    faultsInjected.push(...faults);

    const storage = new MemoryStorageAdapter();
    const payments = new MemoryPaymentAdapter({ now: () => timestamp, faults });
    const eventBus = new MemoryEventBusAdapter();

    const seededProduct = {
      ...product,
      defaultRuleSetId: product.defaultRuleSetId ?? ruleSet.id,
      defaultWorkflowId: product.defaultWorkflowId ?? workflow.id,
    };

    await storage.saveProduct(tenantId, seededProduct);
    await storage.saveRuleSet(tenantId, ruleSet);
    await storage.saveWorkflow(tenantId, workflow);
    for (const [sku, onHand] of Object.entries(spec.stock ?? {})) {
      await storage.setStockOnHand(tenantId, sku, onHand);
    }

    const server = createKinetikServer({
      storage,
      payments,
      eventBus,
      now: () => timestamp,
      allowClientPricingContext: true,
      transitionLeaseSeconds: 0,
      auth: {
        verifyRequest: (req) => {
          const authHeader = req.headers.get('Authorization') ?? '';
          const match = /^Bearer\s+([^:]+):(.+)$/.exec(authHeader);
          if (!match) {
            return null;
          }
          const role = match[1] as 'customer' | 'operator' | 'admin' | 'system';
          const userId = match[2] ?? 'sim_user';
          return { userId, role, tenantId };
        },
      },
    });

    const firstCustomerEvent = spec.events.find((e) => e.actor.role === 'customer');
    const customerId =
      typeof cart.customer?.id === 'string' && cart.customer.id.length > 0
        ? cart.customer.id
        : (firstCustomerEvent?.actor.id ?? 'sim_customer');

    const quoteRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: {
        Authorization: `Bearer customer:${customerId}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        productId: product.id,
        ruleSetId: ruleSet.id,
        quantity: cart.quantity,
        inputs: cart.inputs,
        metrics: cart.metrics,
        promoCodes: cart.promoCodes,
        customer: cart.customer,
        environment,
        metadata: cart.metadata,
      }),
    });
    const quoteJson = (await quoteRes.json()) as {
      ok: boolean;
      data?: { quote: { id: string; result: QuoteResult } };
      error?: { code: string; message: string };
    };
    if (!quoteRes.ok || !quoteJson.ok || !quoteJson.data) {
      return {
        ok: false,
        command: 'simulate',
        mode: 'chaos',
        retriesPerformed,
        faultsInjected,
        paymentIntents: payments.listIntents(tenantId),
        operationLog: payments.getOperationLog(),
        invariants: {
          singleChargePreserved: true,
          details: ['Quote creation failed before payment'],
        },
        error: {
          code: quoteJson.error?.code,
          message: quoteJson.error?.message ?? `Quote failed (${quoteRes.status})`,
        },
      };
    }

    const quote = quoteJson.data.quote.result;
    const createRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer customer:${customerId}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'chaos_create_session',
      },
      body: JSON.stringify({
        quoteId: quoteJson.data.quote.id,
        workflowId: workflow.id,
        initialContext: spec.session?.initialContext,
      }),
    });
    const createJson = (await createRes.json()) as {
      ok: boolean;
      data?: { session: { id: string; currentState: string } };
      error?: { code: string; message: string };
    };
    if (!createRes.ok || !createJson.ok || !createJson.data) {
      return {
        ok: false,
        command: 'simulate',
        mode: 'chaos',
        quote,
        retriesPerformed,
        faultsInjected,
        paymentIntents: payments.listIntents(tenantId),
        operationLog: payments.getOperationLog(),
        invariants: {
          singleChargePreserved: true,
          details: ['Session creation failed before events'],
        },
        error: {
          code: createJson.error?.code,
          message: createJson.error?.message ?? `Create session failed (${createRes.status})`,
        },
      };
    }

    const sessionId = createJson.data.session.id;
    let finalState = createJson.data.session.currentState;
    const maxRetries = spec.maxRetries ?? 3;

    for (let idx = 0; idx < spec.events.length; idx += 1) {
      const step = spec.events[idx];
      if (!step) {
        continue;
      }
      const idempotencyKey = step.idempotencyKey ?? `chaos_step_${idx}_${step.event}`;
      let succeeded = false;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const eventRes = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${step.actor.role}:${step.actor.id}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            event: step.event,
            payload: step.payload ?? {},
          }),
        });
        const eventJson = (await eventRes.json()) as {
          ok: boolean;
          data?: { session: { currentState: string } };
          error?: { code: string; message: string };
        };

        if (eventRes.ok && eventJson.ok && eventJson.data) {
          finalState = eventJson.data.session.currentState;
          succeeded = true;
          break;
        }

        if (
          eventRes.status === 503 &&
          eventJson.error?.code === 'PAYMENT_INDETERMINATE' &&
          attempt < maxRetries
        ) {
          retriesPerformed += 1;
          continue;
        }

        const intents = payments.listIntents(tenantId);
        const opLog = payments.getOperationLog();
        const currentSession = await storage.getSessionById(tenantId, sessionId);
        const invariants = evaluateChaosPaymentInvariant(currentSession, intents, opLog);
        return {
          ok: false,
          command: 'simulate',
          mode: 'chaos',
          quote,
          finalState,
          retriesPerformed,
          faultsInjected,
          paymentIntents: intents,
          operationLog: opLog,
          invariants,
          error: {
            event: step.event,
            code: eventJson.error?.code,
            message:
              eventJson.error?.message ?? `Event "${step.event}" failed (${eventRes.status})`,
          },
        };
      }

      if (!succeeded) {
        break;
      }
    }

    const paymentIntents = payments.listIntents(tenantId);
    const operationLog = payments.getOperationLog();
    const finalSession = await storage.getSessionById(tenantId, sessionId);
    const invariants = evaluateChaosPaymentInvariant(finalSession, paymentIntents, operationLog);

    return {
      ok: invariants.singleChargePreserved,
      command: 'simulate',
      mode: 'chaos',
      quote,
      finalState,
      retriesPerformed,
      faultsInjected,
      paymentIntents,
      operationLog,
      invariants,
    };
  } catch (error) {
    return {
      ok: false,
      command: 'simulate',
      mode: 'chaos',
      retriesPerformed,
      faultsInjected,
      paymentIntents: [],
      operationLog: [],
      invariants: { singleChargePreserved: false, details: [] },
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
