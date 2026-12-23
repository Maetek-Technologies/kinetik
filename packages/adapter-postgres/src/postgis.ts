import {
  type GeoPoint,
  GeoPointSchema,
  type GeoPolygon,
  GeoPolygonSchema,
  KinetikValidationError,
} from '@maetek/kinetik-core';
import { type SQL, sql } from 'drizzle-orm';

function assertPoint(point: GeoPoint): GeoPoint {
  const parsed = GeoPointSchema.safeParse(point);
  if (!parsed.success) {
    throw new KinetikValidationError(
      'Invalid GeoPoint for PostGIS helper',
      parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
        code: i.code,
      })),
    );
  }
  return parsed.data;
}

function assertPolygon(polygon: GeoPolygon): GeoPolygon {
  const parsed = GeoPolygonSchema.safeParse(polygon);
  if (!parsed.success) {
    throw new KinetikValidationError(
      'Invalid GeoPolygon for PostGIS helper',
      parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
        code: i.code,
      })),
    );
  }
  return parsed.data;
}

/**
 * Formats a validated GeoPoint as EWKT/WKT in PostGIS (lng lat) axis order.
 */
export function pointToWkt(point: GeoPoint): string {
  const valid = assertPoint(point);
  return `POINT(${valid.lng} ${valid.lat})`;
}

/**
 * Formats a validated GeoPolygon as a closed WKT polygon ring in PostGIS (lng lat) axis order.
 */
export function polygonToWkt(polygon: GeoPolygon): string {
  const valid = assertPolygon(polygon);
  const first = valid[0];
  const last = valid[valid.length - 1];
  const ring =
    first && last && (first.lat !== last.lat || first.lng !== last.lng) ? [...valid, first] : valid;

  const coords = ring.map((pt) => `${pt.lng} ${pt.lat}`).join(', ');
  return `POLYGON((${coords}))`;
}

/**
 * Returns a parameterized Drizzle SQL boolean expression checking whether a point lies inside a polygon (SRID 4326).
 */
export function stContainsPointSql(point: GeoPoint, polygon: GeoPolygon): SQL {
  const validPoint = assertPoint(point);
  const polygonWkt = polygonToWkt(polygon);
  return sql`ST_Contains(ST_GeomFromText(${polygonWkt}, 4326), ST_SetSRID(ST_MakePoint(${validPoint.lng}, ${validPoint.lat}), 4326))`;
}

/**
 * Returns a parameterized Drizzle SQL boolean expression checking whether a point lies within radiusKm of center using PostGIS geography distance.
 */
export function stWithinRadiusKmSql(point: GeoPoint, center: GeoPoint, radiusKm: number): SQL {
  if (!Number.isFinite(radiusKm) || radiusKm < 0) {
    throw new RangeError(`radiusKm must be a finite non-negative number, received ${radiusKm}`);
  }
  const validPoint = assertPoint(point);
  const validCenter = assertPoint(center);
  const radiusMeters = radiusKm * 1000;
  return sql`ST_DWithin(ST_SetSRID(ST_MakePoint(${validPoint.lng}, ${validPoint.lat}), 4326)::geography, ST_SetSRID(ST_MakePoint(${validCenter.lng}, ${validCenter.lat}), 4326)::geography, ${radiusMeters})`;
}
