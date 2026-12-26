import type {
  CheckoutSession,
  CheckoutWorkflow,
  Customer,
  CustomerProfile,
  CustomerStatus,
  EnvironmentContext,
  GeoPoint,
  KinetikStreamEvent,
  KinetikStreamEventType,
  PaymentIntentStatus,
  PricingAuditRecord,
  Product,
  PublishDefinitionsInput,
  PublishDefinitionsResult,
  QuoteResult,
  ReconciliationReport,
  RuleSet,
  SaveDefinitionOptions,
  SavedAddress,
  SessionMetadataValue,
  SessionQuoteSummary,
  SessionReplayResult,
  SessionSummaryReport,
  StoredQuote,
  SweepReport,
  UiStep,
  WorkflowEffectType,
  WorkflowTransition,
} from '@maetek/kinetik-core';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface KinetikClientConfig {
  baseUrl: string;
  tenantId?: string;
  getAuthToken?: () => string | null | undefined | Promise<string | null | undefined>;
  headers?: Record<string, string>;
  fetch?: FetchLike;
  generateIdempotencyKey?: () => string;
}

export interface RequestOptions {
  idempotencyKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SaveDefinitionRequestOptions extends RequestOptions, SaveDefinitionOptions {}

export type PublishDefinitionsRequest = PublishDefinitionsInput;
export type PublishDefinitionsResponse = PublishDefinitionsResult;

export interface ExecutedEffectSummary {
  type: WorkflowEffectType;
  status: 'executed' | 'skipped';
  details?: Record<string, unknown>;
}

export interface HealthResponse {
  status: string;
  timestamp: string;
}

export interface CatalogProductResponse {
  product: Product;
  workflow: CheckoutWorkflow | null;
  /** Null when the product's stock is not tracked (or `slotStart` was omitted for a time-slot resource). */
  inventory: { inStock: boolean; available?: number; capacity?: number; sku?: string } | null;
}

export interface ReconciliationResponse {
  report: ReconciliationReport;
}

export interface SweepResponse {
  report: SweepReport;
}

export interface SessionAuditResponse {
  audit: PricingAuditRecord;
}

export interface ReplaySessionRequest {
  candidateRuleSet?: RuleSet;
  candidateRuleSetId?: string;
  candidateRuleSetVersion?: number;
}

export interface ReplaySessionResponse {
  replay: SessionReplayResult;
}

export interface CreateQuoteRequest {
  productSlug?: string;
  productId?: string;
  ruleSetId?: string;
  quantity?: number;
  inputs?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  promoCodes?: string[];
  customer?: Record<string, unknown>;
  environment?: Partial<EnvironmentContext>;
  metadata?: Record<string, unknown>;
  ttlSeconds?: number;
}

export interface CreateQuoteResponse {
  quote: StoredQuote;
}

export interface GetQuoteResponse {
  quote: StoredQuote;
}

export type { SessionQuoteSummary };

export interface SessionReportResponse {
  report: SessionSummaryReport;
}

export interface EstimateQuoteRequest {
  tenantId?: string;
  productSlug?: string;
  productId?: string;
  ruleSetId?: string;
  quantity?: number;
  inputs?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  promoCodes?: string[];
  customer?: Record<string, unknown>;
  environment?: Partial<EnvironmentContext>;
  metadata?: Record<string, unknown>;
}

export interface EstimateQuoteResponse {
  estimate: QuoteResult;
  productId: string;
  productSlug: string;
  ruleSetId: string;
  ruleSetVersion: number;
}

export interface CreateSessionRequest {
  quoteId?: string;
  productId?: string;
  workflowId?: string;
  /** Owner of the session. Ignored for customers, who always own the sessions they create. */
  customerId?: string;
  initialContext?: Record<string, unknown>;
  /** Optional back-office-writable primitive metadata tags (visible on session reads/snapshots; rejected with 403 for customers and operators). Do not store secrets or sensitive internal notes. */
  metadata?: Record<string, SessionMetadataValue>;
}

export interface UpdateSessionMetadataRequest {
  metadata: Record<string, SessionMetadataValue | null>;
  mode?: 'merge' | 'replace';
}

export interface CreateSessionResponse {
  session: CheckoutSession;
  currentStep: UiStep | null;
  availableTransitions: WorkflowTransition[];
  effectsExecuted: ExecutedEffectSummary[];
  quoteSummary: SessionQuoteSummary | null;
}

export interface GetSessionResponse {
  session: CheckoutSession;
  currentStep: UiStep | null;
  availableTransitions: WorkflowTransition[];
  pendingPayment: PendingPayment | null;
  quoteSummary: SessionQuoteSummary | null;
}

export interface ListSessionsResponse {
  sessions: CheckoutSession[];
  nextCursor: string | null;
}

export interface ListRuleSetVersionsResponse {
  versions: RuleSet[];
}

export interface GetRuleSetVersionResponse {
  ruleSet: RuleSet;
}

export interface ListWorkflowVersionsResponse {
  versions: CheckoutWorkflow[];
}

export interface GetWorkflowVersionResponse {
  workflow: CheckoutWorkflow;
}

export interface GetCustomerResponse {
  customer: Customer;
}

export interface EnsurePaymentCustomerResponse {
  customer: Customer;
  provider: string;
  paymentCustomerId: string;
}

export interface ListCustomersResponse {
  customers: Customer[];
  nextCursor: string | null;
}

export interface UpdateCustomerMeRequest {
  profile?: CustomerProfile;
  savedAddresses?: SavedAddress[];
}

export interface AdminUpdateCustomerRequest {
  status?: CustomerStatus;
  profile?: CustomerProfile;
  attributes?: Record<string, unknown>;
  paymentCustomers?: Record<string, string>;
  savedAddresses?: SavedAddress[];
}

export interface LinkCustomerIdentityRequest {
  provider: string;
  subject: string;
  email?: string;
  emailVerified?: boolean;
  linkedAt?: string;
  metadata?: Record<string, unknown>;
}

/** A payment that waits for the customer to authenticate, e.g. with 3-D Secure. */
export interface PendingPayment {
  /** The event that continues once the payment succeeds. Absent while the session is created. */
  event?: string;
  paymentIntentId: string;
  status: PaymentIntentStatus;
  /** Pass this to the payment provider's SDK, e.g. stripe.handleNextAction({ clientSecret }). */
  clientSecret?: string;
}

export interface DispatchEventRequest {
  event: string;
  payload?: Record<string, unknown>;
  clientTimestamp?: string;
}

export interface DispatchEventResponse {
  session: CheckoutSession;
  fromState: string;
  toState: string;
  event: string;
  currentStep: UiStep | null;
  availableTransitions: WorkflowTransition[];
  effectsExecuted: ExecutedEffectSummary[];
  replayed: boolean;
}

export interface PublishTelemetryRequest {
  coordinates: GeoPoint;
  heading?: number;
  speedKmh?: number;
  etaSeconds?: number;
  clientTimestamp?: string;
}

export interface PublishTelemetryResponse {
  event: KinetikStreamEvent;
}

export type StreamConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface StreamSessionOptions {
  onEvent: (event: KinetikStreamEvent) => void;
  onError?: (error: unknown) => void;
  onStateChange?: (state: StreamConnectionState) => void;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  maxRetries?: number;
  /**
   * Maximum milliseconds an open SSE stream may remain silent (receiving neither data frames
   * nor `: keep-alive` comments) before aborting the connection and reconnecting.
   * Pass `0` to disable. Default: `45_000`.
   */
  idleTimeoutMs?: number;
  lastEventId?: string;
  signal?: AbortSignal;
}

export interface StreamTenantEventsOptions extends StreamSessionOptions {
  /** Optional subset of event types to stream (`?types=a,b`). */
  types?: readonly KinetikStreamEventType[];
}

export type StreamOperatorEventsOptions = StreamTenantEventsOptions;

export interface SessionSubscription {
  close: () => void;
  done: Promise<void>;
}
