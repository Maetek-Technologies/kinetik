import {
  type CapturePaymentInput,
  type CreatePaymentHoldInput,
  type CurrencyCode,
  KinetikError,
  type PaymentAdapter,
  type PaymentIntentRecord,
  type PaymentIntentStatus,
  type PaymentWebhookEvent,
  type PaymentWebhookRequest,
  type RefundPaymentInput,
  type ReleasePaymentHoldInput,
} from '@maetek/kinetik-core';
import Stripe from 'stripe';
import type {
  StripeClientLike,
  StripePaymentAdapterConfig,
  StripePaymentIntentLike,
  StripeRequestOptionsLike,
} from './types';

const TENANT_META_KEY = 'kinetik_tenant_id';
const SESSION_META_KEY = 'kinetik_session_id';

/** Events after which a payment that waited for the customer can be completed or abandoned. */
const SETTLED_EVENTS: ReadonlySet<string> = new Set([
  'payment_intent.amount_capturable_updated',
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
]);

function serializeMetadata(
  tenantId: string,
  sessionId: string,
  extra?: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {
    [TENANT_META_KEY]: tenantId,
    [SESSION_META_KEY]: sessionId,
  };
  if (!extra) {
    return result;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) {
      result[key] = typeof value === 'string' ? value : JSON.stringify(value);
    }
  }
  return result;
}

function getStripeErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { code?: unknown; type?: unknown };
  return typeof err.code === 'string' ? err.code : undefined;
}

function getStripeStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { statusCode?: unknown };
  return typeof err.statusCode === 'number' ? err.statusCode : undefined;
}

/**
 * True when Stripe may have carried out the request even though we got an error: connection
 * failures, 5xx, concurrent use of an idempotency key, and errors we cannot identify.
 */
function isIndeterminateStripeError(
  error: unknown,
  code: string | undefined,
  statusCode: number | undefined,
): boolean {
  const type = (error as { type?: unknown } | null)?.type;
  if (type === 'StripeConnectionError' || type === 'StripeAPIError') {
    return true;
  }
  if (statusCode === undefined) {
    return code === undefined;
  }
  return statusCode >= 500 || statusCode === 409 || statusCode === 429;
}

function mapStripeError(operation: string, error: unknown): KinetikError {
  if (error instanceof KinetikError) {
    return error;
  }
  const code = getStripeErrorCode(error);
  const statusCode = getStripeStatusCode(error);
  const message = error instanceof Error ? error.message : `Stripe ${operation} failed`;

  if (code === 'resource_missing' || statusCode === 404) {
    return new KinetikError('PAYMENT_NOT_FOUND', message, {
      operation,
      stripeCode: code,
    });
  }

  if (isIndeterminateStripeError(error, code, statusCode)) {
    return new KinetikError('PAYMENT_INDETERMINATE', message, {
      operation,
      stripeCode: code,
      statusCode,
    });
  }

  return new KinetikError('PAYMENT_FAILED', message, {
    operation,
    stripeCode: code,
    statusCode,
  });
}

function extractRefundedAmount(intent: StripePaymentIntentLike, fallback = 0): number {
  if (
    intent.latest_charge &&
    typeof intent.latest_charge === 'object' &&
    typeof intent.latest_charge.amount_refunded === 'number'
  ) {
    return intent.latest_charge.amount_refunded;
  }
  return fallback;
}

function mapStripeStatus(
  stripeStatus: string,
  capturedAmountMinor: number,
  refundedAmountMinor: number,
): PaymentIntentStatus {
  if (capturedAmountMinor > 0 && refundedAmountMinor >= capturedAmountMinor) {
    return 'refunded';
  }
  switch (stripeStatus) {
    case 'requires_capture':
      return 'authorized';
    case 'succeeded':
      return 'captured';
    case 'canceled':
      return 'released';
    case 'requires_action':
      return 'requires_action';
    case 'processing':
      return 'processing';
    default:
      return 'failed';
  }
}

function toPaymentIntentRecord(
  intent: StripePaymentIntentLike,
  fallbackTenantId: string,
  fallbackSessionId: string,
  updatedAtIso: string,
  refundedFallback = 0,
): PaymentIntentRecord {
  const metadata = intent.metadata ?? {};
  const capturedAmountMinor = intent.amount_received;
  const refundedAmountMinor = extractRefundedAmount(intent, refundedFallback);
  const paymentMethodId =
    typeof intent.payment_method === 'string'
      ? intent.payment_method
      : (intent.payment_method?.id ?? '');

  return {
    id: intent.id,
    tenantId: metadata[TENANT_META_KEY] ?? fallbackTenantId,
    sessionId: metadata[SESSION_META_KEY] ?? fallbackSessionId,
    status: mapStripeStatus(intent.status, capturedAmountMinor, refundedAmountMinor),
    currency: intent.currency.toUpperCase() as CurrencyCode,
    authorizedAmountMinor: intent.amount,
    capturedAmountMinor,
    refundedAmountMinor,
    paymentMethodId,
    ...(intent.status === 'requires_action' && intent.client_secret
      ? { clientSecret: intent.client_secret }
      : {}),
    metadata: Object.keys(metadata).length > 0 ? { ...metadata } : undefined,
    createdAt: new Date(intent.created * 1000).toISOString(),
    updatedAt: updatedAtIso,
  };
}

function buildRequestOptions(idempotencyKey?: string): StripeRequestOptionsLike | undefined {
  return idempotencyKey ? { idempotencyKey } : undefined;
}

export class StripePaymentAdapter implements PaymentAdapter {
  private readonly client: StripeClientLike;
  private readonly autoIncrementAuthorization: boolean;
  private readonly webhookSecret?: string;
  private readonly now: () => string;

  constructor(config: StripePaymentAdapterConfig) {
    if ('client' in config && config.client) {
      this.client = config.client;
    } else if ('apiKey' in config && config.apiKey) {
      this.client = new Stripe(config.apiKey, config.stripeConfig) as unknown as StripeClientLike;
    } else {
      throw new KinetikError(
        'INVALID_STRIPE_CONFIG',
        'StripePaymentAdapter requires either "apiKey" or "client"',
      );
    }

    this.autoIncrementAuthorization = config.autoIncrementAuthorization ?? true;
    this.webhookSecret = config.webhookSecret;
    this.now = config.now ?? (() => new Date().toISOString());
  }

  /** Resolves an intent that is still processing; its outcome is unknown until Stripe settles it. */
  private async settle(
    operation: string,
    intent: StripePaymentIntentLike,
  ): Promise<StripePaymentIntentLike> {
    if (intent.status !== 'processing') {
      return intent;
    }
    const current = await this.client.paymentIntents.retrieve(intent.id);
    if (current.status === 'processing') {
      throw new KinetikError('PAYMENT_INDETERMINATE', 'Stripe is still processing this payment', {
        operation,
        paymentIntentId: intent.id,
      });
    }
    return current;
  }

  /** Rejects a newly created intent that neither succeeded nor waits for the customer. */
  private async requireCreated(
    operation: string,
    created: StripePaymentIntentLike,
    requiredStatus: 'requires_capture' | 'succeeded',
  ): Promise<StripePaymentIntentLike> {
    const intent = await this.settle(operation, created);
    if (intent.status === requiredStatus || intent.status === 'requires_action') {
      return intent;
    }
    if (operation === 'createHold' && intent.status === 'succeeded') {
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        'Stripe hold settled immediately instead of requiring capture; manual reconciliation required',
        { operation, paymentIntentId: intent.id, stripeStatus: intent.status },
      );
    }
    try {
      // Abandon it so that it cannot be completed later, after the customer has paid another way.
      await this.client.paymentIntents.cancel(intent.id);
    } catch {
      // Already canceled, or not cancelable: it is reported as failed either way.
    }
    throw new KinetikError(
      'PAYMENT_FAILED',
      `Stripe payment did not complete (status "${intent.status}")`,
      { operation, paymentIntentId: intent.id, stripeStatus: intent.status },
    );
  }

  async createHold(input: CreatePaymentHoldInput): Promise<PaymentIntentRecord> {
    try {
      const intent = await this.client.paymentIntents.create(
        {
          amount: input.amountMinor,
          currency: input.currency.toLowerCase(),
          payment_method: input.paymentMethodId,
          ...(input.paymentCustomerId ? { customer: input.paymentCustomerId } : {}),
          capture_method: 'manual',
          confirm: true,
          use_stripe_sdk: true,
          automatic_payment_methods: {
            enabled: true,
            allow_redirects: 'never',
          },
          metadata: serializeMetadata(input.tenantId, input.sessionId, input.metadata),
        },
        buildRequestOptions(input.idempotencyKey),
      );
      const held = await this.requireCreated('createHold', intent, 'requires_capture');
      return toPaymentIntentRecord(held, input.tenantId, input.sessionId, this.now());
    } catch (error) {
      throw mapStripeError('createHold', error);
    }
  }

  async capture(input: CapturePaymentInput): Promise<PaymentIntentRecord> {
    try {
      if (input.paymentIntentId) {
        if (this.autoIncrementAuthorization) {
          const current = await this.client.paymentIntents.retrieve(input.paymentIntentId);
          const intentTenantId = current.metadata?.[TENANT_META_KEY];
          if (intentTenantId && intentTenantId !== input.tenantId) {
            throw new KinetikError(
              'PAYMENT_NOT_FOUND',
              `Payment intent "${input.paymentIntentId}" not found for tenant "${input.tenantId}"`,
            );
          }
          if (current.status === 'requires_capture' && input.amountMinor > current.amount) {
            await this.client.paymentIntents.incrementAuthorization(
              input.paymentIntentId,
              {
                amount: input.amountMinor,
                metadata: input.metadata
                  ? serializeMetadata(input.tenantId, input.sessionId, input.metadata)
                  : undefined,
              },
              buildRequestOptions(
                input.idempotencyKey ? `${input.idempotencyKey}:increment` : undefined,
              ),
            );
          }
        }

        const captured = await this.client.paymentIntents.capture(
          input.paymentIntentId,
          {
            amount_to_capture: input.amountMinor,
            ...(input.metadata
              ? { metadata: serializeMetadata(input.tenantId, input.sessionId, input.metadata) }
              : {}),
          },
          buildRequestOptions(input.idempotencyKey),
        );
        const settled = await this.settle('capture', captured);
        return toPaymentIntentRecord(settled, input.tenantId, input.sessionId, this.now());
      }

      if (!input.paymentMethodId) {
        throw new KinetikError(
          'PAYMENT_FAILED',
          'Immediate capture requires paymentMethodId when paymentIntentId is not provided',
        );
      }

      const created = await this.client.paymentIntents.create(
        {
          amount: input.amountMinor,
          currency: input.currency.toLowerCase(),
          payment_method: input.paymentMethodId,
          ...(input.paymentCustomerId ? { customer: input.paymentCustomerId } : {}),
          capture_method: 'automatic',
          confirm: true,
          use_stripe_sdk: true,
          automatic_payment_methods: {
            enabled: true,
            allow_redirects: 'never',
          },
          metadata: serializeMetadata(input.tenantId, input.sessionId, input.metadata),
        },
        buildRequestOptions(input.idempotencyKey),
      );
      const charged = await this.requireCreated('capture', created, 'succeeded');
      return toPaymentIntentRecord(charged, input.tenantId, input.sessionId, this.now());
    } catch (error) {
      throw mapStripeError('capture', error);
    }
  }

  async releaseHold(input: ReleasePaymentHoldInput): Promise<PaymentIntentRecord> {
    try {
      const canceled = await this.client.paymentIntents.cancel(
        input.paymentIntentId,
        {
          cancellation_reason: 'requested_by_customer',
        },
        buildRequestOptions(input.idempotencyKey),
      );
      return toPaymentIntentRecord(canceled, input.tenantId, input.sessionId, this.now());
    } catch (error) {
      throw mapStripeError('releaseHold', error);
    }
  }

  async refund(input: RefundPaymentInput): Promise<PaymentIntentRecord> {
    try {
      const refund = await this.client.refunds.create(
        {
          payment_intent: input.paymentIntentId,
          ...(input.amountMinor !== undefined ? { amount: input.amountMinor } : {}),
          ...(input.reason ? { metadata: { reason: input.reason } } : {}),
        },
        buildRequestOptions(input.idempotencyKey),
      );

      const updated = await this.client.paymentIntents.retrieve(input.paymentIntentId, {
        expand: ['latest_charge'],
      });
      return toPaymentIntentRecord(
        updated,
        input.tenantId,
        input.sessionId,
        this.now(),
        refund.amount,
      );
    } catch (error) {
      throw mapStripeError('refund', error);
    }
  }

  async getPaymentIntent(
    tenantId: string,
    paymentIntentId: string,
  ): Promise<PaymentIntentRecord | null> {
    try {
      const intent = await this.client.paymentIntents.retrieve(paymentIntentId, {
        expand: ['latest_charge'],
      });
      const intentTenantId = intent.metadata?.[TENANT_META_KEY];
      if (intentTenantId && intentTenantId !== tenantId) {
        return null;
      }
      return toPaymentIntentRecord(intent, tenantId, '', this.now());
    } catch (error) {
      const code = getStripeErrorCode(error);
      const statusCode = getStripeStatusCode(error);
      if (code === 'resource_missing' || statusCode === 404) {
        return null;
      }
      throw mapStripeError('getPaymentIntent', error);
    }
  }

  parseWebhook(request: PaymentWebhookRequest): PaymentWebhookEvent | null {
    if (!this.webhookSecret) {
      throw new KinetikError(
        'INVALID_STRIPE_CONFIG',
        'StripePaymentAdapter requires "webhookSecret" to receive webhooks',
      );
    }
    const event = this.verifyWebhookEvent(
      request.body,
      request.getHeader('stripe-signature') ?? '',
      this.webhookSecret,
    );
    if (!SETTLED_EVENTS.has(event.type)) {
      return null;
    }
    const intent = event.data.object as Stripe.PaymentIntent;
    const tenantId = intent.metadata?.[TENANT_META_KEY];
    const sessionId = intent.metadata?.[SESSION_META_KEY];
    return tenantId && sessionId ? { tenantId, sessionId, paymentIntentId: intent.id } : null;
  }

  verifyWebhookEvent(
    payload: string | Uint8Array,
    signature: string,
    webhookSecret: string,
  ): Stripe.Event {
    try {
      return this.client.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid Stripe webhook signature';
      throw new KinetikError('WEBHOOK_SIGNATURE_INVALID', message);
    }
  }
}
