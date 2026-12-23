import {
  type CheckoutSession,
  type CheckoutWorkflow,
  type IdempotencyRecord,
  type InventoryReservation,
  KinetikError,
  type ListProductsOptions,
  type ListSessionsOptions,
  type Product,
  type RuleSet,
  type StockLevel,
  type StorageAdapter,
  type StoredQuote,
  isReservationActive,
  planReservation,
  planRuleSetVersion,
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

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly products = new Map<string, Map<string, Product>>();
  private readonly productSlugs = new Map<string, Map<string, string>>();
  /** All versions of each ruleset, oldest first. */
  private readonly ruleSets = new Map<string, Map<string, RuleSet[]>>();
  /** All versions of each workflow, oldest first. */
  private readonly workflows = new Map<string, Map<string, CheckoutWorkflow[]>>();
  private readonly quotes = new Map<string, Map<string, StoredQuote>>();
  private readonly sessions = new Map<string, Map<string, CheckoutSession>>();
  private readonly idempotencyRecords = new Map<string, Map<string, IdempotencyRecord>>();
  private readonly stock = new Map<string, Map<string, number>>();
  private readonly reservations = new Map<string, Map<string, InventoryReservation>>();

  async saveProduct(tenantId: string, product: Product): Promise<Product> {
    const bucket = getOrCreateBucket(this.products, tenantId);
    const slugIndex = getOrCreateBucket(this.productSlugs, tenantId);

    const existingOwner = slugIndex.get(product.slug);
    if (existingOwner !== undefined && existingOwner !== product.id) {
      throw new KinetikError(
        'DUPLICATE_SLUG',
        `Product slug "${product.slug}" is already used by product "${existingOwner}" in tenant "${tenantId}"`,
        { tenantId, slug: product.slug, existingProductId: existingOwner },
      );
    }

    const previous = bucket.get(product.id);
    if (previous && previous.slug !== product.slug) {
      slugIndex.delete(previous.slug);
    }

    const cloned = deepClone(product);
    bucket.set(cloned.id, cloned);
    slugIndex.set(cloned.slug, cloned.id);
    return deepClone(cloned);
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

  async saveRuleSet(tenantId: string, ruleSet: RuleSet): Promise<RuleSet> {
    const versions = getOrCreateBucket(this.ruleSets, tenantId);
    const existing = versions.get(ruleSet.id) ?? [];
    const latest = existing.at(-1) ?? null;
    const saved = planRuleSetVersion(latest, ruleSet);
    if (saved !== latest) {
      versions.set(ruleSet.id, [...existing, deepClone(saved)]);
    }
    return deepClone(saved);
  }

  async getRuleSetById(tenantId: string, ruleSetId: string): Promise<RuleSet | null> {
    const latest = this.ruleSets.get(tenantId)?.get(ruleSetId)?.at(-1);
    return latest ? deepClone(latest) : null;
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

  async listRuleSets(tenantId: string): Promise<RuleSet[]> {
    return Array.from(this.ruleSets.get(tenantId)?.values() ?? []).flatMap((versions) =>
      versions.slice(-1).map((item) => deepClone(item)),
    );
  }

  async saveWorkflow(tenantId: string, workflow: CheckoutWorkflow): Promise<CheckoutWorkflow> {
    const versions = getOrCreateBucket(this.workflows, tenantId);
    const existing = versions.get(workflow.id) ?? [];
    const latest = existing.at(-1) ?? null;
    const saved = planWorkflowVersion(latest, workflow);
    if (saved !== latest) {
      versions.set(workflow.id, [...existing, deepClone(saved)]);
    }
    return deepClone(saved);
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
  ): Promise<boolean> {
    const bucket = getOrCreateBucket(this.sessions, tenantId);
    const existing = bucket.get(session.id);
    const currentRevision = existing ? (existing.revision ?? 0) : null;
    if (currentRevision !== expectedRevision) {
      return false;
    }
    bucket.set(session.id, deepClone(session));
    return true;
  }

  async getSessionById(tenantId: string, sessionId: string): Promise<CheckoutSession | null> {
    const found = this.sessions.get(tenantId)?.get(sessionId);
    return found ? deepClone(found) : null;
  }

  async listSessions(
    tenantId: string,
    options: ListSessionsOptions = {},
  ): Promise<CheckoutSession[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    const sessions = Array.from(this.sessions.get(tenantId)?.values() ?? []).filter((session) => {
      if (options.state !== undefined && session.currentState !== options.state) {
        return false;
      }
      if (options.status !== undefined && session.status !== options.status) {
        return false;
      }
      if (options.customerId !== undefined && session.customerId !== options.customerId) {
        return false;
      }
      if (options.operatorId !== undefined && session.context.operatorId !== options.operatorId) {
        return false;
      }
      return true;
    });

    sessions.sort((a, b) => {
      const timeCmp = b.updatedAt.localeCompare(a.updatedAt);
      if (timeCmp !== 0) {
        return timeCmp;
      }
      return b.id.localeCompare(a.id);
    });

    return sessions.slice(0, limit).map((session) => deepClone(session));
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

  clear(): void {
    this.products.clear();
    this.productSlugs.clear();
    this.ruleSets.clear();
    this.workflows.clear();
    this.quotes.clear();
    this.sessions.clear();
    this.idempotencyRecords.clear();
    this.stock.clear();
    this.reservations.clear();
  }
}
