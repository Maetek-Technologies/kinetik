import {
  type InventoryReservation,
  KinetixError,
  type Product,
  type StorageAdapter,
  isReservationActive,
} from '@maetek/kinetik-core';

export class OutOfStockError extends KinetixError {
  constructor(
    public readonly sku: string,
    quantity: number,
  ) {
    super('OUT_OF_STOCK', 'Not enough stock is available for this order', { sku, quantity });
  }
}

/** The SKU whose stock is tracked for this product, or null if its stock is not tracked. */
export function trackedSku(product: Product | null): string | null {
  if (product?.archetype !== 'physical' || !product.fulfillmentConfig.inventoryTracking) {
    return null;
  }
  return product.fulfillmentConfig.sku ?? product.id;
}

/** Moves the stock of one checkout session through its reservation statuses. */
export class SessionInventory {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly tenantId: string,
    private readonly sessionId: string,
    private readonly now: () => string,
    private readonly ttlSeconds: number,
  ) {}

  /** Holds stock for a limited time. Keeps an existing reservation, renewing it if it lapses. */
  async reserve(sku: string, quantity: number, ttlSeconds = this.ttlSeconds) {
    const existing = await this.get();
    if (existing?.status === 'committed' || existing?.status === 'locked') {
      return existing;
    }
    const base =
      existing && isReservationActive(existing, this.now())
        ? existing
        : { id: this.sessionId, sku, quantity };
    return this.require({ ...base, status: 'held', expiresAt: this.expiry(ttlSeconds) });
  }

  /**
   * Keeps the stock from lapsing while a payment is made. A lapsed hold is taken again if the stock
   * is still there; otherwise this fails before the customer is charged.
   */
  async lockForPayment(isAuthorized: boolean): Promise<void> {
    const existing = await this.get();
    if (existing && existing.status !== 'committed') {
      const expiresAt = isAuthorized ? null : this.expiry(this.ttlSeconds);
      await this.require({ ...existing, status: 'locked', expiresAt });
    }
  }

  /** After a failed or canceled payment: the stock lapses at its expiry unless paid for again. */
  async unlock(): Promise<void> {
    const existing = await this.get();
    if (existing?.status === 'locked') {
      const expiresAt = existing.expiresAt ?? this.expiry(this.ttlSeconds);
      await this.require({ ...existing, status: 'held', expiresAt });
    }
  }

  /** After a payment attempt failed. An earlier authorization still secures its stock. */
  async unlockAfterFailure(): Promise<void> {
    if ((await this.get())?.expiresAt) {
      await this.unlock();
    }
  }

  async commit(): Promise<InventoryReservation | null> {
    const existing = await this.get();
    if (!existing || existing.status === 'committed') {
      return existing;
    }
    return this.require({ ...existing, status: 'committed', expiresAt: null });
  }

  async release(): Promise<InventoryReservation | null> {
    const existing = await this.get();
    if (!existing || existing.status === 'released') {
      return existing;
    }
    return this.require({ ...existing, status: 'released', expiresAt: null });
  }

  private get(): Promise<InventoryReservation | null> {
    return this.storage.getReservation(this.tenantId, this.sessionId);
  }

  private async require(next: InventoryReservation): Promise<InventoryReservation> {
    if (!(await this.storage.applyReservation(this.tenantId, next, this.now()))) {
      throw new OutOfStockError(next.sku, next.quantity);
    }
    return next;
  }

  private expiry(ttlSeconds: number): string {
    return new Date(Date.parse(this.now()) + ttlSeconds * 1000).toISOString();
  }
}
