import { KinetikError, type StorageAdapter, formatSlotSku } from '@maetek/kinetik-core';
import type { CustomEffectHandler } from '@maetek/kinetik-server';

type HandlerContext = Parameters<CustomEffectHandler>[0];

/** The one spelling of a slot used everywhere: UTC, no milliseconds. */
export function canonicalSlot(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** Start times of every slot a booking covers, the first one included. */
export function coveredSlots(slotStart: string, slotCount: number, slotMinutes: number): string[] {
  const first = Date.parse(slotStart);
  return Array.from({ length: slotCount }, (_, index) =>
    canonicalSlot(first + index * slotMinutes * 60_000),
  );
}

async function loadBooking({ storage, tenantId, session }: HandlerContext) {
  const quote = session.quoteId ? await storage.getQuoteById(tenantId, session.quoteId) : null;
  const product = await storage.getProductById(tenantId, session.productId);
  if (!quote || product?.archetype !== 'time_slot_resource') {
    throw new KinetikError('INVALID_SLOT_BOOKING', 'This order is not a slot booking.');
  }
  const { slotStart, slotCount } = quote.cartContext.inputs;
  const config = product.fulfillmentConfig;
  return {
    quantity: quote.cartContext.quantity,
    capacity: config.capacityPerSlot,
    slots: coveredSlots(String(slotStart), Number(slotCount ?? 1), config.slotDurationMinutes),
  };
}

const reservationId = (sessionId: string, index: number) => `${sessionId}:slot${index}`;

async function releaseSlot(
  storage: StorageAdapter,
  tenantId: string,
  id: string,
  timestamp: string,
): Promise<void> {
  const existing = await storage.getReservation(tenantId, id);
  if (existing && existing.status !== 'released') {
    const released = { ...existing, status: 'released' as const, expiresAt: null };
    await storage.applyReservation(tenantId, released, timestamp);
  }
}

/**
 * RESERVE_INVENTORY takes the first slot. This takes the others from the same per-slot stock, so
 * longer and shorter bookings compete for the same places. All or nothing, and safe to repeat.
 */
export const reserveFollowingSlots: CustomEffectHandler = async (context) => {
  const { storage, tenantId, session, timestamp } = context;
  const { slots, quantity, capacity } = await loadBooking(context);
  for (let index = 1; index < slots.length; index += 1) {
    const sku = formatSlotSku(session.productId, slots[index] ?? '');
    await storage.ensureStockOnHand(tenantId, sku, capacity);
    const reservation = {
      id: reservationId(session.id, index),
      sku,
      quantity,
      status: 'locked' as const,
      expiresAt: null,
    };
    if (!(await storage.applyReservation(tenantId, reservation, timestamp))) {
      for (let taken = 1; taken < index; taken += 1) {
        await releaseSlot(storage, tenantId, reservationId(session.id, taken), timestamp);
      }
      throw new KinetikError('OUT_OF_STOCK', 'Part of this time is already booked.', { sku });
    }
  }
  return { slots };
};

/** Run on every way out: expiry, cancellation before payment, and cancellation after it. */
export const releaseFollowingSlots: CustomEffectHandler = async (context) => {
  const { storage, tenantId, session, timestamp } = context;
  const { slots } = await loadBooking(context);
  for (let index = 1; index < slots.length; index += 1) {
    await releaseSlot(storage, tenantId, reservationId(session.id, index), timestamp);
  }
  return { released: slots.length - 1 };
};
