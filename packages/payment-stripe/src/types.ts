import type Stripe from 'stripe';

export interface StripeChargeCardDetailsLike {
  incremental_authorization?: {
    status: 'available' | 'unavailable';
  } | null;
  overcapture?: {
    status: 'available' | 'unavailable';
    maximum_amount_capturable: number;
  } | null;
}

export interface StripeChargeLike {
  amount_refunded?: number;
  payment_method_details?: {
    card?: StripeChargeCardDetailsLike | null;
  } | null;
}

export interface StripePaymentIntentLike {
  id: string;
  amount: number;
  amount_received: number;
  currency: string;
  status: string;
  client_secret?: string | null;
  payment_method: string | { id: string } | null;
  latest_charge?: string | StripeChargeLike | null;
  metadata?: Record<string, string>;
  created: number;
}

export interface StripeRefundLike {
  id: string;
  amount: number;
  status: string | null;
}

export interface StripeRequestOptionsLike {
  idempotencyKey?: string;
}

export interface StripeClientLike {
  paymentIntents: {
    create(
      params: Stripe.PaymentIntentCreateParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripePaymentIntentLike>;
    capture(
      id: string,
      params?: Stripe.PaymentIntentCaptureParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripePaymentIntentLike>;
    cancel(
      id: string,
      params?: Stripe.PaymentIntentCancelParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripePaymentIntentLike>;
    retrieve(
      id: string,
      params?: Stripe.PaymentIntentRetrieveParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripePaymentIntentLike>;
    incrementAuthorization(
      id: string,
      params: Stripe.PaymentIntentIncrementAuthorizationParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripePaymentIntentLike>;
  };
  refunds: {
    create(
      params: Stripe.RefundCreateParams,
      options?: StripeRequestOptionsLike,
    ): Promise<StripeRefundLike>;
  };
  webhooks: {
    constructEvent(payload: string | Uint8Array, header: string, secret: string): Stripe.Event;
  };
}

export type StripeExceededHoldPolicy = 'capture_authorized' | 'fail';

export interface StripePaymentAdapterBaseOptions {
  autoIncrementAuthorization?: boolean;
  /** Request and use Stripe card overcapture when incremental authorization is unavailable or declined. Defaults to autoIncrementAuthorization. */
  allowOvercapture?: boolean;
  /** Behavior when a final charge exceeds the hold and neither incremental auth nor overcapture can cover it. Defaults to 'capture_authorized' when autoIncrementAuthorization is enabled, else 'fail'. */
  onExceededHold?: StripeExceededHoldPolicy;
  /** Signing secret (whsec_...) of the Stripe webhook endpoint for /v1/webhooks/payments. */
  webhookSecret?: string;
  now?: () => string;
}

export type StripePaymentAdapterConfig =
  | ({
      apiKey: string;
      stripeConfig?: Stripe.StripeConfig;
      client?: never;
    } & StripePaymentAdapterBaseOptions)
  | ({
      client: StripeClientLike;
      apiKey?: never;
      stripeConfig?: never;
    } & StripePaymentAdapterBaseOptions);
