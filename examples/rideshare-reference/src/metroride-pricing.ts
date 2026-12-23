import { type GeoPoint, GeoPointSchema, haversineDistanceMiles } from '@maetek/kinetik-core';
import type { PricingContextResolver } from '@maetek/kinetik-server';
import { DOWNTOWN_DROPOFF, DOWNTOWN_PICKUP, METRORIDE_GEOFENCE } from './metroride-config';

const ROAD_DETOUR_FACTOR = 1.3;
const MINUTES_PER_MILE = 3;

function isSamePoint(a: GeoPoint, b: GeoPoint): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

/** Stand-in for a routing API. A real deployment would call its maps provider here. */
export function estimateTrip(origin: GeoPoint, destination: GeoPoint) {
  if (isSamePoint(origin, DOWNTOWN_PICKUP) && isSamePoint(destination, DOWNTOWN_DROPOFF)) {
    return { distanceMiles: 4, durationMinutes: 12 };
  }
  const distanceMiles =
    Math.round(haversineDistanceMiles(origin, destination) * ROAD_DETOUR_FACTOR * 100) / 100;
  return { distanceMiles, durationMinutes: Math.ceil(distanceMiles * MINUTES_PER_MILE) };
}

/**
 * Computes the facts MetroRide's rules price on, ignoring any the rider's app sent. The demo treats
 * its clock as local time; a real deployment would convert to the city's time zone.
 */
export const resolveMetroRidePricing: PricingContextResolver = ({ inputs, timestamp }) => ({
  metrics: estimateTrip(
    GeoPointSchema.parse(inputs.origin),
    GeoPointSchema.parse(inputs.destination),
  ),
  environment: {
    hourOfDay: new Date(timestamp).getUTCHours(),
    geofences: { downtown: METRORIDE_GEOFENCE },
  },
});
