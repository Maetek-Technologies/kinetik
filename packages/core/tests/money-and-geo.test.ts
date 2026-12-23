import { describe, expect, it } from 'vitest';
import {
  haversineDistanceKm,
  haversineDistanceMiles,
  isPointInPolygon,
  isPointWithinRadiusKm,
  multiplyMinorUnits,
  roundMinorUnits,
} from '../src/index';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
  OUTSIDE_GEOFENCE_POINT,
} from './fixtures/metroride';

describe('money primitives', () => {
  it('applies half_even (banker) rounding deterministically on exact halves', () => {
    expect(roundMinorUnits(2.5, 'half_even')).toBe(2);
    expect(roundMinorUnits(3.5, 'half_even')).toBe(4);
    expect(roundMinorUnits(-2.5, 'half_even')).toBe(-2);
    expect(roundMinorUnits(-3.5, 'half_even')).toBe(-4);
    expect(roundMinorUnits(100.49999999999999, 'half_even')).toBe(100);
  });

  it('applies half_up rounding symmetrically away from zero', () => {
    expect(roundMinorUnits(2.5, 'half_up')).toBe(3);
    expect(roundMinorUnits(3.5, 'half_up')).toBe(4);
    expect(roundMinorUnits(-2.5, 'half_up')).toBe(-3);
    expect(roundMinorUnits(2.49, 'half_up')).toBe(2);
  });

  it('applies floor and ceil rounding and normalizes -0', () => {
    expect(roundMinorUnits(2.9, 'floor')).toBe(2);
    expect(roundMinorUnits(-2.1, 'floor')).toBe(-3);
    expect(roundMinorUnits(2.1, 'ceil')).toBe(3);
    expect(roundMinorUnits(-2.9, 'ceil')).toBe(-2);
    expect(Object.is(roundMinorUnits(-0.1, 'ceil'), 0)).toBe(true);
  });

  it('multiplies minor units with configurable rounding mode', () => {
    // 1000 * 1.005 = 1005 exactly
    expect(multiplyMinorUnits(1000, 1.005, 'half_even')).toBe(1005);
    // 105 * 1.35 = 141.75
    expect(multiplyMinorUnits(105, 1.35, 'half_even')).toBe(142);
    // 10 * 1.25 = 12.5 -> half_even: 12, half_up: 13
    expect(multiplyMinorUnits(10, 1.25, 'half_even')).toBe(12);
    expect(multiplyMinorUnits(10, 1.25, 'half_up')).toBe(13);
  });

  it('throws on non-finite values', () => {
    expect(() => roundMinorUnits(Number.NaN)).toThrow(RangeError);
    expect(() => multiplyMinorUnits(100, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('geo primitives', () => {
  it('computes accurate haversine distance in km and miles', () => {
    expect(haversineDistanceKm(DOWNTOWN_PICKUP, DOWNTOWN_PICKUP)).toBe(0);
    const km = haversineDistanceKm(DOWNTOWN_PICKUP, DOWNTOWN_DROPOFF);
    const miles = haversineDistanceMiles(DOWNTOWN_PICKUP, DOWNTOWN_DROPOFF);
    expect(km).toBeGreaterThan(2.0);
    expect(km).toBeLessThan(2.5);
    expect(miles).toBeCloseTo(km * 0.621371192237334, 6);
  });

  it('checks point-in-polygon for interior, exterior, and boundary points', () => {
    expect(isPointInPolygon(DOWNTOWN_PICKUP, METRORIDE_GEOFENCE)).toBe(true);
    expect(isPointInPolygon(OUTSIDE_GEOFENCE_POINT, METRORIDE_GEOFENCE)).toBe(false);
    // Exact vertex & edge points count as inside.
    expect(isPointInPolygon({ lat: 37.7, lng: -122.52 }, METRORIDE_GEOFENCE)).toBe(true);
    expect(isPointInPolygon({ lat: 37.7, lng: -122.44 }, METRORIDE_GEOFENCE)).toBe(true);
  });

  it('checks point within radius in km', () => {
    expect(isPointWithinRadiusKm(DOWNTOWN_DROPOFF, DOWNTOWN_PICKUP, 3)).toBe(true);
    expect(isPointWithinRadiusKm(OUTSIDE_GEOFENCE_POINT, DOWNTOWN_PICKUP, 5)).toBe(false);
    expect(isPointWithinRadiusKm(DOWNTOWN_PICKUP, DOWNTOWN_PICKUP, -1)).toBe(false);
  });
});
