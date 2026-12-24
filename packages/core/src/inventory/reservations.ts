import { KinetikError } from '../errors';

/**
 * - held: set aside until expiresAt, then available to others again.
 * - locked: a payment is in progress or authorized, so it does not lapse by itself. If expiresAt is
 *   set and has passed, the server may cancel an abandoned payment to get the stock back.
 * - committed: sold. The units have left the on-hand stock.
 * - released: given back.
 */
export type ReservationStatus = 'held' | 'locked' | 'committed' | 'released';

/** The stock set aside for one checkout session. */
export interface InventoryReservation {
  /** The checkout session's ID. */
  id: string;
  sku: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string | null;
}

export interface StockLevel {
  sku: string;
  /** Unsold units, including those reserved. Negative after selling units that were removed. */
  onHand: number;
  reserved: number;
  /** Units that can still be reserved. */
  available: number;
}

/**
 * Builds the canonical inventory SKU used for atomic capacity enforcement of a
 * `time_slot_resource` booking slot.
 */
export function formatSlotSku(productId: string, slotStart: string): string {
  const trimmedProductId = productId.trim();
  const trimmedSlotStart = slotStart.trim();
  if (!trimmedProductId || !trimmedSlotStart) {
    throw new KinetikError(
      'INVALID_SLOT_BOOKING',
      'Both productId and slotStart are required to build a slot SKU',
    );
  }
  return `slot:${trimmedProductId}:${trimmedSlotStart}`;
}

/** True while the reservation keeps its units from being reserved by others. */
export function isReservationActive(
  reservation: Pick<InventoryReservation, 'status' | 'expiresAt'>,
  now: string,
): boolean {
  if (reservation.status === 'held') {
    return reservation.expiresAt !== null && Date.parse(reservation.expiresAt) > Date.parse(now);
  }
  return reservation.status === 'locked';
}

/**
 * Decides whether a reservation can change to `next`, for StorageAdapter implementations. Returns
 * the new on-hand stock, or null if there is not enough. Read the inputs and write the result
 * atomically.
 */
export function planReservation(input: {
  onHand: number;
  /** Units in other active reservations of the same SKU. */
  reservedByOthers: number;
  previous: InventoryReservation | null;
  next: InventoryReservation;
  now: string;
}): { onHand: number } | null {
  const { previous, next } = input;
  const wasCommitted = previous?.status === 'committed';
  const ownsUnits = previous !== null && (wasCommitted || isReservationActive(previous, input.now));

  if (ownsUnits && previous.sku !== next.sku) {
    throw new KinetikError(
      'CONFLICT',
      `Reservation "${next.id}" already holds SKU "${previous.sku}"`,
    );
  }

  const onHand = input.onHand + (wasCommitted ? previous.quantity : 0);
  // Units that are already set aside stay valid even if stock was reduced in the meantime.
  const isCovered = ownsUnits && previous.quantity >= next.quantity;
  if (next.status !== 'released' && !isCovered && onHand - input.reservedByOthers < next.quantity) {
    return null;
  }
  return { onHand: onHand - (next.status === 'committed' ? next.quantity : 0) };
}
