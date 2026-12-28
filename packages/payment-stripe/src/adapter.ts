import {
  type CapturePaymentInput,
  type CreatePaymentHoldInput,
  type CurrencyCode,
  type EnsurePaymentCustomerInput,
  KinetikError,
  type PaymentAdapter,
  type PaymentCustomerRecord,
  type PaymentIntentRecord,
  type PaymentIntentStatus,
  type PaymentWebhookEvent,
  type PaymentWebhookRequest,
  type RefundPaymentInput,
  type ReleasePaymentHoldInput,
} from '@maetek/kinetik-core';
import Stripe from 'stripe';
import type {
  StripeChargeCardDetailsLike,
  StripeClientLike,
  StripeExceededHoldPolicy,
  StripePaymentAdapterConfig,
  StripePaymentIntentLike,
  StripeRequestOptionsLike,
} from './types';

const TENANT_META_KEY = 'kinetik_tenant_id';
const SESSION_META_KEY = 'kinetik_session_id';
const CUSTOMER_META_KEY = 'kinetik_customer_id';

const DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS: readonly number[] = [500, 1000, 2000];
/** Each try can spend minutes on timeouts inside the SDK, and must not outlast the session lease. */
const RATE_LIMIT_RETRY_WINDOW_MS = 10_000;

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

function serializeCustomerMetadata(
  tenantId: string,
  customerId: string,
  extra?: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined && value !== null) {
        result[key] = typeof value === 'string' ? value : JSON.stringify(value);
      }
    }
  }
  result[TENANT_META_KEY] = tenantId;
  result[CUSTOMER_META_KEY] = customerId;
  return result;
}

const CARD_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  insufficient_funds: 'Your card has insufficient funds. Please try another payment method.',
  expired_card: 'Your card has expired. Please use a different card.',
  incorrect_cvc: "Your card's security code (CVC) is incorrect. Please check and try again.",
  invalid_cvc: "Your card's security code (CVC) is invalid. Please check and try again.",
  incorrect_number: 'Your card number is incorrect. Please check and try again.',
  invalid_number: 'Your card number is invalid. Please check and try again.',
  invalid_expiry_month: "Your card's expiration month is invalid. Please check and try again.",
  invalid_expiry_year: "Your card's expiration year is invalid. Please check and try again.",
  incorrect_zip: "Your card's postal code failed validation. Please check and try again.",
  authentication_required: 'Additional authentication is required for this card. Please try again.',
  processing_error: 'An error occurred while processing your card. Please try again.',
  card_velocity_exceeded: 'Your card has exceeded its spending or transaction limit.',
  currency_not_supported: 'Your card does not support this currency. Please use a different card.',
  card_declined: 'Your card was declined. Please try another payment method.',
};

const DEFAULT_CARD_ERROR_MESSAGE = 'Your card was declined. Please try another payment method.';

function getStripeErrorType(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { type?: unknown };
  return typeof err.type === 'string' ? err.type : undefined;
}

function getStripeErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { code?: unknown; type?: unknown };
  return typeof err.code === 'string' ? err.code : undefined;
}

function getStripeDeclineCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { decline_code?: unknown };
  return typeof err.decline_code === 'string' ? err.decline_code : undefined;
}

function getStripeStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const err = error as { statusCode?: unknown };
  return typeof err.statusCode === 'number' ? err.statusCode : undefined;
}

function attachCause(error: KinetikError, cause: unknown): KinetikError {
  if (cause !== undefined) {
    Object.defineProperty(error, 'cause', {
      value: cause,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return error;
}

function buildStripeErrorDetails(
  operation: string,
  code: string | undefined,
  statusCode: number | undefined,
  declineCode?: string,
): Record<string, unknown> {
  return {
    operation,
    ...(code ? { stripeCode: code } : {}),
    ...(declineCode ? { declineCode } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
  };
}

function isStripeCardError(error: unknown, type: string | undefined): boolean {
  return type === 'StripeCardError' || error instanceof Stripe.errors.StripeCardError;
}

function getSafeCardErrorMessage(
  code: string | undefined,
  declineCode: string | undefined,
): string {
  if (declineCode && Object.hasOwn(CARD_ERROR_MESSAGES, declineCode)) {
    return CARD_ERROR_MESSAGES[declineCode] as string;
  }
  if (code && Object.hasOwn(CARD_ERROR_MESSAGES, code)) {
    return CARD_ERROR_MESSAGES[code] as string;
  }
  return DEFAULT_CARD_ERROR_MESSAGE;
}

/**
 * True when the idempotency key was used before with other parameters (400). The SDK has the same
 * error type for a key that a concurrent request holds (409), which says nothing about parameters.
 */
function isKeyReuseError(error: unknown): boolean {
  return (
    getStripeErrorType(error) === 'StripeIdempotencyError' && getStripeStatusCode(error) === 400
  );
}

function isRateLimitError(error: unknown): boolean {
  return getStripeErrorType(error) === 'StripeRateLimitError' || getStripeStatusCode(error) === 429;
}

/**
 * Rate-limit errors of requests that Stripe certainly did not process. They do not say anything
 * about earlier requests of the same operation.
 */
const notProcessed = new WeakSet<object>();

const sentRequestCounts = new WeakMap<StripeClientLike, Map<string, number>>();

/**
 * Requests really sent, for each idempotency key in the returned map. The SDK repeats lost
 * connections by itself without telling the caller, so only a write whose every request was refused
 * is known not to have run. Adapters that share a client share its only listener.
 */
function countSentRequests(client: StripeClientLike): Map<string, number> {
  const existing = sentRequestCounts.get(client);
  if (existing) {
    return existing;
  }
  const counts = new Map<string, number>();
  client.on?.('request', ({ idempotency_key: key }) => {
    const sent = key === undefined ? undefined : counts.get(key);
    if (key !== undefined && sent !== undefined) {
      counts.set(key, sent + 1);
    }
  });
  sentRequestCounts.set(client, counts);
  return counts;
}

/** Stripe refused the request before it ran. A 429 for a lock timeout is not such a refusal. */
function isRefusedByRateLimit(error: unknown): error is object {
  return isRateLimitError(error) && getStripeErrorCode(error) === 'rate_limit';
}

/**
 * Repeats rate-limited requests that are safe to repeat: reads, and writes with an idempotency key.
 * Without a key, a repeated write could take effect twice.
 */
function withRateLimitRetries(
  client: StripeClientLike,
  delaysMs: readonly number[],
): StripeClientLike {
  const repeat = async <T>(request: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    for (const delayMs of delaysMs) {
      try {
        return await request();
      } catch (error) {
        const elapsedMs = Date.now() - startedAt;
        if (!isRateLimitError(error) || elapsedMs + delayMs > RATE_LIMIT_RETRY_WINDOW_MS) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return request();
  };

  const sentByKey = countSentRequests(client);
  const repeatKeyed = async <T>(
    options: StripeRequestOptionsLike | undefined,
    request: () => Promise<T>,
  ): Promise<T> => {
    const key = options?.idempotencyKey;
    if (!key) {
      return request();
    }
    if (sentByKey.has(key)) {
      // A concurrent write has this key: neither can tell whose requests were refused.
      return repeat(request);
    }
    sentByKey.set(key, 0);
    let refused = 0;
    try {
      return await repeat(() =>
        request().catch((error: unknown) => {
          refused += isRefusedByRateLimit(error) ? 1 : 0;
          throw error;
        }),
      );
    } catch (error) {
      if (isRefusedByRateLimit(error) && sentByKey.get(key) === refused) {
        notProcessed.add(error);
      }
      throw error;
    } finally {
      sentByKey.delete(key);
    }
  };

  const { customers } = client;
  return {
    paymentIntents: {
      create: (...args) => repeatKeyed(args[1], () => client.paymentIntents.create(...args)),
      capture: (...args) => repeatKeyed(args[2], () => client.paymentIntents.capture(...args)),
      cancel: (...args) => repeatKeyed(args[2], () => client.paymentIntents.cancel(...args)),
      retrieve: (...args) => repeat(() => client.paymentIntents.retrieve(...args)),
      incrementAuthorization: (...args) =>
        repeatKeyed(args[2], () => client.paymentIntents.incrementAuthorization(...args)),
    },
    refunds: {
      create: (...args) => repeatKeyed(args[1], () => client.refunds.create(...args)),
    },
    webhooks: client.webhooks,
    ...(customers
      ? {
          customers: {
            create: (...args) => repeatKeyed(args[1], () => customers.create(...args)),
          },
        }
      : {}),
  };
}

/**
 * True when Stripe may have carried out the request even though we got an error: connection
 * failures, 5xx, concurrent use of an idempotency key, and errors we cannot identify. Also:
 * - 429: Stripe ignored that request, but the SDK may have sent it before and lost the answer. It
 *   repeats a dropped connection even with maxNetworkRetries: 0. When that is ruled out, the error
 *   has the detail `notProcessed`. It stays indeterminate, because only the server knows whether an
 *   earlier attempt used the same key.
 * - an idempotency key used before with other parameters: that earlier request may have succeeded.
 */
function isIndeterminateStripeError(
  type: string | undefined,
  code: string | undefined,
  statusCode: number | undefined,
): boolean {
  if (
    type === 'StripeConnectionError' ||
    type === 'StripeAPIError' ||
    type === 'StripeRateLimitError' ||
    type === 'StripeIdempotencyError'
  ) {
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
  const type = getStripeErrorType(error);
  const code = getStripeErrorCode(error);
  const declineCode = getStripeDeclineCode(error);
  const statusCode = getStripeStatusCode(error);
  const rawMessage = error instanceof Error ? error.message : '';

  if (code === 'resource_missing' || statusCode === 404) {
    return attachCause(
      new KinetikError(
        'PAYMENT_NOT_FOUND',
        'Payment resource was not found',
        buildStripeErrorDetails(operation, code, statusCode),
      ),
      error,
    );
  }

  if (statusCode === 400 && /not eligible for the requested card features/i.test(rawMessage)) {
    return attachCause(
      new KinetikError(
        'PAYMENT_CONFIGURATION_ERROR',
        'Payment provider account is not eligible for the requested card features',
        buildStripeErrorDetails(operation, code, statusCode),
      ),
      error,
    );
  }

  if (type === 'StripeAuthenticationError' || type === 'StripePermissionError') {
    return attachCause(
      new KinetikError(
        'PAYMENT_CONFIGURATION_ERROR',
        'Payment provider authentication failed',
        buildStripeErrorDetails(operation, code, statusCode),
      ),
      error,
    );
  }

  // Creating a customer moves no money, so a reused key there need not lock the session. The server
  // itself treats it as unknown when it resumes a payment that may have been sent already.
  const isHarmlessKeyReuse = operation === 'ensureCustomer' && isKeyReuseError(error);
  if (!isHarmlessKeyReuse && isIndeterminateStripeError(type, code, statusCode)) {
    return attachCause(
      new KinetikError(
        'PAYMENT_INDETERMINATE',
        'Payment provider request could not be confirmed; please retry',
        {
          ...buildStripeErrorDetails(operation, code, statusCode),
          ...(notProcessed.has(error as object) ? { notProcessed: true } : {}),
        },
      ),
      error,
    );
  }

  if (isStripeCardError(error, type)) {
    return new KinetikError(
      'PAYMENT_FAILED',
      getSafeCardErrorMessage(code, declineCode),
      buildStripeErrorDetails(operation, code, statusCode, declineCode),
    );
  }

  return attachCause(
    new KinetikError(
      'PAYMENT_FAILED',
      'Payment could not be processed',
      buildStripeErrorDetails(operation, code, statusCode),
    ),
    error,
  );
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

function extractCardDetails(intent: StripePaymentIntentLike): StripeChargeCardDetailsLike | null {
  if (intent.latest_charge && typeof intent.latest_charge === 'object') {
    return intent.latest_charge.payment_method_details?.card ?? null;
  }
  return null;
}

function toPaymentIntentRecord(
  intent: StripePaymentIntentLike,
  fallbackTenantId: string,
  fallbackSessionId: string,
  updatedAtIso: string,
  refundedFallback = 0,
  shortfallMinor?: number,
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
    ...(shortfallMinor && shortfallMinor > 0 ? { shortfallMinor } : {}),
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
  private readonly allowOvercapture: boolean;
  private readonly onExceededHold: StripeExceededHoldPolicy;
  private readonly webhookSecret?: string;
  private readonly now: () => string;

  constructor(config: StripePaymentAdapterConfig) {
    let client: StripeClientLike;
    if ('client' in config && config.client) {
      client = config.client;
    } else if ('apiKey' in config && config.apiKey) {
      client = new Stripe(config.apiKey, config.stripeConfig) as unknown as StripeClientLike;
    } else {
      throw new KinetikError(
        'INVALID_STRIPE_CONFIG',
        'StripePaymentAdapter requires either "apiKey" or "client"',
      );
    }

    this.client = withRateLimitRetries(
      client,
      config.rateLimitRetryDelaysMs ?? DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
    );
    this.autoIncrementAuthorization = config.autoIncrementAuthorization ?? false;
    this.allowOvercapture = config.allowOvercapture ?? false;
    this.onExceededHold = config.onExceededHold ?? 'capture_authorized';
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
      throw new KinetikError(
        'PAYMENT_INDETERMINATE',
        'Payment provider is still processing this payment',
        { operation },
      );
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
        'Payment hold settled immediately instead of requiring capture; manual reconciliation required',
        { operation, stripeStatus: intent.status },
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
      `Payment did not complete (status "${intent.status}")`,
      { operation, stripeStatus: intent.status },
    );
  }

  async createHold(input: CreatePaymentHoldInput): Promise<PaymentIntentRecord> {
    try {
      const cardOptions: Stripe.PaymentIntentCreateParams.PaymentMethodOptions.Card = {};
      if (this.autoIncrementAuthorization) {
        cardOptions.request_incremental_authorization = 'if_available';
      }
      if (this.allowOvercapture) {
        cardOptions.request_overcapture = 'if_available';
      }
      const hasCardOptions = Object.keys(cardOptions).length > 0;

      const params: Stripe.PaymentIntentCreateParams = {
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
        ...(hasCardOptions ? { payment_method_options: { card: cardOptions } } : {}),
        metadata: serializeMetadata(input.tenantId, input.sessionId, input.metadata),
      };
      const requestOptions = buildRequestOptions(input.idempotencyKey);
      const savesCard = Boolean(input.savePaymentMethod && input.paymentCustomerId);

      const intent = await this.client.paymentIntents
        .create(
          savesCard ? { ...params, setup_future_usage: 'off_session' } : params,
          requestOptions,
        )
        .catch((error: unknown) => {
          if (!savesCard || !isKeyReuseError(error)) {
            throw error;
          }
          // Versions before savePaymentMethod may have used this key for the same hold. Stripe
          // answers their exact request with its first result, so this cannot make a second hold.
          return this.client.paymentIntents
            .create(params, requestOptions)
            .catch((repeatedError: unknown) => {
              notProcessed.delete(repeatedError as object);
              throw repeatedError;
            });
        });
      const held = await this.requireCreated('createHold', intent, 'requires_capture');
      return toPaymentIntentRecord(held, input.tenantId, input.sessionId, this.now());
    } catch (error) {
      throw mapStripeError('createHold', error);
    }
  }

  async capture(input: CapturePaymentInput): Promise<PaymentIntentRecord> {
    let isIncremented = false;
    const failed = (operation: string, error: unknown): KinetikError => {
      if (isIncremented) {
        // The last request did nothing, but the operation did.
        notProcessed.delete(error as object);
      }
      return mapStripeError(operation, error);
    };
    try {
      if (input.paymentIntentId) {
        const current = await this.client.paymentIntents
          .retrieve(input.paymentIntentId, { expand: ['latest_charge'] })
          .catch((error: unknown) => {
            if (isRefusedByRateLimit(error)) {
              // Nothing but this read was tried.
              notProcessed.add(error);
            }
            throw error;
          });
        const intentTenantId = current.metadata?.[TENANT_META_KEY];
        if (intentTenantId && intentTenantId !== input.tenantId) {
          throw new KinetikError('PAYMENT_NOT_FOUND', 'Payment intent not found');
        }

        // Already captured on an earlier interrupted attempt (e.g. response lost before commit).
        if (current.status === 'succeeded') {
          const shortfallMinor =
            input.amountMinor > current.amount_received
              ? input.amountMinor - current.amount_received
              : undefined;
          return toPaymentIntentRecord(
            current,
            input.tenantId,
            input.sessionId,
            this.now(),
            0,
            shortfallMinor,
          );
        }

        const captureMetadata = input.metadata
          ? { metadata: serializeMetadata(input.tenantId, input.sessionId, input.metadata) }
          : {};

        if (current.status !== 'requires_capture' || input.amountMinor <= current.amount) {
          const captured = await this.client.paymentIntents.capture(
            input.paymentIntentId,
            {
              amount_to_capture: input.amountMinor,
              ...captureMetadata,
            },
            buildRequestOptions(input.idempotencyKey),
          );
          const settled = await this.settle('capture', captured);
          return toPaymentIntentRecord(settled, input.tenantId, input.sessionId, this.now());
        }

        const cardDetails = extractCardDetails(current);
        const canIncrement =
          this.autoIncrementAuthorization &&
          cardDetails?.incremental_authorization?.status === 'available';
        const maxOvercapture =
          this.allowOvercapture && cardDetails?.overcapture?.status === 'available'
            ? cardDetails.overcapture.maximum_amount_capturable
            : undefined;
        const canOvercaptureFull =
          maxOvercapture !== undefined && input.amountMinor <= maxOvercapture;

        let incrementDeclinedError: KinetikError | undefined;
        if (canIncrement) {
          try {
            await this.client.paymentIntents.incrementAuthorization(
              input.paymentIntentId,
              {
                amount: input.amountMinor,
                ...captureMetadata,
              },
              buildRequestOptions(
                input.idempotencyKey ? `${input.idempotencyKey}:increment` : undefined,
              ),
            );
            isIncremented = true;
            const captured = await this.client.paymentIntents.capture(
              input.paymentIntentId,
              {
                amount_to_capture: input.amountMinor,
                ...captureMetadata,
              },
              buildRequestOptions(input.idempotencyKey),
            );
            const settled = await this.settle('capture', captured);
            return toPaymentIntentRecord(settled, input.tenantId, input.sessionId, this.now());
          } catch (incrementErr) {
            const mapped = failed('incrementAuthorization', incrementErr);
            // Never fall back when the outcome of the increment or capture is unknown or misconfigured.
            if (
              mapped.code === 'PAYMENT_INDETERMINATE' ||
              mapped.code === 'PAYMENT_CONFIGURATION_ERROR'
            ) {
              throw mapped;
            }
            incrementDeclinedError = mapped;
          }
        }

        let overcaptureError: KinetikError | undefined;
        if (canOvercaptureFull) {
          try {
            const captured = await this.client.paymentIntents.capture(
              input.paymentIntentId,
              {
                amount_to_capture: input.amountMinor,
                ...captureMetadata,
              },
              buildRequestOptions(
                input.idempotencyKey ? `${input.idempotencyKey}:overcapture` : undefined,
              ),
            );
            const settled = await this.settle('capture', captured);
            return toPaymentIntentRecord(settled, input.tenantId, input.sessionId, this.now());
          } catch (overcapErr) {
            const mapped = failed('capture', overcapErr);
            if (
              mapped.code === 'PAYMENT_INDETERMINATE' ||
              mapped.code === 'PAYMENT_CONFIGURATION_ERROR'
            ) {
              throw mapped;
            }
            overcaptureError = mapped;
          }
        }

        if (this.onExceededHold === 'capture_authorized') {
          const captured = await this.client.paymentIntents.capture(
            input.paymentIntentId,
            {
              amount_to_capture: current.amount,
              ...captureMetadata,
            },
            buildRequestOptions(
              input.idempotencyKey ? `${input.idempotencyKey}:capture_held` : undefined,
            ),
          );
          const settled = await this.settle('capture', captured);
          const shortfallMinor = input.amountMinor - settled.amount_received;
          return toPaymentIntentRecord(
            settled,
            input.tenantId,
            input.sessionId,
            this.now(),
            0,
            shortfallMinor > 0 ? shortfallMinor : undefined,
          );
        }

        if (incrementDeclinedError) {
          throw attachCause(
            new KinetikError(
              'PAYMENT_INCREMENT_DECLINED',
              `Incremental authorization declined for ${input.amountMinor} (authorized ${current.amount})`,
              {
                operation: 'incrementAuthorization',
                authorizedAmountMinor: current.amount,
                requestedAmountMinor: input.amountMinor,
                ...(incrementDeclinedError.details?.stripeCode
                  ? { stripeCode: incrementDeclinedError.details.stripeCode }
                  : {}),
              },
            ),
            incrementDeclinedError.cause,
          );
        }

        throw attachCause(
          new KinetikError(
            'PAYMENT_INCREMENT_UNAVAILABLE',
            `Cannot capture ${input.amountMinor} above authorized hold ${current.amount}; incremental authorization and overcapture are unavailable`,
            {
              operation: 'capture',
              authorizedAmountMinor: current.amount,
              requestedAmountMinor: input.amountMinor,
              ...(overcaptureError?.details?.stripeCode
                ? { stripeCode: overcaptureError.details.stripeCode }
                : {}),
            },
          ),
          overcaptureError?.cause,
        );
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
      throw failed('capture', error);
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

  async ensureCustomer(input: EnsurePaymentCustomerInput): Promise<PaymentCustomerRecord> {
    try {
      if (!this.client.customers) {
        throw new KinetikError(
          'INVALID_STRIPE_CONFIG',
          'StripePaymentAdapter client does not implement customers.create',
        );
      }
      const customer = await this.client.customers.create(
        {
          ...(input.email ? { email: input.email } : {}),
          ...(input.name ? { name: input.name } : {}),
          ...(input.phone ? { phone: input.phone } : {}),
          metadata: serializeCustomerMetadata(input.tenantId, input.customerId, input.metadata),
        },
        buildRequestOptions(input.idempotencyKey),
      );
      return {
        provider: 'stripe',
        paymentCustomerId: customer.id,
      };
    } catch (error) {
      throw mapStripeError('ensureCustomer', error);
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
      throw attachCause(
        new KinetikError('WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature.'),
        error,
      );
    }
  }
}
