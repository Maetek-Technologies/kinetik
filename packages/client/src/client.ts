import type {
  CheckoutSession,
  CheckoutWorkflow,
  Customer,
  ListCustomersOptions,
  ListSessionsOptions,
  PricingAuditRecord,
  Product,
  PublishDefinitionsInput,
  PublishDefinitionsResult,
  ReconciliationOptions,
  ReconciliationReport,
  RuleSet,
  SessionReplayResult,
  SessionSummaryReport,
  StockLevel,
  SummarizeSessionsOptions,
  SweepOptions,
  SweepReport,
  ValidationIssue,
} from '@maetek/kinetik-core';
import { KinetikClientError } from './errors';
import { subscribeToSessionStream } from './sse';
import type {
  AdminUpdateCustomerRequest,
  CatalogProductResponse,
  CreateQuoteRequest,
  CreateQuoteResponse,
  CreateSessionRequest,
  CreateSessionResponse,
  DispatchEventRequest,
  DispatchEventResponse,
  EnsurePaymentCustomerResponse,
  EstimateQuoteRequest,
  EstimateQuoteResponse,
  FetchLike,
  GetCustomerResponse,
  GetQuoteResponse,
  GetRuleSetVersionResponse,
  GetSessionResponse,
  GetWorkflowVersionResponse,
  HealthResponse,
  KinetikClientConfig,
  LinkCustomerIdentityRequest,
  ListCustomersResponse,
  ListRuleSetVersionsResponse,
  ListSessionsResponse,
  ListWorkflowVersionsResponse,
  PublishTelemetryRequest,
  PublishTelemetryResponse,
  ReconciliationResponse,
  ReplaySessionRequest,
  ReplaySessionResponse,
  RequestOptions,
  SaveDefinitionRequestOptions,
  SessionAuditResponse,
  SessionReportResponse,
  SessionSubscription,
  StreamSessionOptions,
  StreamTenantEventsOptions,
  SweepResponse,
  UpdateCustomerMeRequest,
  UpdateSessionMetadataRequest,
} from './types';

const CONFIRM_ATTEMPTS = 6;
const CONFIRM_RETRY_MS = 500;

function defaultGenerateIdempotencyKey(): string {
  const globalCrypto = globalThis.crypto;
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return globalCrypto.randomUUID();
  }
  return `idem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function appendSessionFilterParams(query: URLSearchParams, params?: ListSessionsOptions): void {
  if (!params) {
    return;
  }
  if (params.state !== undefined) {
    query.set('state', params.state);
  }
  if (params.states !== undefined && params.states.length > 0) {
    query.set('states', params.states.join(','));
  }
  if (params.status !== undefined) {
    query.set('status', params.status);
  }
  if (params.customerId !== undefined) {
    query.set('customerId', params.customerId);
  }
  if (params.operatorId !== undefined) {
    query.set('operatorId', params.operatorId);
  }
  if (params.productId !== undefined) {
    query.set('productId', params.productId);
  }
  if (params.hasPendingTransition !== undefined) {
    query.set('hasPendingTransition', String(params.hasPendingTransition));
  }
  if (params.paymentStatus !== undefined) {
    query.set('paymentStatus', params.paymentStatus);
  }
  if (params.createdAfter !== undefined) {
    query.set('createdAfter', params.createdAfter);
  }
  if (params.createdBefore !== undefined) {
    query.set('createdBefore', params.createdBefore);
  }
  if (params.updatedAfter !== undefined) {
    query.set('updatedAfter', params.updatedAfter);
  }
  if (params.updatedBefore !== undefined) {
    query.set('updatedBefore', params.updatedBefore);
  }
  if (params.metadata !== undefined) {
    for (const [key, value] of Object.entries(params.metadata)) {
      if (value !== undefined) {
        query.set(`metadata.${key}`, String(value));
      }
    }
  }
  if (params.excludeMetadata !== undefined) {
    for (const [key, value] of Object.entries(params.excludeMetadata)) {
      if (value !== undefined) {
        query.set(`excludeMetadata.${key}`, String(value));
      }
    }
  }
  if (params.sortBy !== undefined) {
    query.set('sortBy', params.sortBy);
  }
  if (params.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  if (params.cursor !== undefined) {
    query.set('cursor', params.cursor);
  }
}

function buildSessionReportPath(basePath: string, options?: SummarizeSessionsOptions): string {
  const query = new URLSearchParams();
  appendSessionFilterParams(query, options);
  if (options?.groupBy !== undefined) {
    query.set('groupBy', options.groupBy);
  }
  if (options?.timeZone !== undefined) {
    query.set('timeZone', options.timeZone);
  }
  const qs = query.toString();
  return `${basePath}${qs ? `?${qs}` : ''}`;
}

interface EnvelopeSuccess<T> {
  ok: true;
  data: T;
}

interface EnvelopeError {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    issues?: ValidationIssue[];
  };
}

type ApiEnvelope<T> = EnvelopeSuccess<T> | EnvelopeError;

export interface KinetikAdminClient {
  upsertProduct(product: Product, options?: SaveDefinitionRequestOptions): Promise<Product>;
  listProducts(options?: { activeOnly?: boolean } & RequestOptions): Promise<Product[]>;
  upsertRuleSet(ruleSet: RuleSet, options?: SaveDefinitionRequestOptions): Promise<RuleSet>;
  listRuleSets(options?: RequestOptions): Promise<RuleSet[]>;
  listRuleSetVersions(ruleSetId: string, options?: RequestOptions): Promise<RuleSet[]>;
  getRuleSetVersion(ruleSetId: string, version: number, options?: RequestOptions): Promise<RuleSet>;
  upsertWorkflow(
    workflow: CheckoutWorkflow,
    options?: SaveDefinitionRequestOptions,
  ): Promise<CheckoutWorkflow>;
  listWorkflows(options?: RequestOptions): Promise<CheckoutWorkflow[]>;
  listWorkflowVersions(workflowId: string, options?: RequestOptions): Promise<CheckoutWorkflow[]>;
  getWorkflowVersion(
    workflowId: string,
    version: number,
    options?: RequestOptions,
  ): Promise<CheckoutWorkflow>;
  publishDefinitions(
    input: PublishDefinitionsInput,
    options?: RequestOptions,
  ): Promise<PublishDefinitionsResult>;
  listStock(options?: RequestOptions): Promise<StockLevel[]>;
  getStock(sku: string, options?: RequestOptions): Promise<StockLevel>;
  /** Replaces the on-hand count, e.g. after a stocktake. Use adjustStock for deliveries. */
  setStock(sku: string, onHand: number, options?: RequestOptions): Promise<StockLevel>;
  /** Adds or removes units. Not idempotent: after a timeout, check getStock before retrying. */
  adjustStock(sku: string, delta: number, options?: RequestOptions): Promise<StockLevel>;
  listCustomers(options?: ListCustomersOptions & RequestOptions): Promise<ListCustomersResponse>;
  getCustomer(customerId: string, options?: RequestOptions): Promise<Customer>;
  upsertCustomer(
    customer: Partial<Customer> & { id?: string },
    options?: RequestOptions,
  ): Promise<Customer>;
  updateCustomer(
    customerId: string,
    input: AdminUpdateCustomerRequest,
    options?: RequestOptions,
  ): Promise<Customer>;
  linkCustomerIdentity(
    customerId: string,
    input: LinkCustomerIdentityRequest,
    options?: RequestOptions,
  ): Promise<Customer>;
  unlinkCustomerIdentity(
    customerId: string,
    provider: string,
    subject: string,
    options?: RequestOptions,
  ): Promise<Customer>;
  ensurePaymentCustomer(
    customerId: string,
    options?: RequestOptions,
  ): Promise<EnsurePaymentCustomerResponse>;
  getReconciliationReport(
    options?: Omit<ReconciliationOptions, 'dryRun'> & RequestOptions,
  ): Promise<ReconciliationReport>;
  runReconciliation(
    options?: ReconciliationOptions & RequestOptions,
  ): Promise<ReconciliationReport>;
  sweep(options?: SweepOptions & RequestOptions): Promise<SweepReport>;
  getSessionReport(
    options?: SummarizeSessionsOptions & RequestOptions,
  ): Promise<SessionSummaryReport>;
  replaySession(
    sessionId: string,
    input?: ReplaySessionRequest,
    options?: RequestOptions,
  ): Promise<SessionReplayResult>;
  updateSessionMetadata(
    sessionId: string,
    input: UpdateSessionMetadataRequest,
    options?: RequestOptions,
  ): Promise<CheckoutSession>;
}

export class KinetikClient {
  public readonly admin: KinetikAdminClient;

  private readonly baseUrl: string;
  private readonly tenantId?: string;
  private readonly getAuthToken?: KinetikClientConfig['getAuthToken'];
  private readonly defaultHeaders: Record<string, string>;
  private readonly fetchImpl: FetchLike;
  private readonly generateIdempotencyKey: () => string;

  constructor(config: KinetikClientConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.tenantId = config.tenantId;
    this.getAuthToken = config.getAuthToken;
    this.defaultHeaders = { ...(config.headers ?? {}) };
    this.fetchImpl = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.generateIdempotencyKey = config.generateIdempotencyKey ?? defaultGenerateIdempotencyKey;

    this.admin = {
      upsertProduct: async (product, options) => {
        const res = await this.request<{ product: Product }>(
          'POST',
          '/v1/admin/products',
          this.buildDefinitionSaveRequest(product, options),
        );
        return res.product;
      },
      listProducts: async (options) => {
        const query = options?.activeOnly ? '?activeOnly=true' : '';
        const res = await this.request<{ products: Product[] }>(
          'GET',
          `/v1/admin/products${query}`,
          { options },
        );
        return res.products;
      },
      upsertRuleSet: async (ruleSet, options) => {
        const res = await this.request<{ ruleSet: RuleSet }>(
          'POST',
          '/v1/admin/rulesets',
          this.buildDefinitionSaveRequest(ruleSet, options),
        );
        return res.ruleSet;
      },
      listRuleSets: async (options) => {
        const res = await this.request<{ ruleSets: RuleSet[] }>('GET', '/v1/admin/rulesets', {
          options,
        });
        return res.ruleSets;
      },
      listRuleSetVersions: async (ruleSetId, options) => {
        const res = await this.request<ListRuleSetVersionsResponse>(
          'GET',
          `/v1/admin/rulesets/${encodeURIComponent(ruleSetId)}/versions`,
          { options },
        );
        return res.versions;
      },
      getRuleSetVersion: async (ruleSetId, version, options) => {
        const res = await this.request<GetRuleSetVersionResponse>(
          'GET',
          `/v1/admin/rulesets/${encodeURIComponent(ruleSetId)}/versions/${encodeURIComponent(String(version))}`,
          { options },
        );
        return res.ruleSet;
      },
      upsertWorkflow: async (workflow, options) => {
        const res = await this.request<{ workflow: CheckoutWorkflow }>(
          'POST',
          '/v1/admin/workflows',
          this.buildDefinitionSaveRequest(workflow, options),
        );
        return res.workflow;
      },
      listWorkflows: async (options) => {
        const res = await this.request<{ workflows: CheckoutWorkflow[] }>(
          'GET',
          '/v1/admin/workflows',
          { options },
        );
        return res.workflows;
      },
      listWorkflowVersions: async (workflowId, options) => {
        const res = await this.request<ListWorkflowVersionsResponse>(
          'GET',
          `/v1/admin/workflows/${encodeURIComponent(workflowId)}/versions`,
          { options },
        );
        return res.versions;
      },
      getWorkflowVersion: async (workflowId, version, options) => {
        const res = await this.request<GetWorkflowVersionResponse>(
          'GET',
          `/v1/admin/workflows/${encodeURIComponent(workflowId)}/versions/${encodeURIComponent(String(version))}`,
          { options },
        );
        return res.workflow;
      },
      publishDefinitions: async (input, options) => {
        return this.request<PublishDefinitionsResult>('POST', '/v1/admin/definitions/publish', {
          body: input,
          options,
        });
      },
      listStock: async (options) => {
        const res = await this.request<{ stock: StockLevel[] }>('GET', '/v1/admin/inventory', {
          options,
        });
        return res.stock;
      },
      getStock: (sku, options) => this.requestStock('GET', sku, '', undefined, options),
      setStock: (sku, onHand, options) => this.requestStock('PUT', sku, '', { onHand }, options),
      adjustStock: (sku, delta, options) =>
        this.requestStock('POST', sku, '/adjust', { delta }, options),
      listCustomers: async (options) => {
        const query = new URLSearchParams();
        if (options?.status !== undefined) query.set('status', options.status);
        if (options?.email !== undefined) query.set('email', options.email);
        if (options?.provider !== undefined) query.set('provider', options.provider);
        if (options?.query !== undefined) query.set('query', options.query);
        if (options?.limit !== undefined) query.set('limit', String(options.limit));
        if (options?.cursor !== undefined) query.set('cursor', options.cursor);
        const qs = query.toString();
        return this.request<ListCustomersResponse>(
          'GET',
          `/v1/admin/customers${qs ? `?${qs}` : ''}`,
          { options },
        );
      },
      getCustomer: async (customerId, options) => {
        const res = await this.request<GetCustomerResponse>(
          'GET',
          `/v1/admin/customers/${encodeURIComponent(customerId)}`,
          { options },
        );
        return res.customer;
      },
      upsertCustomer: async (customer, options) => {
        const res = await this.request<GetCustomerResponse>('POST', '/v1/admin/customers', {
          body: customer,
          options,
        });
        return res.customer;
      },
      updateCustomer: async (customerId, input, options) => {
        const res = await this.request<GetCustomerResponse>(
          'PATCH',
          `/v1/admin/customers/${encodeURIComponent(customerId)}`,
          { body: input, options },
        );
        return res.customer;
      },
      linkCustomerIdentity: async (customerId, input, options) => {
        const res = await this.request<GetCustomerResponse>(
          'POST',
          `/v1/admin/customers/${encodeURIComponent(customerId)}/identities`,
          { body: input, options },
        );
        return res.customer;
      },
      unlinkCustomerIdentity: async (customerId, provider, subject, options) => {
        const res = await this.request<GetCustomerResponse>(
          'DELETE',
          `/v1/admin/customers/${encodeURIComponent(customerId)}/identities/${encodeURIComponent(provider)}/${encodeURIComponent(subject)}`,
          { options },
        );
        return res.customer;
      },
      ensurePaymentCustomer: async (customerId, options) => {
        return this.request<EnsurePaymentCustomerResponse>(
          'POST',
          `/v1/admin/customers/${encodeURIComponent(customerId)}/payment-customer`,
          { options },
        );
      },
      getReconciliationReport: async (options) => {
        const query = new URLSearchParams();
        if (options?.maxAutoResumeAgeHours !== undefined) {
          query.set('maxAutoResumeAgeHours', String(options.maxAutoResumeAgeHours));
        }
        if (options?.holdWarningHours !== undefined) {
          query.set('holdWarningHours', String(options.holdWarningHours));
        }
        if (options?.limit !== undefined) {
          query.set('limit', String(options.limit));
        }
        const qs = query.toString();
        const res = await this.request<ReconciliationResponse>(
          'GET',
          `/v1/admin/reconciliation${qs ? `?${qs}` : ''}`,
          { options },
        );
        return res.report;
      },
      runReconciliation: async (options) => {
        const res = await this.request<ReconciliationResponse>(
          'POST',
          '/v1/admin/reconciliation/run',
          {
            body: {
              dryRun: options?.dryRun ?? false,
              ...(options?.maxAutoResumeAgeHours !== undefined
                ? { maxAutoResumeAgeHours: options.maxAutoResumeAgeHours }
                : {}),
              ...(options?.holdWarningHours !== undefined
                ? { holdWarningHours: options.holdWarningHours }
                : {}),
              ...(options?.limit !== undefined ? { limit: options.limit } : {}),
            },
            options,
          },
        );
        return res.report;
      },
      sweep: async (options) => {
        const res = await this.request<SweepResponse>('POST', '/v1/admin/sweep', {
          body: {
            ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
            ...(options?.skipTimeouts !== undefined ? { skipTimeouts: options.skipTimeouts } : {}),
            ...(options?.skipReconciliation !== undefined
              ? { skipReconciliation: options.skipReconciliation }
              : {}),
            ...(options?.timeoutLimit !== undefined ? { timeoutLimit: options.timeoutLimit } : {}),
            ...(options?.maxAutoResumeAgeHours !== undefined
              ? { maxAutoResumeAgeHours: options.maxAutoResumeAgeHours }
              : {}),
            ...(options?.holdWarningHours !== undefined
              ? { holdWarningHours: options.holdWarningHours }
              : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
          options,
        });
        return res.report;
      },
      getSessionReport: async (options) => {
        const res = await this.request<SessionReportResponse>(
          'GET',
          buildSessionReportPath('/v1/admin/reports/sessions', options),
          { options },
        );
        return res.report;
      },
      replaySession: async (sessionId, input, options) => {
        const res = await this.request<ReplaySessionResponse>(
          'POST',
          `/v1/admin/sessions/${encodeURIComponent(sessionId)}/replay`,
          {
            body: input ?? {},
            options,
          },
        );
        return res.replay;
      },
      updateSessionMetadata: async (sessionId, input, options) => {
        const res = await this.request<{ session: CheckoutSession }>(
          'PATCH',
          `/v1/admin/sessions/${encodeURIComponent(sessionId)}/metadata`,
          {
            body: input,
            options,
          },
        );
        return res.session;
      },
    };
  }

  private buildDefinitionSaveRequest<T extends object>(
    definition: T,
    options?: SaveDefinitionRequestOptions,
  ): { body: Record<string, unknown>; options?: RequestOptions } {
    if (!options) {
      return { body: definition as Record<string, unknown> };
    }
    const { expectedVersion, allowAutoIncrement, ...requestOptions } = options;
    const body: Record<string, unknown> = { ...(definition as Record<string, unknown>) };
    const headers: Record<string, string> = { ...(requestOptions.headers ?? {}) };

    if (expectedVersion !== undefined) {
      body.expectedVersion = expectedVersion;
      const hasIfMatch = Object.keys(headers).some((key) => key.toLowerCase() === 'if-match');
      if (!hasIfMatch) {
        headers['If-Match'] = expectedVersion === null ? '"0"' : `"${expectedVersion}"`;
      }
    }
    if (allowAutoIncrement !== undefined) {
      body.allowAutoIncrement = allowAutoIncrement;
    }

    return {
      body,
      options: { ...requestOptions, headers },
    };
  }

  private async requestStock(
    method: string,
    sku: string,
    suffix: string,
    body: unknown,
    options?: RequestOptions,
  ): Promise<StockLevel> {
    const path = `/v1/admin/inventory/${encodeURIComponent(sku)}${suffix}`;
    const res = await this.request<{ stock: StockLevel }>(method, path, { body, options });
    return res.stock;
  }

  private async buildHeaders(
    options?: RequestOptions,
    includeJson = false,
    includeAuth = true,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = { ...this.defaultHeaders };

    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }

    if (this.tenantId) {
      headers['X-Kinetik-Tenant'] = this.tenantId;
    }

    if (includeAuth && this.getAuthToken) {
      const token = await this.getAuthToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    if (options?.headers) {
      Object.assign(headers, options.headers);
    }

    if (options?.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    return headers;
  }

  private async request<T>(
    method: string,
    path: string,
    params: { body?: unknown; options?: RequestOptions; includeAuth?: boolean } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const hasBody = params.body !== undefined;
    const headers = await this.buildHeaders(params.options, hasBody, params.includeAuth ?? true);

    const response = await this.fetchImpl(url, {
      method,
      headers,
      body: hasBody ? JSON.stringify(params.body) : undefined,
      signal: params.options?.signal,
    });

    let rawPayload: unknown;
    try {
      rawPayload = await response.json();
    } catch {
      throw new KinetikClientError({
        status: response.status,
        code: 'INVALID_RESPONSE',
        message: `Expected JSON response from ${method} ${path} (status ${response.status})`,
      });
    }

    const payload = rawPayload as ApiEnvelope<T> | null | undefined;
    if (!response.ok || !payload || payload.ok !== true) {
      if (
        payload &&
        payload.ok === false &&
        payload.error &&
        typeof payload.error.code === 'string' &&
        typeof payload.error.message === 'string'
      ) {
        throw new KinetikClientError({
          status: response.status,
          code: payload.error.code,
          message: payload.error.message,
          details: payload.error.details,
          issues: payload.error.issues,
        });
      }
      throw new KinetikClientError({
        status: response.status,
        code: 'REQUEST_FAILED',
        message: `Request ${method} ${path} failed with status ${response.status}`,
      });
    }

    return payload.data;
  }

  async health(options?: RequestOptions): Promise<HealthResponse> {
    return this.request<HealthResponse>('GET', '/v1/health', { options });
  }

  async getProduct(slug: string, options?: RequestOptions): Promise<CatalogProductResponse> {
    return this.request<CatalogProductResponse>(
      'GET',
      `/v1/catalog/products/${encodeURIComponent(slug)}`,
      { options },
    );
  }

  async createQuote(
    input: CreateQuoteRequest,
    options?: RequestOptions,
  ): Promise<CreateQuoteResponse> {
    return this.request<CreateQuoteResponse>('POST', '/v1/quotes', {
      body: input,
      options,
    });
  }

  async getQuote(quoteId: string, options?: RequestOptions): Promise<GetQuoteResponse> {
    return this.request<GetQuoteResponse>('GET', `/v1/quotes/${encodeURIComponent(quoteId)}`, {
      options,
    });
  }

  async estimateQuote(
    input: EstimateQuoteRequest,
    options?: RequestOptions,
  ): Promise<EstimateQuoteResponse> {
    return this.request<EstimateQuoteResponse>('POST', '/v1/quotes/estimate', {
      body: input,
      options,
      includeAuth: false,
    });
  }

  async createSession(
    input: CreateSessionRequest,
    options?: RequestOptions,
  ): Promise<CreateSessionResponse> {
    const idempotencyKey = options?.idempotencyKey ?? this.generateIdempotencyKey();
    return this.request<CreateSessionResponse>('POST', '/v1/checkout/sessions', {
      body: input,
      options: { ...options, idempotencyKey },
    });
  }

  async listSessions(
    params?: ListSessionsOptions,
    options?: RequestOptions,
  ): Promise<ListSessionsResponse> {
    const query = new URLSearchParams();
    appendSessionFilterParams(query, params);
    const qs = query.toString();
    return this.request<ListSessionsResponse>('GET', `/v1/checkout/sessions${qs ? `?${qs}` : ''}`, {
      options,
    });
  }

  async getOperatorSessionReport(
    options?: SummarizeSessionsOptions & RequestOptions,
  ): Promise<SessionSummaryReport> {
    const res = await this.request<SessionReportResponse>(
      'GET',
      buildSessionReportPath('/v1/operator/reports/sessions', options),
      { options },
    );
    return res.report;
  }

  async getSession(sessionId: string, options?: RequestOptions): Promise<GetSessionResponse> {
    return this.request<GetSessionResponse>(
      'GET',
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      { options },
    );
  }

  async getSessionAudit(sessionId: string, options?: RequestOptions): Promise<PricingAuditRecord> {
    const res = await this.request<SessionAuditResponse>(
      'GET',
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/audit`,
      { options },
    );
    return res.audit;
  }

  async dispatchEvent(
    sessionId: string,
    input: DispatchEventRequest,
    options?: RequestOptions,
  ): Promise<DispatchEventResponse> {
    const idempotencyKey = options?.idempotencyKey ?? this.generateIdempotencyKey();
    return this.request<DispatchEventResponse>(
      'POST',
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/events`,
      {
        body: input,
        options: { ...options, idempotencyKey },
      },
    );
  }

  /**
   * Finishes the transition that waited for the customer to authenticate a payment. Call it when
   * the payment provider's SDK returns, whether or not the customer succeeded.
   */
  async confirmPayment(sessionId: string, options?: RequestOptions): Promise<GetSessionResponse> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.request<GetSessionResponse>(
          'POST',
          `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/payment/confirm`,
          { options },
        );
      } catch (error) {
        // The provider's webhook usually arrives at the same moment and may be finishing it.
        const busy =
          error instanceof KinetikClientError &&
          (error.code === 'TRANSITION_IN_PROGRESS' || error.code === 'SESSION_CONFLICT');
        if (!busy || attempt === CONFIRM_ATTEMPTS || options?.signal?.aborted) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_MS));
      }
    }
  }

  async publishTelemetry(
    sessionId: string,
    input: PublishTelemetryRequest,
    options?: RequestOptions,
  ): Promise<PublishTelemetryResponse> {
    return this.request<PublishTelemetryResponse>(
      'POST',
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/telemetry`,
      {
        body: input,
        options,
      },
    );
  }

  async getMe(options?: RequestOptions): Promise<GetCustomerResponse> {
    return this.request<GetCustomerResponse>('GET', '/v1/customers/me', { options });
  }

  async updateMe(
    input: UpdateCustomerMeRequest,
    options?: RequestOptions,
  ): Promise<GetCustomerResponse> {
    return this.request<GetCustomerResponse>('PATCH', '/v1/customers/me', {
      body: input,
      options,
    });
  }

  async ensurePaymentCustomer(options?: RequestOptions): Promise<EnsurePaymentCustomerResponse> {
    return this.request<EnsurePaymentCustomerResponse>(
      'POST',
      '/v1/customers/me/payment-customer',
      {
        options,
      },
    );
  }

  subscribeSession(sessionId: string, options: StreamSessionOptions): SessionSubscription {
    const url = `${this.baseUrl}/v1/checkout/sessions/${encodeURIComponent(sessionId)}/stream`;
    return subscribeToSessionStream({
      url,
      fetchImpl: this.fetchImpl,
      buildHeaders: () => this.buildHeaders(),
      options,
    });
  }

  subscribeTenantEvents(options: StreamTenantEventsOptions): SessionSubscription {
    const query = new URLSearchParams();
    if (options.types && options.types.length > 0) {
      query.set('types', options.types.join(','));
    }
    const qs = query.toString();
    const url = `${this.baseUrl}/v1/admin/events/stream${qs ? `?${qs}` : ''}`;
    return subscribeToSessionStream({
      url,
      fetchImpl: this.fetchImpl,
      buildHeaders: () => this.buildHeaders(),
      options,
    });
  }

  subscribeOperatorEvents(options: StreamTenantEventsOptions): SessionSubscription {
    const query = new URLSearchParams();
    if (options.types && options.types.length > 0) {
      query.set('types', options.types.join(','));
    }
    const qs = query.toString();
    const url = `${this.baseUrl}/v1/operator/events/stream${qs ? `?${qs}` : ''}`;
    return subscribeToSessionStream({
      url,
      fetchImpl: this.fetchImpl,
      buildHeaders: () => this.buildHeaders(),
      options,
    });
  }
}

export function createKinetikClient(config: KinetikClientConfig): KinetikClient {
  return new KinetikClient(config);
}
