import { KinetikError } from '../errors';

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const CLOCK =
  '(?<hour>\\d{1,2}):(?<minute>\\d{2})(?::(?<second>\\d{2})(?:[.,](?<fraction>\\d+))?)?';
// The bracketed parts are the zone names added by Date#toString and Temporal.ZonedDateTime.
const ZONE =
  '(?:\\s*(?<zone>Z|GMT|UTC|(?:GMT|UTC)?[+\\-\\u2212]\\d{2}(?::?\\d{2})?)(?:\\s*\\(.*\\)|(?:\\[[^\\]]*\\])+)?)?';

/** The notations of a date with a time that are recognized. Anything else is an opaque slot ID. */
const NOTATIONS = [
  // 2026-03-07T18:00:00.000Z, 2026-03-07 10:00-08:00
  `(?:\\+00)?(?<year>\\d{4})(?<separator>[-/])(?<month>\\d{1,2})\\k<separator>(?<day>\\d{1,2})(?:T|\\s+)${CLOCK}${ZONE}`,
  // 20260307T180000Z
  `(?<year>\\d{4})(?<month>\\d{2})(?<day>\\d{2})T(?<hour>\\d{2})(?<minute>\\d{2})(?:(?<second>\\d{2})(?:[.,](?<fraction>\\d+))?)?${ZONE}`,
  // Sat, 07 Mar 2026 18:00:00 GMT
  `(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\\s+)?(?<day>\\d{1,2})\\s+(?<monthName>[a-z]{3,9})\\s+(?<year>\\d{4}),?\\s+${CLOCK}${ZONE}`,
  // Sat Mar 07 2026 10:00:00 GMT-0800 (Pacific Standard Time)
  `(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\\s+)?(?<monthName>[a-z]{3,9})\\s+(?<day>\\d{1,2}),?\\s+(?<year>\\d{4}),?\\s+${CLOCK}${ZONE}`,
].map((source) => new RegExp(`^${source}$`, 'i'));

/** Matches every SKU that formatSlotSku() builds for a time. Also valid in PostgreSQL. */
export const DATED_SLOT_SKU_PATTERN =
  '^slot:.+:[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-9]{2}:[0-9]{2}[.][0-9]{3}Z?$';

const DATED_SLOT_SKU = new RegExp(DATED_SLOT_SKU_PATTERN, 's');

function offsetMinutes(zone: string): number | null {
  const digits = zone.replace(/\D/g, '');
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2));
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return (/[-\u2212]/.test(zone) ? -1 : 1) * (hours * 60 + minutes);
}

/**
 * One spelling per point in time: UTC with milliseconds. Times without a zone keep their clock
 * time and get no `Z`, because their instant is not known. Null for text that is not a time.
 */
function canonicalTime(text: string): string | null {
  let parts: Record<string, string | undefined> | undefined;
  for (const notation of NOTATIONS) {
    parts = notation.exec(text)?.groups;
    if (parts) {
      break;
    }
  }
  if (!parts) {
    return null;
  }

  const monthName = parts.monthName?.toLowerCase();
  const month = monthName
    ? MONTHS.findIndex((name) => name === monthName || name.slice(0, 3) === monthName)
    : Number(parts.month) - 1;
  const year = Number(parts.year);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second ?? 0);
  const millisecond = Number((parts.fraction ?? '').slice(0, 3).padEnd(3, '0'));

  const isEndOfDay = hour === 24 && minute + second + millisecond === 0;
  const date = new Date(Date.UTC(year, month, day));
  if (
    year < 100 || // Date.UTC reads these as 19xx.
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    (hour > 23 && !isEndOfDay) ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const offset = parts.zone ? offsetMinutes(parts.zone) : 0;
  if (offset === null) {
    return null;
  }
  date.setUTCHours(hour, minute - offset, second, millisecond);
  const iso = date.toISOString();
  if (iso.length !== 24) {
    return null; // Shifted beyond the year 9999.
  }
  return parts.zone ? iso : iso.slice(0, -1);
}

/**
 * Builds the canonical inventory SKU used for atomic capacity enforcement of a
 * `time_slot_resource` booking slot. Every spelling of one instant gives the same SKU, for example
 * `slot:room:2026-03-07T18:00:00.000Z`. Text that is not a date with a time, such as a slot ID, is
 * only trimmed.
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
  return `slot:${trimmedProductId}:${canonicalTime(trimmedSlotStart) ?? trimmedSlotStart}`;
}

/**
 * The SKU that a stored or entered SKU stands for. Changes only slot SKUs whose time is spelled
 * differently from what formatSlotSku() builds.
 */
export function canonicalStockSku(sku: string): string {
  if (!sku.startsWith('slot:') || DATED_SLOT_SKU.test(sku)) {
    return sku;
  }
  // Both product IDs and times can contain colons.
  for (let colon = sku.indexOf(':', 5); colon !== -1; colon = sku.indexOf(':', colon + 1)) {
    const time = canonicalTime(sku.slice(colon + 1).trim());
    if (time) {
      return `${sku.slice(0, colon)}:${time}`;
    }
  }
  return sku;
}

/**
 * The start shared by all SKUs of the same product as this slot SKU, or null if the SKU is not one
 * that formatSlotSku() builds for a time and so has no other spellings.
 */
export function datedSlotSkuPrefix(sku: string): string | null {
  return DATED_SLOT_SKU.test(sku) ? sku.slice(0, sku.endsWith('Z') ? -24 : -23) : null;
}

/**
 * On-hand stock after merging the stock of several spellings of one slot, for StorageAdapter
 * implementations. Each spelling was given the full capacity, so the capacity counts once and the
 * sold units of all of them come off it. The lowest capacity wins, which keeps a closed slot
 * closed. Negative if the spellings were oversold together.
 */
export function planStockMerge(levels: Array<{ onHand: number; committed: number }>): number {
  const capacity = Math.min(...levels.map((level) => level.onHand + level.committed));
  return capacity - levels.reduce((sum, level) => sum + level.committed, 0);
}
