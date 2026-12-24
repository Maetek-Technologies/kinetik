import { describe, expect, it } from 'vitest';
import {
  KinetikRuleError,
  KinetikValidationError,
  RuleConditionSchema,
  evaluateConditionGroup,
  evaluatePricing,
  resolveFact,
  safeValidateRuleSet,
} from '../src/index';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
  OUTSIDE_GEOFENCE_POINT,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideXlProduct,
} from './fixtures/metroride';

function assertQuoteInvariants(quote: ReturnType<typeof evaluatePricing>): void {
  const sumLines = quote.lineItems.reduce((acc, item) => acc + item.amountMinor, 0);
  expect(sumLines).toBe(quote.totalMinor);
  expect(quote.phaseTotals.base_rate + quote.phaseTotals.modifiers).toBe(quote.subtotalMinor);
  expect(quote.subtotalMinor + quote.phaseTotals.fees_and_taxes).toBe(quote.totalMinor);
}

describe('pricing & rules engine (MetroRide)', () => {
  it('calculates exact off-peak Standard ride quote with itemized trace', () => {
    // Base: 350 + (4 * 175 = 700) + (12 * 35 = 420) = 1470
    // Peak surge: does not match hour 14
    // Min fare (800): not triggered (1470 >= 800)
    // Fees & taxes: booking fee 225 + 8% of 1470 (117.6 -> half_even 118) = 343
    // Total: 1470 + 343 = 1813
    const quote = evaluatePricing(
      metrorideStandardProduct,
      {
        quantity: 1,
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
      },
      {
        timestamp: '2026-12-22T14:00:00Z',
        hourOfDay: 14,
        geofences: { downtown: METRORIDE_GEOFENCE },
      },
      metrorideRuleSet,
    );

    expect(quote.eligible).toBe(true);
    expect(quote.currency).toBe('USD');
    expect(quote.phaseTotals).toEqual({
      base_rate: 1470,
      modifiers: 0,
      fees_and_taxes: 343,
    });
    expect(quote.subtotalMinor).toBe(1470);
    expect(quote.totalMinor).toBe(1813);
    expect(quote.lineItems.map((i) => i.code)).toEqual([
      'BASE_FARE',
      'DISTANCE_FARE',
      'TIME_FARE',
      'BOOKING_FEE',
      'TRANSIT_TAX',
    ]);
    assertQuoteInvariants(quote);

    const surgeTrace = quote.trace.find((t) => t.ruleId === 'mod_peak_surge');
    expect(surgeTrace?.matched).toBe(false);
  });

  it('applies 1.35x peak-hour surge for Standard and XL rides', () => {
    // Standard: base 1470 * 1.35 = 1984.5 -> half_even 1984 (delta +514)
    // Fees & taxes: 225 + (1984 * 0.08 = 158.72 -> 159) = 384
    // Total: 1984 + 384 = 2368
    const stdQuote = evaluatePricing(
      metrorideStandardProduct,
      {
        quantity: 1,
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
      },
      {
        timestamp: '2026-12-22T08:15:00Z',
        hourOfDay: 8,
        geofences: { downtown: METRORIDE_GEOFENCE },
      },
      metrorideRuleSet,
    );

    expect(stdQuote.eligible).toBe(true);
    expect(stdQuote.phaseTotals).toEqual({
      base_rate: 1470,
      modifiers: 514,
      fees_and_taxes: 384,
    });
    expect(stdQuote.subtotalMinor).toBe(1984);
    expect(stdQuote.totalMinor).toBe(2368);
    expect(stdQuote.lineItems.find((i) => i.code === 'PEAK_SURGE')?.amountMinor).toBe(514);
    assertQuoteInvariants(stdQuote);

    // XL: base 550 + (4 * 260 = 1040) + (12 * 50 = 600) = 2190
    // Peak surge (1.35x): 2190 * 1.35 = 2956.5 -> half_even 2956 (delta +766)
    // Fees & taxes: 225 + (2956 * 0.08 = 236.48 -> 236) = 461
    // Total: 2956 + 461 = 3417
    const xlQuote = evaluatePricing(
      metrorideXlProduct,
      {
        quantity: 1,
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'xl',
          passengerCount: 5,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
      },
      {
        timestamp: '2026-12-22T18:00:00Z',
        hourOfDay: 18,
        geofences: { downtown: METRORIDE_GEOFENCE },
      },
      metrorideRuleSet,
    );

    expect(xlQuote.eligible).toBe(true);
    expect(xlQuote.phaseTotals).toEqual({
      base_rate: 2190,
      modifiers: 766,
      fees_and_taxes: 461,
    });
    expect(xlQuote.subtotalMinor).toBe(2956);
    expect(xlQuote.totalMinor).toBe(3417);
    assertQuoteInvariants(xlQuote);
  });

  it('enforces minimum fare floor for very short trips', () => {
    // Base: 350 + (0.5 * 175 = 87.5 -> 88) + (2 * 35 = 70) = 508
    // Min fare adjustment to 800: +292
    // Fees & taxes: 225 + (800 * 0.08 = 64) = 289
    // Total: 800 + 289 = 1089
    const quote = evaluatePricing(
      metrorideStandardProduct,
      {
        quantity: 1,
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 1,
        },
        metrics: { distanceMiles: 0.5, durationMinutes: 2 },
      },
      {
        timestamp: '2026-12-22T12:00:00Z',
        hourOfDay: 12,
        geofences: { downtown: METRORIDE_GEOFENCE },
      },
      metrorideRuleSet,
    );

    expect(quote.eligible).toBe(true);
    expect(quote.phaseTotals.base_rate).toBe(508);
    expect(quote.phaseTotals.modifiers).toBe(292);
    expect(quote.subtotalMinor).toBe(800);
    expect(quote.totalMinor).toBe(1089);
    expect(quote.lineItems.find((i) => i.code === 'MIN_FARE_ADJUSTMENT')?.amountMinor).toBe(292);
    assertQuoteInvariants(quote);
  });

  it('rejects ineligible requests and captures all rejection reasons', () => {
    const quote = evaluatePricing(
      metrorideStandardProduct,
      {
        quantity: 1,
        inputs: {
          origin: OUTSIDE_GEOFENCE_POINT,
          destination: OUTSIDE_GEOFENCE_POINT,
          vehicleTier: 'standard',
          passengerCount: 5,
        },
        metrics: { distanceMiles: 120, durationMinutes: 150 },
      },
      {
        timestamp: '2026-12-22T08:00:00Z',
        hourOfDay: 8,
        geofences: { downtown: METRORIDE_GEOFENCE },
      },
      metrorideRuleSet,
    );

    expect(quote.eligible).toBe(false);
    expect(quote.lineItems).toHaveLength(0);
    expect(quote.totalMinor).toBe(0);
    expect(quote.rejections.map((r) => r.code)).toEqual([
      'PICKUP_OUT_OF_GEOFENCE',
      'DROPOFF_OUT_OF_GEOFENCE',
      'MAX_DISTANCE_EXCEEDED',
      'CAPACITY_EXCEEDED',
    ]);
    // Pricing phases must not run when eligibility fails.
    expect(quote.trace.every((t) => t.phase === 'eligibility')).toBe(true);
  });

  it('is strictly deterministic and does not mutate inputs', () => {
    const cart = {
      quantity: 1,
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 2,
      },
      metrics: { distanceMiles: 4, durationMinutes: 12 },
    };
    const env = {
      timestamp: '2026-12-22T08:00:00Z',
      hourOfDay: 8,
      geofences: { downtown: METRORIDE_GEOFENCE },
    };

    const snapshot = JSON.stringify({ cart, env, ruleSet: metrorideRuleSet });
    const q1 = evaluatePricing(metrorideStandardProduct, cart, env, metrorideRuleSet);
    const q2 = evaluatePricing(metrorideStandardProduct, cart, env, metrorideRuleSet);

    expect(q1).toEqual(q2);
    expect(JSON.stringify({ cart, env, ruleSet: metrorideRuleSet })).toBe(snapshot);
  });

  it('rejects malformed rulesets and currency mismatches', () => {
    const dupIds = safeValidateRuleSet({
      ...metrorideRuleSet,
      rules: [
        {
          id: 'dup',
          name: 'A',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'A', label: 'A', amountMinor: 100 }],
        },
        {
          id: 'dup',
          name: 'B',
          phase: 'base_rate',
          priority: 2,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'B', label: 'B', amountMinor: 200 }],
        },
      ],
    });
    expect(dupIds.success).toBe(false);

    const wrongPhaseAction = safeValidateRuleSet({
      ...metrorideRuleSet,
      rules: [
        {
          id: 'bad_action',
          name: 'Reject in modifiers',
          phase: 'modifiers',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'reject', code: 'NO', message: 'Not allowed here' }],
        },
      ],
    });
    expect(wrongPhaseAction.success).toBe(false);

    expect(() =>
      evaluatePricing(
        { ...metrorideStandardProduct, baseCurrency: 'EUR' },
        { quantity: 1, inputs: {}, metrics: { distanceMiles: 1, durationMinutes: 5 } },
        { timestamp: '2026-12-22T12:00:00Z' },
        metrorideRuleSet,
      ),
    ).toThrow(KinetikRuleError);

    expect(() =>
      evaluatePricing(
        metrorideStandardProduct,
        { quantity: 1, inputs: {} },
        { timestamp: '2026-12-22T12:00:00Z' },
        { ...metrorideRuleSet, currency: 'invalid' },
      ),
    ).toThrow(KinetikValidationError);
  });

  it('blocks prototype-pollution segments in resolveFact', () => {
    const obj = { nested: { value: 42 } };
    expect(resolveFact(obj, 'nested.value')).toBe(42);
    expect(resolveFact(obj, '__proto__.polluted')).toBeUndefined();
    expect(resolveFact(obj, 'constructor.prototype')).toBeUndefined();
    expect(resolveFact(obj, 'nested.prototype')).toBeUndefined();
  });

  it('evaluates valueFromFact comparisons and rejects undefined-vs-undefined equality or prototype paths', () => {
    const leaf = {
      fact: 'actor.id',
      operator: 'eq' as const,
      valueFromFact: 'session.operatorId',
    };
    expect(
      evaluateConditionGroup(
        { all: [leaf] },
        { actor: { id: 'drv_1' }, session: { operatorId: 'drv_1' } },
      ).matched,
    ).toBe(true);
    expect(
      evaluateConditionGroup(
        { all: [leaf] },
        { actor: { id: 'drv_2' }, session: { operatorId: 'drv_1' } },
      ).matched,
    ).toBe(false);
    expect(evaluateConditionGroup({ all: [leaf] }, { actor: {}, session: {} }).matched).toBe(false);
    expect(
      evaluateConditionGroup(
        {
          all: [
            {
              fact: 'actor.id',
              operator: 'neq' as const,
              valueFromFact: 'session.operatorId',
            },
          ],
        },
        { actor: {}, session: {} },
      ).matched,
    ).toBe(false);
    expect(
      evaluateConditionGroup(
        {
          all: [
            {
              fact: 'actor.id',
              operator: 'eq' as const,
              valueFromFact: '__proto__.polluted',
            },
          ],
        },
        { actor: { id: undefined } },
      ).matched,
    ).toBe(false);

    // Schema validation: valueFromFact accepted, exists works without value/valueFromFact,
    // other operators require at least one of value or valueFromFact.
    expect(RuleConditionSchema.safeParse(leaf).success).toBe(true);
    expect(RuleConditionSchema.safeParse({ fact: 'actor.id', operator: 'exists' }).success).toBe(
      true,
    );
    expect(RuleConditionSchema.safeParse({ fact: 'actor.id', operator: 'eq' }).success).toBe(false);
  });

  it('skips eligibility phase when skipEligibility is true', () => {
    const ruleSetWith30MileMax = {
      ...metrorideRuleSet,
      rules: metrorideRuleSet.rules.map((rule) =>
        rule.id === 'elig_max_distance'
          ? {
              ...rule,
              conditions: {
                all: [{ fact: 'metrics.distanceMiles', operator: 'gt' as const, value: 30 }],
              },
            }
          : rule,
      ),
    };
    const cart = {
      quantity: 1,
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 2,
      },
      metrics: { distanceMiles: 50, durationMinutes: 60 },
    };
    const env = {
      timestamp: '2026-12-22T14:00:00Z',
      hourOfDay: 14,
      geofences: { downtown: METRORIDE_GEOFENCE },
    };

    const defaultQuote = evaluatePricing(metrorideStandardProduct, cart, env, ruleSetWith30MileMax);
    expect(defaultQuote.eligible).toBe(false);
    expect(defaultQuote.rejections.map((r) => r.code)).toEqual(['MAX_DISTANCE_EXCEEDED']);
    expect(defaultQuote.totalMinor).toBe(0);

    const meteredQuote = evaluatePricing(
      metrorideStandardProduct,
      cart,
      env,
      ruleSetWith30MileMax,
      { skipEligibility: true },
    );
    expect(meteredQuote.eligible).toBe(true);
    expect(meteredQuote.rejections).toEqual([]);
    expect(meteredQuote.totalMinor).toBeGreaterThan(0);
    expect(meteredQuote.trace.some((entry) => entry.phase === 'eligibility')).toBe(false);
    assertQuoteInvariants(meteredQuote);
  });
});
