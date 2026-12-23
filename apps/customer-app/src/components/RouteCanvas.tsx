import type { GeoPoint, GeoPolygon } from '@maetek/kinetik-core';
import type { MouseEvent } from 'react';

export interface RouteCanvasProps {
  geofence: GeoPolygon;
  pickup: GeoPoint;
  dropoff: GeoPoint;
  driverLocation?: GeoPoint | null;
  pinMode?: 'pickup' | 'dropoff';
  onSelectPoint?: (point: GeoPoint) => void;
}

const WIDTH = 520;
const HEIGHT = 260;
const PADDING = 24;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function RouteCanvas({
  geofence,
  pickup,
  dropoff,
  driverLocation,
  pinMode = 'pickup',
  onSelectPoint,
}: RouteCanvasProps) {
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

  const handleSelectClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!onSelectPoint) return;
    const target = event.currentTarget.querySelector('svg') ?? event.currentTarget;
    const rect = target.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) {
      const avgLat = geofence.reduce((sum, pt) => sum + pt.lat, 0) / Math.max(geofence.length, 1);
      const avgLng = geofence.reduce((sum, pt) => sum + pt.lng, 0) / Math.max(geofence.length, 1);
      onSelectPoint({ lat: Number(avgLat.toFixed(4)), lng: Number(avgLng.toFixed(4)) });
      return;
    }

    const svgX = clamp(
      ((event.clientX - rect.left) / rect.width) * WIDTH,
      PADDING,
      WIDTH - PADDING,
    );
    const svgY = clamp(
      ((event.clientY - rect.top) / rect.height) * HEIGHT,
      PADDING,
      HEIGHT - PADDING,
    );
    const lng = minLng + ((svgX - PADDING) / (WIDTH - PADDING * 2)) * lngSpan;
    const lat = minLat + ((HEIGHT - PADDING - svgY) / (HEIGHT - PADDING * 2)) * latSpan;
    onSelectPoint({ lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)) });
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

  const svgElement = (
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
  );

  return (
    <div className="route-canvas" data-testid="route-canvas">
      {onSelectPoint ? (
        <button
          type="button"
          className="route-canvas-trigger"
          data-testid="route-canvas-interactive"
          onClick={handleSelectClick}
          aria-label={`Select ${pinMode} coordinates on map`}
        >
          {svgElement}
        </button>
      ) : (
        svgElement
      )}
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
        {onSelectPoint ? (
          <span className="route-hint">
            Click map to move {pinMode === 'dropoff' ? 'Dropoff' : 'Pickup'} pin
          </span>
        ) : null}
      </div>
    </div>
  );
}
