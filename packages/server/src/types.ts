import type {
  CheckoutSession,
  EventBusAdapter,
  PaymentAdapter,
  PaymentIntentStatus,
  Product,
  StorageAdapter,
  ValidationIssue,
  WorkflowActorRole,
  WorkflowEffect,
  WorkflowEffectType,
} from '@maetek/kinetik-core';

export interface KinetikAuthContext {
  userId: string;
  role: WorkflowActorRole;
  tenantId: string;
  /** Canonical Kinetik customer ID when resolved against storage. */
  customerId?: string;
  /** External identity provider link that authenticated this request. */
  identity?: {
    provider: string;
    subject: string;
  };
  metadata?: Record<string, unknown>;
}

export interface KinetikAuthConfig {
  verifyRequest: (
    request: Request,
  ) => Promise<KinetikAuthContext | null> | KinetikAuthContext | null;
}

/** A payment that waits for the customer to authenticate, e.g. with 3-D Secure. */
export interface PendingPayment {
  /** The event that continues once the payment succeeds. Absent while the session is created. */
  event?: string;
  paymentIntentId: string;
  status: PaymentIntentStatus;
  /** Only for the customer who owns the session, while status is "requires_action". */
  clientSecret?: string;
}

export interface ExecutedEffectRecord {
  type: WorkflowEffectType;
  status: 'executed' | 'skipped';
  details?: Record<string, unknown>;
}

export interface EffectExecutionContext {
  tenantId: string;
  session: CheckoutSession;
  effect: WorkflowEffect;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  timestamp: string;
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: EventBusAdapter;
  generateId: (prefix: string) => string;
}

export type CustomEffectHandler = (
  ctx: EffectExecutionContext,
) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;

/** Facts that pricing rules can read and that therefore affect the price. */
export interface ResolvedPricingContext {
  metrics?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  customer?: Record<string, unknown>;
}

export interface PricingContextRequest {
  auth: KinetikAuthContext;
  product: Product;
  /** Product inputs, already validated against the product's inputSchema. */
  inputs: Record<string, unknown>;
  /** What the client sent. Untrusted when auth.role is "customer". */
  requested: ResolvedPricingContext;
  timestamp: string;
}

export type PricingContextResolver = (
  request: PricingContextRequest,
) => Promise<ResolvedPricingContext> | ResolvedPricingContext;

export type SessionAction = 'read' | 'event' | 'telemetry' | 'stream';

export interface SessionAuthorizationRequest {
  auth: KinetikAuthContext;
  session: CheckoutSession;
  action: SessionAction;
}

export interface KinetikCorsConfig {
  /** Allowed browser origins, or `'*'` to allow any origin. Default: `'*'`. */
  origins?: '*' | readonly string[];
  allowMethods?: readonly string[];
  allowHeaders?: readonly string[];
  maxAge?: number;
}

export interface KinetikServerConfig {
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: EventBusAdapter;
  auth: KinetikAuthConfig;
  /** Enables CORS headers and preflight `OPTIONS` handling before auth middleware. */
  cors?: boolean | KinetikCorsConfig;
  now?: () => string;
  generateId?: (prefix: string) => string;
  defaultQuoteTtlSeconds?: number;
  customEffectHandlers?: Record<string, CustomEffectHandler>;
  /**
   * Computes trip distance, surge, geofences, loyalty tier and similar facts on the server. Its
   * result replaces whatever a customer sent; operator, system and admin values take precedence.
   */
  resolvePricingContext?: PricingContextResolver;
  /**
   * Lets customers supply metrics, environment and customer attributes, and so choose their own
   * price. For local simulators and tests only. Default: false.
   */
  allowClientPricingContext?: boolean;
  /**
   * Further restricts session access, e.g. to the assigned operator. Runs after the built-in check
   * that customers own the session, and cannot widen it.
   */
  authorizeSession?: (request: SessionAuthorizationRequest) => Promise<boolean> | boolean;
  /**
   * How long an interrupted transition stays locked before it can be resumed. Set it above your
   * payment provider's request timeout. Default: 120.
   */
  transitionLeaseSeconds?: number;
  /**
   * How long RESERVE_INVENTORY keeps stock for a customer who has not paid, and how long a customer
   * has to authenticate a payment before others can get its stock. Default: 900.
   */
  inventoryReservationTtlSeconds?: number;
  /**
   * Optional HMAC-SHA256 secret used to sign pricing audit records returned by
   * `GET /v1/checkout/sessions/:sessionId/audit`.
   */
  auditSigningSecret?: string;
  /** Optional key identifier included in signed pricing audit records. */
  auditSigningKeyId?: string;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  issues?: ValidationIssue[];
}

export interface ApiErrorEnvelope {
  ok: false;
  error: ApiErrorPayload;
}
