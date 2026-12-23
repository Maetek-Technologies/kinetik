import { z } from 'zod';

export const GeoPointSchema = z.object({
  lat: z.number().finite().min(-90, 'Latitude must be >= -90').max(90, 'Latitude must be <= 90'),
  lng: z
    .number()
    .finite()
    .min(-180, 'Longitude must be >= -180')
    .max(180, 'Longitude must be <= 180'),
});

export type GeoPoint = z.infer<typeof GeoPointSchema>;

export const GeoPolygonSchema = z
  .array(GeoPointSchema)
  .min(3, 'Polygon must contain at least 3 vertices');

export type GeoPolygon = z.infer<typeof GeoPolygonSchema>;

const EARTH_RADIUS_KM = 6371.0088;
const KM_TO_MILES = 0.621371192237334;
const BOUNDARY_EPSILON = 1e-10;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);

  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const clamped = Math.min(1, Math.max(0, h));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clamped));
}

export function haversineDistanceMiles(a: GeoPoint, b: GeoPoint): number {
  return haversineDistanceKm(a, b) * KM_TO_MILES;
}

function isPointOnSegment(p: GeoPoint, a: GeoPoint, b: GeoPoint): boolean {
  const cross = (p.lat - a.lat) * (b.lng - a.lng) - (p.lng - a.lng) * (b.lat - a.lat);
  if (Math.abs(cross) > BOUNDARY_EPSILON) {
    return false;
  }

  const minLng = Math.min(a.lng, b.lng) - BOUNDARY_EPSILON;
  const maxLng = Math.max(a.lng, b.lng) + BOUNDARY_EPSILON;
  const minLat = Math.min(a.lat, b.lat) - BOUNDARY_EPSILON;
  const maxLat = Math.max(a.lat, b.lat) + BOUNDARY_EPSILON;

  return p.lng >= minLng && p.lng <= maxLng && p.lat >= minLat && p.lat <= maxLat;
}

/**
 * Ray-casting point-in-polygon test treating points on vertices or edges as inside.
 */
export function isPointInPolygon(point: GeoPoint, polygon: GeoPolygon): boolean {
  if (polygon.length < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (!a || !b) {
      continue;
    }

    if (isPointOnSegment(point, a, b)) {
      return true;
    }

    const intersects =
      a.lat > point.lat !== b.lat > point.lat &&
      point.lng < ((b.lng - a.lng) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lng;

    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
}

export function isPointWithinRadiusKm(
  point: GeoPoint,
  center: GeoPoint,
  radiusKm: number,
): boolean {
  if (!Number.isFinite(radiusKm) || radiusKm < 0) {
    return false;
  }
  return haversineDistanceKm(point, center) <= radiusKm + BOUNDARY_EPSILON;
}
