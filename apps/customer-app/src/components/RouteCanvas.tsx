import type { GeoPoint, GeoPolygon } from '@maetek/kinetik-core';

export interface RouteCanvasProps {
  geofence: GeoPolygon;
  pickup: GeoPoint;
  dropoff: GeoPoint;
  driverLocation?: GeoPoint | null;
}

const WIDTH = 520;
const HEIGHT = 260;
const PADDING = 24;

export function RouteCanvas({ geofence, pickup, dropoff, driverLocation }: RouteCanvasProps) {
  const allPoints: GeoPoint[] = [
    ...geofence,
    pickup,
    dropoff,
    ...(driverLocation ? [driverLocation] : []),
  ];

  const minLng = Math.min(...allPoints.map((p) => p.lng));
  const maxLng = Math.max(...allPoints.map((p) => p.lng));
  const minLat = Math.min(...allPoints.map((p) => p.lat));
  const maxLat = Math.max(...allPoints.map((p) => p.lat));

  const lngSpan = Math.max(maxLng - minLng, 0.001);
  const latSpan = Math.max(maxLat - minLat, 0.001);

  const project = (pt: GeoPoint) => {
    const x = PADDING + ((pt.lng - minLng) / lngSpan) * (WIDTH - PADDING * 2);
    const y = HEIGHT - PADDING - ((pt.lat - minLat) / latSpan) * (HEIGHT - PADDING * 2);
    return { x, y };
  };

  const fencePoints = geofence
    .map((pt) => {
      const { x, y } = project(pt);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const pStart = project(pickup);
  const pEnd = project(dropoff);
  const pDriver = driverLocation ? project(driverLocation) : null;

  return (
    <div className="route-canvas" data-testid="route-canvas">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="MetroRide service geofence, route, and live driver location"
      >
        <rect x="0" y="0" width={WIDTH} height={HEIGHT} rx="12" fill="#0f172a" />
        <polygon
          points={fencePoints}
          fill="rgba(56, 189, 248, 0.12)"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeDasharray="6 4"
        />
        <line
          x1={pStart.x}
          y1={pStart.y}
          x2={pEnd.x}
          y2={pEnd.y}
          stroke="#a78bfa"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <circle cx={pStart.x} cy={pStart.y} r="7" fill="#22c55e" stroke="#f8fafc" strokeWidth="2" />
        <circle cx={pEnd.x} cy={pEnd.y} r="7" fill="#f97316" stroke="#f8fafc" strokeWidth="2" />
        {pDriver ? (
          <circle
            cx={pDriver.x}
            cy={pDriver.y}
            r="8"
            fill="#38bdf8"
            stroke="#0f172a"
            strokeWidth="2"
            data-testid="driver-marker"
          />
        ) : null}
      </svg>
      <div className="route-legend">
        <span>
          <i className="dot pickup" /> Pickup
        </span>
        <span>
          <i className="dot dropoff" /> Dropoff
        </span>
        <span>
          <i className="dot driver" /> Driver {pDriver ? '(Live)' : '(Pending)'}
        </span>
      </div>
    </div>
  );
}
