import { describe, expect, it } from 'vitest';
import { canonicalStockSku, datedSlotSkuPrefix, formatSlotSku, planStockMerge } from '../src';

const CANONICAL = 'slot:room:2026-03-07T18:00:00.000Z';

describe('slot SKUs', () => {
  it.each([
    '2026-03-07T18:00:00.000Z',
    ' 2026-03-07T18:00:00Z ',
    '2026-03-07T18:00Z',
    '2026-03-07t18:00:00z',
    '2026-03-07 18:00:00Z',
    '2026-03-07T18:00:00.0000001Z',
    '2026-03-07T18:00:00,000Z',
    '2026-03-07T18:00:00+00:00',
    '2026-03-07T18:00:00-00:00',
    '2026-03-07T10:00:00-08:00',
    '2026-03-07T10:00:00-0800',
    '2026-03-07T10:00:00-08',
    '2026-03-07T10:00:00\u221208:00',
    '2026-03-07T10:00:00-08:00[America/Los_Angeles]',
    '2026-03-07T23:30:00+05:30',
    '2026-03-08T03:00:00+09:00',
    '+002026-03-07T18:00:00Z',
    '2026/3/7 18:00 UTC',
    '20260307T180000Z',
    '20260307T1000-0800',
    'Sat, 07 Mar 2026 18:00:00 GMT',
    '7 March 2026 18:00 GMT',
    'Sat Mar 07 2026 10:00:00 GMT-0800 (Pacific Standard Time)',
    'March 7, 2026, 18:00 UTC',
  ])('maps %s to the same SKU', (slotStart) => {
    expect(formatSlotSku('room', slotStart)).toBe(CANONICAL);
    expect(canonicalStockSku(`slot:room:${slotStart}`)).toBe(CANONICAL);
  });

  it('agrees with Date for its own output formats', () => {
    const date = new Date('2026-07-01T09:15:00Z');
    for (const text of [date.toISOString(), date.toUTCString(), date.toString()]) {
      expect(formatSlotSku('room', text)).toBe('slot:room:2026-07-01T09:15:00.000Z');
    }
  });

  it('handles midnight as 24:00 and offsets that cross a year', () => {
    const newYear = 'slot:room:2027-01-01T00:00:00.000Z';
    expect(formatSlotSku('room', '2026-12-31T24:00:00Z')).toBe(newYear);
    expect(canonicalStockSku('slot:room:2026-12-31T24:00:00.000Z')).toBe(newYear);
    expect(formatSlotSku('room', '2026-12-31T16:00:00-08:00')).toBe(newYear);
  });

  it('gives times without a zone one spelling, apart from UTC', () => {
    const local = 'slot:room:2026-03-07T18:00:00.000';
    for (const text of ['2026-03-07T18:00', '2026-03-07 18:00:00', '2026-03-07T18:00:00.000']) {
      expect(formatSlotSku('room', text)).toBe(local);
    }
    expect(canonicalStockSku(local)).toBe(local);
  });

  it.each([
    'morning',
    'court 5',
    '2026-03-07',
    '2026-03-07 12',
    '1772906400000',
    'room Mar 7 2026 18:00Z',
    'A 2026-03-07T18:00:00Z',
    '2026-02-30T18:00:00Z',
    '2026-03-07T25:00:00Z',
    '2026-03-07T18:00:00+99:00',
    '9999-12-31T23:00:00-08:00',
  ])('keeps the slot ID %s as it is', (slotId) => {
    expect(formatSlotSku('room', slotId)).toBe(`slot:room:${slotId}`);
    expect(canonicalStockSku(`slot:room:${slotId}`)).toBe(`slot:room:${slotId}`);
  });

  it('copes with colons in product IDs and leaves other SKUs alone', () => {
    expect(canonicalStockSku('slot:a:b:2026-03-07T18:00:00Z')).toBe(
      'slot:a:b:2026-03-07T18:00:00.000Z',
    );
    expect(canonicalStockSku('SHOE:2026-03-07T18:00:00Z')).toBe('SHOE:2026-03-07T18:00:00Z');
    expect(datedSlotSkuPrefix('slot:a:b:2026-03-07T18:00:00.000Z')).toBe('slot:a:b:');
    expect(datedSlotSkuPrefix('slot:a:2026-03-07T18:00:00.000')).toBe('slot:a:');
    expect(datedSlotSkuPrefix('slot:a:morning')).toBeNull();
    expect(datedSlotSkuPrefix('SHOE')).toBeNull();
  });

  it('counts the capacity once when it merges stock', () => {
    expect(planStockMerge([{ onHand: 2, committed: 6 }])).toBe(2);
    expect(
      planStockMerge([
        { onHand: 5, committed: 3 },
        { onHand: 6, committed: 2 },
      ]),
    ).toBe(3);
    // Oversold before the merge, and a slot that was closed under one spelling.
    expect(
      planStockMerge([
        { onHand: 2, committed: 6 },
        { onHand: 2, committed: 6 },
      ]),
    ).toBe(-4);
    expect(
      planStockMerge([
        { onHand: 0, committed: 0 },
        { onHand: 8, committed: 0 },
      ]),
    ).toBe(0);
  });
});
