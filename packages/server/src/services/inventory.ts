import {
  type InventoryReservation,
  KinetikError,
  type Product,
  type StorageAdapter,
  type StoredQuote,
  canonicalStockSku,
  formatSlotSku,
  isReservationActive,
} from '@maetek/kinetik-core';

export class OutOfStockError extends KinetikError {
  constructor(
    public readonly sku: string,
    quantity: number,
  ) {
    super('OUT_OF_STOCK', 'Not enough stock is available for this order', { sku, quantity });
  }
}

export type ResolvedInventoryTarget =
  | {
      kind: 'physical';
      sku: string;
      quantity: number;
    }
  | {
      kind: 'time_slot';
      sku: string;
      quantity: number;
      initialCapacity: number;
      slotStart: string;
    };

function firstNonEmptyString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

/** The SKU whose stock is tracked for this product, or null if its stock is not tracked. */
export function trackedSku(product: Product | null): string | null {
  if (product?.archetype !== 'physical' || !product.fulfillmentConfig.inventoryTracking) {
    return null;
  }
  return product.fulfillmentConfig.sku ?? product.id;
}

/**
 * Resolves the atomic inventory SKU, quantity, and (for time-slot resources) initial capacity
 * to reserve for a checkout session.
 */
export function resolveInventoryTarget(
  product: Product | null,
  quote: StoredQuote | null,
  effectParams?: Record<string, unknown>,
): ResolvedInventoryTarget | null {
  if (!product) {
    return null;
  }
  if (product.archetype === 'physical' && product.fulfillmentConfig.inventoryTracking) {
    return {
      kind: 'physical',
      sku: product.fulfillmentConfig.sku ?? product.id,
      quantity: quote?.cartContext.quantity ?? 1,
    };
  }
  if (product.archetype === 'time_slot_resource') {
    const inputs = quote?.cartContext.inputs;
    const slotStart = firstNonEmptyString(
      effectParams?.slotStart,
      inputs?.slotStart,
      inputs?.slotId,
      inputs?.startTime,
    );
    if (!slotStart) {
      throw new KinetikError(
        'INVALID_SLOT_BOOKING',
        'time_slot_resource reservation requires inputs.slotStart (or inputs.slotId)',
        { productId: product.id },
      );
    }
    const quantity = quote?.cartContext.quantity ?? 1;
    const { minBookingSlots, maxBookingSlots, capacityPerSlot } = product.fulfillmentConfig;
    if (
      quantity < minBookingSlots ||
      (maxBookingSlots !== undefined && quantity > maxBookingSlots)
    ) {
      throw new KinetikError(
        'INVALID_SLOT_BOOKING',
        `Slot booking quantity (${quantity}) is outside allowed range [${minBookingSlots}, ${maxBookingSlots ?? 'unlimited'}]`,
        { minBookingSlots, maxBookingSlots, quantity, slotStart },
      );
    }
    return {
      kind: 'time_slot',
      sku: formatSlotSku(product.id, slotStart),
      quantity,
      initialCapacity: capacityPerSlot,
      slotStart,
    };
  }
  return null;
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

  /** Moves a reservation made under another spelling of its slot onto the canonical SKU first. */
  private async get(): Promise<InventoryReservation | null> {
    const found = await this.storage.getReservation(this.tenantId, this.sessionId);
    const sku = found && canonicalStockSku(found.sku);
    if (!sku || sku === found.sku || !this.storage.mergeStockSpellings) {
      return found;
    }
    await this.storage.mergeStockSpellings(this.tenantId, sku);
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
