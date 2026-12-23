import { z } from 'zod';

export const CurrencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency code must be an uppercase 3-letter ISO 4217 code');

export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const MinorUnitsSchema = z
  .number()
  .finite('Amount must be a finite number')
  .int('Monetary amounts must be expressed in integer minor units');

export type MinorUnits = z.infer<typeof MinorUnitsSchema>;

export const RoundingModeSchema = z.enum(['half_even', 'half_up', 'floor', 'ceil']);

export type RoundingMode = z.infer<typeof RoundingModeSchema>;

export const MoneySchema = z.object({
  amountMinor: MinorUnitsSchema,
  currency: CurrencyCodeSchema,
});

export type Money = z.infer<typeof MoneySchema>;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Deterministically rounds a floating-point minor-unit value to an integer.
 * Normalizes IEEE 754 representation dust (e.g., 100.49999999999999 -> 100.5)
 * before applying the selected rounding policy.
 */
export function roundMinorUnits(value: number, mode: RoundingMode = 'half_even'): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Cannot round non-finite monetary value: ${value}`);
  }

  const cleaned = value === 0 ? 0 : Number(value.toPrecision(12));

  switch (mode) {
    case 'floor':
      return normalizeZero(Math.floor(cleaned));
    case 'ceil':
      return normalizeZero(Math.ceil(cleaned));
    case 'half_up': {
      // Round half away from zero for symmetry across charges and discounts.
      const sign = cleaned < 0 ? -1 : 1;
      const abs = Math.abs(cleaned);
      const floored = Math.floor(abs);
      const fraction = abs - floored;
      const rounded = fraction >= 0.5 ? floored + 1 : floored;
      return normalizeZero(sign * rounded);
    }
    case 'half_even': {
      const sign = cleaned < 0 ? -1 : 1;
      const abs = Math.abs(cleaned);
      const floored = Math.floor(abs);
      const fraction = abs - floored;
      let rounded: number;
      if (fraction < 0.5) {
        rounded = floored;
      } else if (fraction > 0.5) {
        rounded = floored + 1;
      } else {
        rounded = floored % 2 === 0 ? floored : floored + 1;
      }
      return normalizeZero(sign * rounded);
    }
  }
}

export function multiplyMinorUnits(
  amountMinor: number,
  factor: number,
  mode: RoundingMode = 'half_even',
): number {
  if (!Number.isFinite(amountMinor) || !Number.isFinite(factor)) {
    throw new RangeError(`Cannot multiply non-finite values: ${amountMinor} * ${factor}`);
  }
  return roundMinorUnits(amountMinor * factor, mode);
}
