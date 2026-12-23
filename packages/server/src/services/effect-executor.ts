import {
  type CheckoutSession,
  type CurrencyCode,
  type EventBusAdapter,
  KinetixError,
  type PaymentAdapter,
  type PaymentIntentRecord,
  type PaymentIntentStatus,
  type StorageAdapter,
  type WorkflowActor,
  type WorkflowEffect,
  evaluatePricing,
} from '@maetek/kinetik-core';
import type { CustomEffectHandler, ExecutedEffectRecord } from '../types';

export interface ExecuteEffectsInput {
  tenantId: string;
  session: CheckoutSession;
  effects: WorkflowEffect[];
  payload: Record<string, unknown>;
  /** Who triggered the effects. Amounts and metrics in a customer's payload are not trusted. */
  actor?: WorkflowActor;
  /** Position of effects[0] in the whole transition, so idempotency keys are stable on resume. */
  firstEffectIndex?: number;
  allowClientPricingContext?: boolean;
  idempotencyKey?: string;
  timestamp: string;
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: EventBusAdapter;
  generateId: (prefix: string) => string;
  customEffectHandlers?: Record<string, CustomEffectHandler>;
}

export interface ExecuteEffectsResult {
  session: CheckoutSession;
  effectsExecuted: ExecutedEffectRecord[];
}

function asNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireAmount(...candidates: unknown[]): number {
  for (const candidate of candidates) {
    const amount = asNonNegativeInt(candidate);
    if (amount !== undefined) {
      return amount;
    }
  }
  throw new KinetixError(
    'MISSING_PAYMENT_AMOUNT',
    'No trusted payment amount is available; create the session from a quote',
  );
}

function requireStatus(
  operation: string,
  intent: PaymentIntentRecord,
  allowed: readonly PaymentIntentStatus[],
): void {
  if (!allowed.includes(intent.status)) {
    throw new KinetixError(
      'PAYMENT_FAILED',
      `Payment ${operation} did not succeed (status "${intent.status}")`,
      { operation, paymentIntentId: intent.id, status: intent.status },
    );
  }
}

export async function executeEffects(input: ExecuteEffectsInput): Promise<ExecuteEffectsResult> {
  const {
    tenantId,
    effects,
    payload,
    idempotencyKey,
    timestamp,
    storage,
    payments,
    eventBus,
    generateId,
    customEffectHandlers,
  } = input;

  const firstEffectIndex = input.firstEffectIndex ?? 0;
  const trustedActor = input.actor !== undefined && input.actor.role !== 'customer';
  const payloadAmount = trustedActor ? payload.amountMinor : undefined;

  const context: Record<string, unknown> = { ...input.session.context };
  const effectsExecuted: ExecutedEffectRecord[] = [];

  for (let offset = 0; offset < effects.length; offset += 1) {
    const effect = effects[offset];
    const i = firstEffectIndex + offset;
    if (!effect) {
      continue;
    }

    const effectIdempotencyKey = idempotencyKey
      ? `${idempotencyKey}:${effect.type}:${i}`
      : undefined;

    switch (effect.type) {
      case 'CREATE_PAYMENT_HOLD': {
        const paymentMethodId =
          asString(context.paymentMethodId) ?? asString(payload.paymentMethodId);
        const amountMinor = requireAmount(context.quotedTotalMinor, payloadAmount);
        const currency = (asString(context.currency) ?? 'USD') as CurrencyCode;

        if (!paymentMethodId) {
          throw new KinetixError(
            'MISSING_PAYMENT_METHOD',
            'CREATE_PAYMENT_HOLD requires paymentMethodId in session context or event payload',
          );
        }

        const intent = await payments.createHold({
          tenantId,
          sessionId: input.session.id,
          amountMinor,
          currency,
          paymentMethodId,
          idempotencyKey: effectIdempotencyKey,
          metadata: {
            quoteId: input.session.quoteId,
            effectIndex: i,
          },
        });
        requireStatus('hold', intent, ['authorized']);

        context.paymentIntentId = intent.id;
        context.paymentStatus = intent.status;
        context.authorizedAmountMinor = intent.authorizedAmountMinor;

        await eventBus.publish({
          id: generateId('evt'),
          type: 'payment.updated',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            paymentIntentId: intent.id,
            status: intent.status,
            authorizedAmountMinor: intent.authorizedAmountMinor,
            currency: intent.currency,
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: {
            paymentIntentId: intent.id,
            authorizedAmountMinor: intent.authorizedAmountMinor,
          },
        });
        break;
      }

      case 'RECALCULATE_FINAL_QUOTE': {
        if (!input.session.quoteId) {
          effectsExecuted.push({
            type: effect.type,
            status: 'skipped',
            details: { reason: 'Session has no quoteId to recalculate from' },
          });
          break;
        }

        const hasMeteredPayload =
          payload.actualDistanceMiles !== undefined ||
          payload.actualDurationMinutes !== undefined ||
          payload.actualMetrics !== undefined;
        if (hasMeteredPayload && !trustedActor && !input.allowClientPricingContext) {
          throw new KinetixError(
            'UNTRUSTED_PRICING_INPUT',
            'Customers cannot supply the metered usage that determines their final price',
          );
        }

        const storedQuote = await storage.getQuoteById(tenantId, input.session.quoteId);
        if (!storedQuote) {
          throw new KinetixError(
            'NOT_FOUND',
            `Original quote "${input.session.quoteId}" not found for recalculation`,
          );
        }

        const product = await storage.getProductById(tenantId, storedQuote.productId);
        const ruleSet = await storage.getRuleSetById(tenantId, storedQuote.ruleSetId);
        if (!product || !ruleSet) {
          throw new KinetixError(
            'NOT_FOUND',
            'Product or ruleset for original quote is no longer available',
          );
        }

        const mergedMetrics: Record<string, unknown> = {
          ...(storedQuote.cartContext.metrics ?? {}),
        };
        if (typeof payload.actualDistanceMiles === 'number') {
          mergedMetrics.distanceMiles = payload.actualDistanceMiles;
        }
        if (typeof payload.actualDurationMinutes === 'number') {
          mergedMetrics.durationMinutes = payload.actualDurationMinutes;
        }
        if (isPlainRecord(payload.actualMetrics)) {
          Object.assign(mergedMetrics, payload.actualMetrics);
        }

        const recalculated = evaluatePricing(
          product,
          {
            ...storedQuote.cartContext,
            metrics: mergedMetrics,
          },
          {
            ...storedQuote.environmentContext,
            timestamp,
          },
          ruleSet,
        );

        if (!recalculated.eligible) {
          throw new KinetixError(
            'FINAL_QUOTE_INELIGIBLE',
            'Final metered quote failed eligibility checks',
            { rejections: recalculated.rejections },
          );
        }

        const tipMinor =
          asNonNegativeInt(payload.tipMinor) ?? asNonNegativeInt(context.tipMinor) ?? 0;
        const finalChargeMinor = recalculated.totalMinor + tipMinor;
        if (recalculated.totalMinor < 0) {
          throw new KinetixError(
            'INVALID_QUOTE_TOTAL',
            `Final quote total cannot be negative (${recalculated.totalMinor})`,
          );
        }
        if (!Number.isSafeInteger(finalChargeMinor)) {
          throw new KinetixError(
            'INVALID_QUOTE_TOTAL',
            `Final charge amount overflows safe integer range (${finalChargeMinor})`,
          );
        }

        context.finalQuote = recalculated;
        context.finalSubtotalMinor = recalculated.subtotalMinor;
        context.finalTotalMinor = recalculated.totalMinor;
        context.tipMinor = tipMinor;
        context.finalChargeMinor = finalChargeMinor;

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: {
            finalSubtotalMinor: recalculated.subtotalMinor,
            finalTotalMinor: recalculated.totalMinor,
            tipMinor,
            finalChargeMinor,
          },
        });
        break;
      }

      case 'CAPTURE_PAYMENT': {
        const paymentIntentId = asString(context.paymentIntentId);
        const paymentMethodId =
          asString(context.paymentMethodId) ?? asString(payload.paymentMethodId);
        const amountMinor = requireAmount(
          context.finalChargeMinor,
          context.quotedTotalMinor,
          payloadAmount,
        );
        const currency = (asString(context.currency) ?? 'USD') as CurrencyCode;

        const intent = await payments.capture({
          tenantId,
          sessionId: input.session.id,
          paymentIntentId,
          paymentMethodId,
          amountMinor,
          currency,
          idempotencyKey: effectIdempotencyKey,
          metadata: {
            quoteId: input.session.quoteId,
            effectIndex: i,
          },
        });
        requireStatus('capture', intent, ['captured']);

        context.paymentIntentId = intent.id;
        context.paymentStatus = intent.status;
        context.capturedAmountMinor = intent.capturedAmountMinor;

        await eventBus.publish({
          id: generateId('evt'),
          type: 'payment.updated',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            paymentIntentId: intent.id,
            status: intent.status,
            capturedAmountMinor: intent.capturedAmountMinor,
            currency: intent.currency,
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: { paymentIntentId: intent.id, capturedAmountMinor: intent.capturedAmountMinor },
        });
        break;
      }

      case 'RELEASE_PAYMENT_HOLD': {
        const paymentIntentId = asString(context.paymentIntentId);
        if (!paymentIntentId) {
          effectsExecuted.push({
            type: effect.type,
            status: 'skipped',
            details: { reason: 'No paymentIntentId on session context' },
          });
          break;
        }

        const intent = await payments.releaseHold({
          tenantId,
          sessionId: input.session.id,
          paymentIntentId,
          idempotencyKey: effectIdempotencyKey,
          reason: asString(payload.reason) ?? asString(effect.params?.reason),
        });
        requireStatus('release', intent, ['released']);

        context.paymentStatus = intent.status;

        await eventBus.publish({
          id: generateId('evt'),
          type: 'payment.updated',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            paymentIntentId: intent.id,
            status: intent.status,
            currency: intent.currency,
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: { paymentIntentId: intent.id, status: intent.status },
        });
        break;
      }

      case 'REFUND_PAYMENT': {
        const paymentIntentId = asString(context.paymentIntentId);
        if (!paymentIntentId) {
          effectsExecuted.push({
            type: effect.type,
            status: 'skipped',
            details: { reason: 'No paymentIntentId on session context' },
          });
          break;
        }

        const payloadRefundAmount = trustedActor ? payload.refundAmountMinor : undefined;
        const intent = await payments.refund({
          tenantId,
          sessionId: input.session.id,
          paymentIntentId,
          amountMinor:
            asNonNegativeInt(payloadRefundAmount) ?? asNonNegativeInt(effect.params?.amountMinor),
          idempotencyKey: effectIdempotencyKey,
          reason: asString(payload.reason) ?? asString(effect.params?.reason),
        });
        // A partially refunded payment stays "captured".
        requireStatus('refund', intent, ['refunded', 'captured']);

        context.paymentStatus = intent.status;
        context.refundedAmountMinor = intent.refundedAmountMinor;

        await eventBus.publish({
          id: generateId('evt'),
          type: 'payment.updated',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            paymentIntentId: intent.id,
            status: intent.status,
            refundedAmountMinor: intent.refundedAmountMinor,
            currency: intent.currency,
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: { paymentIntentId: intent.id, refundedAmountMinor: intent.refundedAmountMinor },
        });
        break;
      }

      case 'EMIT_DISPATCH_EVENT': {
        await eventBus.publish({
          id: generateId('evt'),
          type: 'dispatch.requested',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            productId: input.session.productId,
            quoteId: input.session.quoteId,
            currentState: input.session.currentState,
            params: effect.params ?? {},
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
        });
        break;
      }

      case 'SEND_NOTIFICATION': {
        await eventBus.publish({
          id: generateId('evt'),
          type: 'notification.sent',
          tenantId,
          sessionId: input.session.id,
          timestamp,
          data: {
            currentState: input.session.currentState,
            params: effect.params ?? {},
          },
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: effect.params,
        });
        break;
      }

      case 'RESERVE_INVENTORY': {
        context.inventoryReserved = true;
        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: { inventoryReserved: true },
        });
        break;
      }

      case 'RELEASE_INVENTORY': {
        context.inventoryReserved = false;
        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details: { inventoryReserved: false },
        });
        break;
      }

      case 'CUSTOM': {
        const handlerName = asString(effect.params?.name);
        const handler = handlerName ? customEffectHandlers?.[handlerName] : undefined;
        if (!handler) {
          effectsExecuted.push({
            type: effect.type,
            status: 'skipped',
            details: {
              reason: handlerName
                ? `No handler registered for "${handlerName}"`
                : 'Missing params.name',
            },
          });
          break;
        }

        const updatedSession: CheckoutSession = {
          ...input.session,
          context,
        };
        const details = await handler({
          tenantId,
          session: updatedSession,
          effect,
          payload,
          idempotencyKey: effectIdempotencyKey,
          timestamp,
          storage,
          payments,
          eventBus,
          generateId,
        });

        effectsExecuted.push({
          type: effect.type,
          status: 'executed',
          details,
        });
        break;
      }
    }
  }

  return {
    session: {
      ...input.session,
      context,
      updatedAt: timestamp,
    },
    effectsExecuted,
  };
}
