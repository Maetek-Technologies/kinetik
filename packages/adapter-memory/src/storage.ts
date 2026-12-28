import {
  type CheckoutSession,
  type CheckoutWorkflow,
  type CompareAndSaveSessionOptions,
  type Customer,
  type CustomerIdentity,
  type CustomerPage,
  type IdempotencyRecord,
  type InventoryReservation,
  KinetikError,
  type ListCustomersOptions,
  type ListProductsOptions,
  type ListSessionsOptions,
  MAX_SESSION_METADATA_FILTER_ENTRIES,
  type Product,
  type PublishDefinitionsInput,
  type PublishDefinitionsResult,
  type RuleSet,
  type SaveDefinitionOptions,
  type SaveSessionTelemetryOptions,
  type SessionCurrencyTotals,
  type SessionPage,
  type SessionSummaryBucket,
  type SessionSummaryGroupBy,
  type SessionSummaryReport,
  type SessionTelemetrySnapshot,
  type StockLevel,
  type StorageAdapter,
  type StorageHealthResult,
  type StoredQuote,
  type SummarizeSessionsOptions,
  canonicalStockSku,
  datedSlotSkuPrefix,
  decodeKeysetCursor,
  encodeKeysetCursor,
  isReservationActive,
  isValidSessionMetadataKey,
  isValidTimeZone,
  mergeLatestTelemetry,
  planProductVersion,
  planReservation,
  planRuleSetVersion,
  planStockMerge,
  planWorkflowVersion,
} from '@maetek/kinetik-core';
import { deepClone } from './clone';

function getOrCreateBucket<T>(
  store: Map<string, Map<string, T>>,
  tenantId: string,
): Map<string, T> {
  let bucket = store.get(tenantId);
  if (!bucket) {
    bucket = new Map<string, T>();
    store.set(tenantId, bucket);
  }
  return bucket;
}

function createEmptySummaryBucket(): SessionSummaryBucket {
  return {
    count: 0,
    byStatus: {},
    byState: {},
    byPaymentStatus: {},
    byCurrency: {},
  };
}

function asFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asNonNegativeFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

interface CompiledMetadataFilters {
  includeEntries: Array<[string, string]>;
  excludeEntries: Array<[string, string]>;
}

function compileMetadataFilters(options: ListSessionsOptions): CompiledMetadataFilters {
  const includeEntries: Array<[string, string]> = [];
  const excludeEntries: Array<[string, string]> = [];
  let total = 0;

  if (options.metadata !== undefined) {
    for (const key of Object.keys(options.metadata)) {
      if (!isValidSessionMetadataKey(key)) {
        throw new KinetikError('INVALID_QUERY', `Invalid metadata filter key "${key}"`);
      }
      const value = options.metadata[key];
      if (value === undefined) {
        continue;
      }
      total += 1;
      if (total > MAX_SESSION_METADATA_FILTER_ENTRIES) {
        throw new KinetikError(
          'INVALID_QUERY',
          `At most ${MAX_SESSION_METADATA_FILTER_ENTRIES} metadata filter entries are allowed`,
        );
      }
      includeEntries.push([key, String(value)]);
    }
  }

  if (options.excludeMetadata !== undefined) {
    for (const key of Object.keys(options.excludeMetadata)) {
      if (!isValidSessionMetadataKey(key)) {
        throw new KinetikError('INVALID_QUERY', `Invalid metadata filter key "${key}"`);
      }
      const value = options.excludeMetadata[key];
      if (value === undefined) {
        continue;
      }
      total += 1;
      if (total > MAX_SESSION_METADATA_FILTER_ENTRIES) {
        throw new KinetikError(
          'INVALID_QUERY',
          `At most ${MAX_SESSION_METADATA_FILTER_ENTRIES} metadata filter entries are allowed`,
        );
      }
      excludeEntries.push([key, String(value)]);
    }
  }

  return { includeEntries, excludeEntries };
}

function resolveSessionGroupKey(
  session: CheckoutSession,
  groupBy: SessionSummaryGroupBy,
  dayFormatter?: Intl.DateTimeFormat,
): string {
  switch (groupBy) {
    case 'productId':
      return session.productId;
    case 'status':
      return session.status;
    case 'state':
      return session.currentState;
    case 'day': {
      const parsedMs = Date.parse(session.createdAt);
      return Number.isFinite(parsedMs) && dayFormatter !== undefined
        ? dayFormatter.format(new Date(parsedMs))
        : 'unknown';
    }
    case 'operatorId':
      return typeof session.operatorId === 'string' && session.operatorId.length > 0
        ? session.operatorId
        : typeof session.context.operatorId === 'string' && session.context.operatorId.length > 0
          ? session.context.operatorId
          : 'unassigned';
  }
}

function addSessionToBucket(
  bucket: SessionSummaryBucket,
  status: string,
  state: string,
  paymentStatus: string,
  currency: string | null,
  amounts: Omit<SessionCurrencyTotals, 'sessionCount' | 'netCapturedMinor'>,
): void {
  bucket.count += 1;
  bucket.byStatus[status] = (bucket.byStatus[status] ?? 0) + 1;
  bucket.byState[state] = (bucket.byState[state] ?? 0) + 1;
  bucket.byPaymentStatus[paymentStatus] = (bucket.byPaymentStatus[paymentStatus] ?? 0) + 1;
  if (currency !== null) {
    let totals = bucket.byCurrency[currency];
    if (!totals) {
      totals = {
        sessionCount: 0,
        quotedTotalMinor: 0,
        finalTotalMinor: 0,
        capturedMinor: 0,
        refundedMinor: 0,
        shortfallMinor: 0,
        tipMinor: 0,
        netCapturedMinor: 0,
      };
      bucket.byCurrency[currency] = totals;
    }
    totals.sessionCount += 1;
    totals.quotedTotalMinor += amounts.quotedTotalMinor;
    totals.finalTotalMinor += amounts.finalTotalMinor;
    totals.capturedMinor += amounts.capturedMinor;
    totals.refundedMinor += amounts.refundedMinor;
    totals.shortfallMinor += amounts.shortfallMinor;
    totals.tipMinor += amounts.tipMinor;
    totals.netCapturedMinor = totals.capturedMinor - totals.refundedMinor;
  }
}

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly products = new Map<string, Map<string, Product>>();
  private readonly productSlugs = new Map<string, Map<string, string>>();
  /** All versions of each ruleset, oldest first. */
  private readonly ruleSets = new Map<string, Map<string, RuleSet[]>>();
  /** All versions of each workflow, oldest first. */
  private readonly workflows = new Map<string, Map<string, CheckoutWorkflow[]>>();
  private readonly quotes = new Map<string, Map<string, StoredQuote>>();
  private readonly sessions = new Map<string, Map<string, CheckoutSession>>();
  private readonly sessionTelemetry = new Map<string, Map<string, SessionTelemetrySnapshot>>();
  private readonly idempotencyRecords = new Map<string, Map<string, IdempotencyRecord>>();
  private readonly stock = new Map<string, Map<string, number>>();
  private readonly reservations = new Map<string, Map<string, InventoryReservation>>();
  private readonly customers = new Map<string, Map<string, Customer>>();
  private readonly customerIdentities = new Map<string, Map<string, string>>();

  private saveProductSync(
    tenantId: string,
    product: Product,
    options?: SaveDefinitionOptions,
  ): Product {
    const bucket = getOrCreateBucket(this.products, tenantId);
    const slugIndex = getOrCreateBucket(this.productSlugs, tenantId);

    const previous = bucket.get(product.id) ?? null;
    const previousVersion = previous ? ((previous as { version?: number }).version ?? 1) : null;
    const saved = planProductVersion(previous, product, options);

    if (previous !== null && saved.version === previousVersion) {
      return deepClone(saved);
    }

    const existingOwner = slugIndex.get(saved.slug);
    if (existingOwner !== undefined && existingOwner !== saved.id) {
      throw new KinetikError(
        'DUPLICATE_SLUG',
        `Product slug "${saved.slug}" is already used by product "${existingOwner}" in tenant "${tenantId}"`,
        { tenantId, slug: saved.slug, existingProductId: existingOwner },
      );
    }

    if (previous && previous.slug !== saved.slug) {
      slugIndex.delete(previous.slug);
    }

    const cloned = deepClone(saved);
    bucket.set(cloned.id, cloned);
    slugIndex.set(cloned.slug, cloned.id);
    return deepClone(cloned);
  }

  async saveProduct(
    tenantId: string,
    product: Product,
    options?: SaveDefinitionOptions,
  ): Promise<Product> {
    return this.saveProductSync(tenantId, product, options);
  }

  async getProductById(tenantId: string, productId: string): Promise<Product | null> {
    const found = this.products.get(tenantId)?.get(productId);
    return found ? deepClone(found) : null;
  }

  async getProductBySlug(tenantId: string, slug: string): Promise<Product | null> {
    const productId = this.productSlugs.get(tenantId)?.get(slug);
    if (!productId) {
      return null;
    }
    return this.getProductById(tenantId, productId);
  }

  async listProducts(tenantId: string, options?: ListProductsOptions): Promise<Product[]> {
    const bucket = this.products.get(tenantId);
    if (!bucket) {
      return [];
    }
    const items = Array.from(bucket.values());
    const filtered = options?.activeOnly ? items.filter((item) => item.active) : items;
    return filtered.map((item) => deepClone(item));
  }

  private saveRuleSetSync(
    tenantId: string,
    ruleSet: RuleSet,
    options?: SaveDefinitionOptions,
  ): RuleSet {
    const versions = getOrCreateBucket(this.ruleSets, tenantId);
    const existing = versions.get(ruleSet.id) ?? [];
    const latest = existing.at(-1) ?? null;
    const saved = planRuleSetVersion(latest, ruleSet, options);
    if (saved !== latest) {
      versions.set(ruleSet.id, [...existing, deepClone(saved)]);
    }
    return deepClone(saved);
  }

  async saveRuleSet(
    tenantId: string,
    ruleSet: RuleSet,
    options?: SaveDefinitionOptions,
  ): Promise<RuleSet> {
    return this.saveRuleSetSync(tenantId, ruleSet, options);
  }

  async getRuleSetById(tenantId: string, ruleSetId: string): Promise<RuleSet | null> {
    const latest = this.ruleSets.get(tenantId)?.get(ruleSetId)?.at(-1);
    return latest ? deepClone(latest) : null;
  }

  private listSortedVersions<T extends { version: number }>(
    bucket: Map<string, Map<string, T[]>>,
    tenantId: string,
    id: string,
  ): T[] {
    const versions = bucket.get(tenantId)?.get(id);
    if (!versions) {
      return [];
    }
    return [...versions].sort((a, b) => b.version - a.version).map((item) => deepClone(item));
  }

  async getRuleSetVersion(
    tenantId: string,
    ruleSetId: string,
    version: number,
  ): Promise<RuleSet | null> {
    const versions = this.ruleSets.get(tenantId)?.get(ruleSetId);
    const found = versions?.find((item) => item.version === version);
    return found ? deepClone(found) : null;
  }

  async listRuleSetVersions(tenantId: string, ruleSetId: string): Promise<RuleSet[]> {
    return this.listSortedVersions(this.ruleSets, tenantId, ruleSetId);
  }

  async listRuleSets(tenantId: string): Promise<RuleSet[]> {
    return Array.from(this.ruleSets.get(tenantId)?.values() ?? []).flatMap((versions) =>
      versions.slice(-1).map((item) => deepClone(item)),
    );
  }

  private saveWorkflowSync(
    tenantId: string,
    workflow: CheckoutWorkflow,
    options?: SaveDefinitionOptions,
  ): CheckoutWorkflow {
    const versions = getOrCreateBucket(this.workflows, tenantId);
    const existing = versions.get(workflow.id) ?? [];
    const latest = existing.at(-1) ?? null;
    const saved = planWorkflowVersion(latest, workflow, options);
    if (saved !== latest) {
      versions.set(workflow.id, [...existing, deepClone(saved)]);
    }
    return deepClone(saved);
  }

  async saveWorkflow(
    tenantId: string,
    workflow: CheckoutWorkflow,
    options?: SaveDefinitionOptions,
  ): Promise<CheckoutWorkflow> {
    return this.saveWorkflowSync(tenantId, workflow, options);
  }

  async publishDefinitions(
    tenantId: string,
    input: PublishDefinitionsInput,
  ): Promise<PublishDefinitionsResult> {
    const hadProducts = this.products.has(tenantId);
    const prevProducts = hadProducts ? new Map(this.products.get(tenantId)) : undefined;
    const hadSlugs = this.productSlugs.has(tenantId);
    const prevSlugs = hadSlugs ? new Map(this.productSlugs.get(tenantId)) : undefined;
    const hadRuleSets = this.ruleSets.has(tenantId);
    const prevRuleSets = hadRuleSets ? new Map(this.ruleSets.get(tenantId)) : undefined;
    const hadWorkflows = this.workflows.has(tenantId);
    const prevWorkflows = hadWorkflows ? new Map(this.workflows.get(tenantId)) : undefined;

    const restore = () => {
      if (hadProducts && prevProducts) {
        this.products.set(tenantId, prevProducts);
      } else {
        this.products.delete(tenantId);
      }
      if (hadSlugs && prevSlugs) {
        this.productSlugs.set(tenantId, prevSlugs);
      } else {
        this.productSlugs.delete(tenantId);
      }
      if (hadRuleSets && prevRuleSets) {
        this.ruleSets.set(tenantId, prevRuleSets);
      } else {
        this.ruleSets.delete(tenantId);
      }
      if (hadWorkflows && prevWorkflows) {
        this.workflows.set(tenantId, prevWorkflows);
      } else {
        this.workflows.delete(tenantId);
      }
    };

    const wrapArtifactError = (
      error: unknown,
      artifactKind: 'product' | 'ruleSet' | 'workflow',
      artifactId: string,
      label: string,
    ): never => {
      if (error instanceof KinetikError) {
        throw new KinetikError(error.code, `${label} "${artifactId}": ${error.message}`, {
          ...(error.details ?? {}),
          artifactKind,
          artifactId,
        });
      }
      throw error;
    };

    try {
      const savedProducts: Product[] = [];
      for (const entry of input.products ?? []) {
        try {
          savedProducts.push(this.saveProductSync(tenantId, entry.product, entry.options));
        } catch (error) {
          wrapArtifactError(error, 'product', entry.product.id, 'Product');
        }
      }

      let savedRuleSet: RuleSet | undefined;
      if (input.ruleSet) {
        try {
          savedRuleSet = this.saveRuleSetSync(
            tenantId,
            input.ruleSet.ruleSet,
            input.ruleSet.options,
          );
        } catch (error) {
          wrapArtifactError(error, 'ruleSet', input.ruleSet.ruleSet.id, 'RuleSet');
        }
      }

      let savedWorkflow: CheckoutWorkflow | undefined;
      if (input.workflow) {
        try {
          savedWorkflow = this.saveWorkflowSync(
            tenantId,
            input.workflow.workflow,
            input.workflow.options,
          );
        } catch (error) {
          wrapArtifactError(error, 'workflow', input.workflow.workflow.id, 'Workflow');
        }
      }

      return {
        products: savedProducts,
        ...(savedRuleSet !== undefined ? { ruleSet: savedRuleSet } : {}),
        ...(savedWorkflow !== undefined ? { workflow: savedWorkflow } : {}),
      };
    } catch (error) {
      restore();
      throw error;
    }
  }

  async getWorkflowById(tenantId: string, workflowId: string): Promise<CheckoutWorkflow | null> {
    const latest = this.workflows.get(tenantId)?.get(workflowId)?.at(-1);
    return latest ? deepClone(latest) : null;
  }

  async getWorkflowVersion(
    tenantId: string,
    workflowId: string,
    version: number,
  ): Promise<CheckoutWorkflow | null> {
    const versions = this.workflows.get(tenantId)?.get(workflowId);
    const found = versions?.find((item) => item.version === version);
    return found ? deepClone(found) : null;
  }

  async listWorkflowVersions(tenantId: string, workflowId: string): Promise<CheckoutWorkflow[]> {
    return this.listSortedVersions(this.workflows, tenantId, workflowId);
  }

  async listWorkflows(tenantId: string): Promise<CheckoutWorkflow[]> {
    return Array.from(this.workflows.get(tenantId)?.values() ?? []).flatMap((versions) =>
      versions.slice(-1).map((item) => deepClone(item)),
    );
  }

  async saveQuote(tenantId: string, quote: StoredQuote): Promise<StoredQuote> {
    const bucket = getOrCreateBucket(this.quotes, tenantId);
    const cloned = deepClone(quote);
    bucket.set(cloned.id, cloned);
    return deepClone(cloned);
  }

  async getQuoteById(tenantId: string, quoteId: string): Promise<StoredQuote | null> {
    const found = this.quotes.get(tenantId)?.get(quoteId);
    return found ? deepClone(found) : null;
  }

  async getQuotesByIds(tenantId: string, quoteIds: string[]): Promise<StoredQuote[]> {
    const bucket = this.quotes.get(tenantId);
    if (!bucket || quoteIds.length === 0) {
      return [];
    }
    const results: StoredQuote[] = [];
    for (const quoteId of new Set(quoteIds)) {
      const found = bucket.get(quoteId);
      if (found) {
        results.push(deepClone(found));
      }
    }
    return results;
  }

  async saveSession(tenantId: string, session: CheckoutSession): Promise<CheckoutSession> {
    const bucket = getOrCreateBucket(this.sessions, tenantId);
    const cloned = deepClone(session);
    bucket.set(cloned.id, cloned);
    return deepClone(cloned);
  }

  async compareAndSaveSession(
    tenantId: string,
    session: CheckoutSession,
    expectedRevision: number | null,
    options?: CompareAndSaveSessionOptions,
  ): Promise<boolean> {
    const operatorClaim = options?.operatorClaim;
    if (operatorClaim?.includeStates !== undefined && operatorClaim.excludeStates !== undefined) {
      throw new KinetikError(
        'INVALID_CONFIG',
        'operatorClaim cannot specify both includeStates and excludeStates',
      );
    }
    const bucket = getOrCreateBucket(this.sessions, tenantId);
    const existing = bucket.get(session.id);
    const currentRevision = existing ? (existing.revision ?? 0) : null;
    if (currentRevision !== expectedRevision) {
      return false;
    }
    if (operatorClaim !== undefined) {
      const includeStates = operatorClaim.includeStates;
      const excludeStates = operatorClaim.excludeStates;
      const matchesState = (state: string): boolean => {
        if (includeStates !== undefined) {
          return includeStates.includes(state);
        }
        if (excludeStates !== undefined) {
          return !excludeStates.includes(state);
        }
        return true;
      };
      if (includeStates === undefined || includeStates.length > 0) {
        let activeCount = 0;
        for (const candidate of bucket.values()) {
          if (candidate.id === session.id || candidate.status !== 'active') {
            continue;
          }
          const assignedOperatorId = candidate.operatorId ?? candidate.context.operatorId;
          const committedMatches =
            assignedOperatorId === operatorClaim.operatorId && matchesState(candidate.currentState);
          const claimingOperatorId = candidate.pendingTransition?.claimingOperatorId;
          const claimingState =
            candidate.pendingTransition?.outcome?.currentState ?? candidate.currentState;
          const claimingMatches =
            claimingOperatorId === operatorClaim.operatorId && matchesState(claimingState);
          if (committedMatches || claimingMatches) {
            activeCount += 1;
          }
        }
        if (activeCount >= operatorClaim.maxActiveSessions) {
          throw new KinetikError(
            'OPERATOR_AT_CAPACITY',
            `Operator "${operatorClaim.operatorId}" has reached the maximum of ${operatorClaim.maxActiveSessions} active sessions`,
            {
              operatorId: operatorClaim.operatorId,
              maxActiveSessions: operatorClaim.maxActiveSessions,
              activeSessionCount: activeCount,
            },
          );
        }
      }
    }
    bucket.set(session.id, deepClone(session));
    return true;
  }

  private withMergedTelemetry(tenantId: string, session: CheckoutSession): CheckoutSession {
    const cloned = deepClone(session);
    const isolated = this.sessionTelemetry.get(tenantId)?.get(session.id);
    const merged = mergeLatestTelemetry(cloned.latestTelemetry, isolated);
    if (merged === undefined) {
      return cloned;
    }
    return {
      ...cloned,
      latestTelemetry: merged === isolated ? deepClone(merged) : merged,
    };
  }

  async saveSessionTelemetry(
    tenantId: string,
    sessionId: string,
    telemetry: SessionTelemetrySnapshot,
    options?: SaveSessionTelemetryOptions,
  ): Promise<void> {
    const session = this.sessions.get(tenantId)?.get(sessionId);
    if (!session) {
      return;
    }
    if (telemetry.data?.actorRole === 'operator') {
      const requireAssignedOperator = options?.requireAssignedOperator ?? true;
      const rawOperatorId = session.operatorId ?? session.context.operatorId;
      const currentOperatorId =
        typeof rawOperatorId === 'string' && rawOperatorId.length > 0 ? rawOperatorId : undefined;
      if (typeof telemetry.data.actorId !== 'string' || telemetry.data.actorId.length === 0) {
        return;
      }
      if (requireAssignedOperator) {
        if (currentOperatorId !== telemetry.data.actorId) {
          return;
        }
      } else if (currentOperatorId !== undefined && currentOperatorId !== telemetry.data.actorId) {
        return;
      }
    }
    const bucket = getOrCreateBucket(this.sessionTelemetry, tenantId);
    const existing = bucket.get(sessionId);
    if (mergeLatestTelemetry(existing, telemetry) === telemetry) {
      bucket.set(sessionId, deepClone(telemetry));
    }
  }

  async clearSessionTelemetry(tenantId: string, sessionId: string): Promise<void> {
    this.sessionTelemetry.get(tenantId)?.delete(sessionId);
  }

  async getSessionById(tenantId: string, sessionId: string): Promise<CheckoutSession | null> {
    const found = this.sessions.get(tenantId)?.get(sessionId);
    return found ? this.withMergedTelemetry(tenantId, found) : null;
  }

  private matchesSessionFilters(
    session: CheckoutSession,
    options: ListSessionsOptions,
    metadataFilters: CompiledMetadataFilters,
    dueBeforeMs?: number,
  ): boolean {
    if (options.state !== undefined && session.currentState !== options.state) {
      return false;
    }
    if (options.states !== undefined && !options.states.includes(session.currentState)) {
      return false;
    }
    if (options.status !== undefined && session.status !== options.status) {
      return false;
    }
    if (options.customerId !== undefined && session.customerId !== options.customerId) {
      return false;
    }
    if (
      options.operatorId !== undefined &&
      (session.operatorId ?? session.context.operatorId) !== options.operatorId
    ) {
      return false;
    }
    if (options.productId !== undefined && session.productId !== options.productId) {
      return false;
    }
    if (options.hasPendingTransition === true && session.pendingTransition === undefined) {
      return false;
    }
    if (options.hasPendingTransition === false && session.pendingTransition !== undefined) {
      return false;
    }
    if (
      options.paymentStatus !== undefined &&
      session.context.paymentStatus !== options.paymentStatus
    ) {
      return false;
    }
    if (options.createdAfter !== undefined || options.createdBefore !== undefined) {
      const createdMs = Date.parse(session.createdAt);
      if (options.createdAfter !== undefined && createdMs < Date.parse(options.createdAfter)) {
        return false;
      }
      if (options.createdBefore !== undefined && createdMs > Date.parse(options.createdBefore)) {
        return false;
      }
    }
    if (options.updatedAfter !== undefined || options.updatedBefore !== undefined) {
      const updatedMs = Date.parse(session.updatedAt);
      if (options.updatedAfter !== undefined && updatedMs < Date.parse(options.updatedAfter)) {
        return false;
      }
      if (options.updatedBefore !== undefined && updatedMs > Date.parse(options.updatedBefore)) {
        return false;
      }
    }
    if (dueBeforeMs !== undefined) {
      if (!session.stateTimeoutAt) {
        return false;
      }
      const timeoutMs = Date.parse(session.stateTimeoutAt);
      if (!Number.isFinite(timeoutMs) || timeoutMs > dueBeforeMs) {
        return false;
      }
    }
    if (metadataFilters.includeEntries.length > 0) {
      const metadata = session.metadata;
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return false;
      }
      for (const [key, expected] of metadataFilters.includeEntries) {
        if (!Object.hasOwn(metadata, key)) {
          return false;
        }
        const actual = metadata[key];
        if (actual === undefined || actual === null || String(actual) !== expected) {
          return false;
        }
      }
    }
    if (metadataFilters.excludeEntries.length > 0) {
      const metadata = session.metadata;
      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        for (const [key, excluded] of metadataFilters.excludeEntries) {
          if (!Object.hasOwn(metadata, key)) {
            continue;
          }
          const actual = metadata[key];
          if (actual !== undefined && actual !== null && String(actual) === excluded) {
            return false;
          }
        }
      }
    }
    return true;
  }

  async listSessionsPage(
    tenantId: string,
    options: ListSessionsOptions = {},
  ): Promise<SessionPage> {
    const cursor = options.cursor !== undefined ? decodeKeysetCursor(options.cursor) : undefined;
    const metadataFilters = compileMetadataFilters(options);
    if (options.dueTimeoutBefore !== undefined) {
      if (cursor !== undefined) {
        throw new KinetikError(
          'INVALID_CURSOR',
          'Cursor pagination cannot be combined with dueTimeoutBefore',
        );
      }
      return {
        sessions: await this.listSessions(tenantId, options),
        nextCursor: null,
      };
    }

    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const sortBy = options.sortBy ?? 'updatedAt';
    const getSortTime = (session: CheckoutSession) =>
      sortBy === 'createdAt' ? session.createdAt : session.updatedAt;
    const cursorMs = cursor !== undefined ? Date.parse(cursor.updatedAt) : undefined;
    const sessions = Array.from(this.sessions.get(tenantId)?.values() ?? []).filter((session) => {
      if (!this.matchesSessionFilters(session, options, metadataFilters)) {
        return false;
      }
      if (cursor !== undefined && cursorMs !== undefined) {
        const sessionMs = Date.parse(getSortTime(session));
        if (sessionMs > cursorMs || (sessionMs === cursorMs && session.id >= cursor.id)) {
          return false;
        }
      }
      return true;
    });

    sessions.sort((a, b) => {
      const timeCmp = Date.parse(getSortTime(b)) - Date.parse(getSortTime(a));
      if (timeCmp !== 0) {
        return timeCmp;
      }
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });

    const hasMore = sessions.length > limit;
    const pageItems = sessions
      .slice(0, limit)
      .map((session) => this.withMergedTelemetry(tenantId, session));
    const lastItem = pageItems[pageItems.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeKeysetCursor(new Date(getSortTime(lastItem)).toISOString(), lastItem.id)
        : null;

    return { sessions: pageItems, nextCursor };
  }

  async summarizeSessions(
    tenantId: string,
    options: SummarizeSessionsOptions = {},
  ): Promise<SessionSummaryReport> {
    const metadataFilters = compileMetadataFilters(options);
    const timeZone = options.timeZone ?? 'UTC';
    if (!isValidTimeZone(timeZone)) {
      throw new KinetikError('INVALID_QUERY', `Invalid timeZone "${timeZone}"`);
    }
    const dayFormatter =
      options.groupBy === 'day'
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          })
        : undefined;
    const dueBeforeMs =
      options.dueTimeoutBefore !== undefined ? Date.parse(options.dueTimeoutBefore) : undefined;
    const overall = createEmptySummaryBucket();
    const groups: Record<string, SessionSummaryBucket> | undefined =
      options.groupBy !== undefined ? {} : undefined;

    for (const session of this.sessions.get(tenantId)?.values() ?? []) {
      if (!this.matchesSessionFilters(session, options, metadataFilters, dueBeforeMs)) {
        continue;
      }
      const paymentStatus =
        typeof session.context.paymentStatus === 'string' &&
        session.context.paymentStatus.length > 0
          ? session.context.paymentStatus
          : 'none';
      const contextCurrency =
        typeof session.context.currency === 'string' && session.context.currency.length > 0
          ? session.context.currency
          : null;
      const summaryCurrency =
        typeof session.quoteSummary?.currency === 'string' &&
        session.quoteSummary.currency.length > 0
          ? session.quoteSummary.currency
          : null;
      const currency = contextCurrency ?? summaryCurrency;

      const quotedTotalMinor =
        typeof session.context.quotedTotalMinor === 'number' &&
        Number.isFinite(session.context.quotedTotalMinor)
          ? session.context.quotedTotalMinor
          : asFiniteNumber(session.quoteSummary?.totalMinor);
      const amounts = {
        quotedTotalMinor,
        finalTotalMinor: asFiniteNumber(session.context.finalTotalMinor),
        capturedMinor: asFiniteNumber(session.context.capturedAmountMinor),
        refundedMinor: asFiniteNumber(session.context.refundedAmountMinor),
        shortfallMinor: asFiniteNumber(session.context.paymentShortfallMinor),
        tipMinor: asNonNegativeFiniteNumber(session.context.tipMinor),
      };

      addSessionToBucket(
        overall,
        session.status,
        session.currentState,
        paymentStatus,
        currency,
        amounts,
      );

      if (groups !== undefined && options.groupBy !== undefined) {
        const rawGroupKey = resolveSessionGroupKey(session, options.groupBy, dayFormatter);
        let groupBucket = groups[rawGroupKey];
        if (!groupBucket) {
          groupBucket = createEmptySummaryBucket();
          groups[rawGroupKey] = groupBucket;
        }
        addSessionToBucket(
          groupBucket,
          session.status,
          session.currentState,
          paymentStatus,
          currency,
          amounts,
        );
      }
    }

    return {
      ...overall,
      ...(options.groupBy !== undefined ? { groupBy: options.groupBy, groups } : {}),
    };
  }

  async listSessions(
    tenantId: string,
    options: ListSessionsOptions = {},
  ): Promise<CheckoutSession[]> {
    if (options.dueTimeoutBefore === undefined) {
      return (await this.listSessionsPage(tenantId, options)).sessions;
    }

    const metadataFilters = compileMetadataFilters(options);
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const dueBeforeMs = Date.parse(options.dueTimeoutBefore);
    const sessions = Array.from(this.sessions.get(tenantId)?.values() ?? []).filter((session) =>
      this.matchesSessionFilters(session, options, metadataFilters, dueBeforeMs),
    );

    sessions.sort((a, b) => {
      const timeCmp = Date.parse(a.stateTimeoutAt ?? '') - Date.parse(b.stateTimeoutAt ?? '');
      if (timeCmp !== 0) {
        return timeCmp;
      }
      return a.id.localeCompare(b.id);
    });

    return sessions.slice(0, limit).map((session) => this.withMergedTelemetry(tenantId, session));
  }

  async getIdempotencyRecord(
    tenantId: string,
    scope: string,
    key: string,
  ): Promise<IdempotencyRecord | null> {
    const found = this.idempotencyRecords.get(tenantId)?.get(`${scope}:${key}`);
    return found ? deepClone(found) : null;
  }

  async claimIdempotencyRecord(tenantId: string, record: IdempotencyRecord): Promise<boolean> {
    const bucket = getOrCreateBucket(this.idempotencyRecords, tenantId);
    const recordKey = `${record.scope}:${record.key}`;
    if (bucket.has(recordKey)) {
      return false;
    }
    bucket.set(recordKey, deepClone(record));
    return true;
  }

  async saveIdempotencyRecord(
    tenantId: string,
    record: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    const bucket = getOrCreateBucket(this.idempotencyRecords, tenantId);
    const cloned = deepClone(record);
    bucket.set(`${cloned.scope}:${cloned.key}`, cloned);
    return deepClone(cloned);
  }

  async getStockLevel(tenantId: string, sku: string, now: string): Promise<StockLevel | null> {
    const onHand = this.stock.get(tenantId)?.get(sku);
    if (onHand === undefined) {
      return null;
    }
    const reserved = this.countReserved(tenantId, sku, now);
    return { sku, onHand, reserved, available: Math.max(0, onHand - reserved) };
  }

  async listStockLevels(tenantId: string, now: string): Promise<StockLevel[]> {
    const skus = Array.from(this.stock.get(tenantId)?.keys() ?? []).sort();
    const levels = await Promise.all(skus.map((sku) => this.getStockLevel(tenantId, sku, now)));
    return levels.filter((level) => level !== null);
  }

  async setStockOnHand(tenantId: string, sku: string, onHand: number): Promise<void> {
    getOrCreateBucket(this.stock, tenantId).set(sku, onHand);
  }

  async ensureStockOnHand(tenantId: string, sku: string, initialOnHand: number): Promise<void> {
    const bucket = getOrCreateBucket(this.stock, tenantId);
    if (!bucket.has(sku)) {
      bucket.set(sku, initialOnHand);
    }
  }

  async mergeStockSpellings(tenantId: string, sku: string): Promise<void> {
    const prefix = datedSlotSkuPrefix(sku);
    const stock = this.stock.get(tenantId);
    if (!prefix || !stock) {
      return;
    }
    const others = Array.from(stock.keys()).filter(
      (key) => key !== sku && key.startsWith(prefix) && canonicalStockSku(key) === sku,
    );
    if (others.length === 0) {
      return;
    }
    const reservations = Array.from(this.reservations.get(tenantId)?.values() ?? []);
    const merged = stock.has(sku) ? [sku, ...others] : others;
    const onHand = planStockMerge(
      merged.map((key) => ({
        onHand: stock.get(key) ?? 0,
        committed: reservations
          .filter((item) => item.sku === key && item.status === 'committed')
          .reduce((sum, item) => sum + item.quantity, 0),
      })),
    );
    for (const item of reservations) {
      if (others.includes(item.sku)) {
        item.sku = sku;
      }
    }
    for (const key of others) {
      stock.delete(key);
    }
    stock.set(sku, onHand);
  }

  async adjustStockOnHand(tenantId: string, sku: string, delta: number): Promise<boolean> {
    const bucket = getOrCreateBucket(this.stock, tenantId);
    const onHand = (bucket.get(sku) ?? 0) + delta;
    if (delta < 0 && onHand < 0) {
      return false;
    }
    bucket.set(sku, onHand);
    return true;
  }

  async getReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<InventoryReservation | null> {
    const found = this.reservations.get(tenantId)?.get(reservationId);
    return found ? { ...found } : null;
  }

  async applyReservation(
    tenantId: string,
    next: InventoryReservation,
    now: string,
  ): Promise<boolean> {
    const stock = getOrCreateBucket(this.stock, tenantId);
    const reservations = getOrCreateBucket(this.reservations, tenantId);
    const plan = planReservation({
      onHand: stock.get(next.sku) ?? 0,
      reservedByOthers: this.countReserved(tenantId, next.sku, now, next.id),
      previous: reservations.get(next.id) ?? null,
      next,
      now,
    });
    if (!plan) {
      return false;
    }
    if (stock.has(next.sku)) {
      stock.set(next.sku, plan.onHand);
    }
    reservations.set(next.id, { ...next });
    return true;
  }

  async listOverdueReservations(
    tenantId: string,
    sku: string,
    now: string,
    limit: number,
  ): Promise<InventoryReservation[]> {
    const expiry = (item: InventoryReservation) => Date.parse(item.expiresAt ?? '');
    return Array.from(this.reservations.get(tenantId)?.values() ?? [])
      .filter(
        (item) => item.sku === sku && item.status === 'locked' && expiry(item) <= Date.parse(now),
      )
      .sort((a, b) => expiry(a) - expiry(b))
      .slice(0, limit)
      .map((item) => ({ ...item }));
  }

  private countReserved(tenantId: string, sku: string, now: string, exceptId?: string): number {
    let total = 0;
    for (const item of this.reservations.get(tenantId)?.values() ?? []) {
      if (item.sku === sku && item.id !== exceptId && isReservationActive(item, now)) {
        total += item.quantity;
      }
    }
    return total;
  }

  private identityKey(provider: string, subject: string): string {
    return `${provider}\0${subject}`;
  }

  async saveCustomer(tenantId: string, customer: Customer): Promise<Customer> {
    const bucket = getOrCreateBucket(this.customers, tenantId);
    const identityIndex = getOrCreateBucket(this.customerIdentities, tenantId);

    for (const identity of customer.identities) {
      const key = this.identityKey(identity.provider, identity.subject);
      const ownerId = identityIndex.get(key);
      if (ownerId && ownerId !== customer.id) {
        throw new KinetikError(
          'IDENTITY_CONFLICT',
          `Identity "${identity.provider}:${identity.subject}" is already linked to another customer`,
        );
      }
    }

    const previous = bucket.get(customer.id);
    if (previous) {
      for (const identity of previous.identities) {
        const key = this.identityKey(identity.provider, identity.subject);
        if (identityIndex.get(key) === customer.id) {
          identityIndex.delete(key);
        }
      }
    }

    const cloned = deepClone(customer);
    bucket.set(cloned.id, cloned);
    for (const identity of cloned.identities) {
      identityIndex.set(this.identityKey(identity.provider, identity.subject), cloned.id);
    }
    return deepClone(cloned);
  }

  async getCustomerById(tenantId: string, customerId: string): Promise<Customer | null> {
    const found = this.customers.get(tenantId)?.get(customerId);
    return found ? deepClone(found) : null;
  }

  async getCustomerByIdentity(
    tenantId: string,
    provider: string,
    subject: string,
  ): Promise<Customer | null> {
    const customerId = this.customerIdentities
      .get(tenantId)
      ?.get(this.identityKey(provider, subject));
    if (!customerId) {
      return null;
    }
    const found = this.customers.get(tenantId)?.get(customerId);
    return found ? deepClone(found) : null;
  }

  private matchesCustomerFilters(customer: Customer, options: ListCustomersOptions): boolean {
    if (options.status !== undefined && customer.status !== options.status) {
      return false;
    }
    if (
      options.email !== undefined &&
      customer.profile.email?.toLowerCase() !== options.email.toLowerCase()
    ) {
      return false;
    }
    if (
      options.provider !== undefined &&
      !customer.identities.some((id) => id.provider === options.provider)
    ) {
      return false;
    }
    const needle = options.query?.trim().toLowerCase();
    if (needle !== undefined && needle.length > 0) {
      const matched =
        customer.id.toLowerCase().includes(needle) ||
        (customer.profile.email?.toLowerCase().includes(needle) ?? false) ||
        (customer.profile.displayName?.toLowerCase().includes(needle) ?? false) ||
        (customer.profile.phone?.toLowerCase().includes(needle) ?? false) ||
        customer.identities.some(
          (identity) => identity.email?.toLowerCase().includes(needle) ?? false,
        );
      if (!matched) {
        return false;
      }
    }
    return true;
  }

  async listCustomersPage(
    tenantId: string,
    options: ListCustomersOptions = {},
  ): Promise<CustomerPage> {
    const cursor = options.cursor !== undefined ? decodeKeysetCursor(options.cursor) : undefined;
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    const cursorMs = cursor !== undefined ? Date.parse(cursor.updatedAt) : undefined;
    const customers = Array.from(this.customers.get(tenantId)?.values() ?? []).filter(
      (customer) => {
        if (!this.matchesCustomerFilters(customer, options)) {
          return false;
        }
        if (cursor !== undefined && cursorMs !== undefined) {
          const customerMs = Date.parse(customer.updatedAt);
          if (customerMs > cursorMs || (customerMs === cursorMs && customer.id >= cursor.id)) {
            return false;
          }
        }
        return true;
      },
    );

    customers.sort((a, b) => {
      const timeCmp = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (timeCmp !== 0) {
        return timeCmp;
      }
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });

    const hasMore = customers.length > limit;
    const pageItems = customers.slice(0, limit).map((customer) => deepClone(customer));
    const lastItem = pageItems[pageItems.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeKeysetCursor(new Date(lastItem.updatedAt).toISOString(), lastItem.id)
        : null;

    return { customers: pageItems, nextCursor };
  }

  async listCustomers(tenantId: string, options: ListCustomersOptions = {}): Promise<Customer[]> {
    return (await this.listCustomersPage(tenantId, options)).customers;
  }

  async linkCustomerIdentity(
    tenantId: string,
    customerId: string,
    identity: CustomerIdentity,
  ): Promise<Customer> {
    const bucket = getOrCreateBucket(this.customers, tenantId);
    const identityIndex = getOrCreateBucket(this.customerIdentities, tenantId);
    const existing = bucket.get(customerId);
    if (!existing) {
      throw new KinetikError('CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }

    const key = this.identityKey(identity.provider, identity.subject);
    const ownerId = identityIndex.get(key);
    if (ownerId && ownerId !== customerId) {
      throw new KinetikError(
        'IDENTITY_CONFLICT',
        `Identity "${identity.provider}:${identity.subject}" is already linked to another customer`,
      );
    }

    const nextIdentities = existing.identities.filter(
      (item) => !(item.provider === identity.provider && item.subject === identity.subject),
    );
    nextIdentities.push(deepClone(identity));

    const updated: Customer = {
      ...existing,
      identities: nextIdentities,
      updatedAt:
        identity.linkedAt > existing.updatedAt ? identity.linkedAt : new Date().toISOString(),
    };
    bucket.set(customerId, updated);
    identityIndex.set(key, customerId);
    return deepClone(updated);
  }

  async unlinkCustomerIdentity(
    tenantId: string,
    customerId: string,
    provider: string,
    subject: string,
  ): Promise<Customer> {
    const bucket = getOrCreateBucket(this.customers, tenantId);
    const identityIndex = getOrCreateBucket(this.customerIdentities, tenantId);
    const existing = bucket.get(customerId);
    if (!existing) {
      throw new KinetikError('CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }

    const key = this.identityKey(provider, subject);
    if (identityIndex.get(key) === customerId) {
      identityIndex.delete(key);
    }

    const updated: Customer = {
      ...existing,
      identities: existing.identities.filter(
        (item) => !(item.provider === provider && item.subject === subject),
      ),
      updatedAt: new Date().toISOString(),
    };
    bucket.set(customerId, updated);
    return deepClone(updated);
  }

  async checkHealth(): Promise<StorageHealthResult> {
    return { ok: true };
  }

  clear(): void {
    this.products.clear();
    this.productSlugs.clear();
    this.ruleSets.clear();
    this.workflows.clear();
    this.quotes.clear();
    this.sessions.clear();
    this.sessionTelemetry.clear();
    this.idempotencyRecords.clear();
    this.stock.clear();
    this.reservations.clear();
    this.customers.clear();
    this.customerIdentities.clear();
  }
}
