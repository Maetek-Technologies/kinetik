import type { GeoPoint } from '@maetek/kinetik-core';

export interface WatchLocationProvider {
  watchPosition(onPosition: (point: GeoPoint) => void): () => void;
}

const SIMULATED_ROUTE: GeoPoint[] = [
  { lat: 37.7749, lng: -122.4194 },
  { lat: 37.7785, lng: -122.4148 },
  { lat: 37.7825, lng: -122.4095 },
  { lat: 37.7862, lng: -122.4052 },
  { lat: 37.7897, lng: -122.4014 },
];

export function createWatchLocationProvider(simulated = true): WatchLocationProvider {
  return {
    watchPosition: (onPosition) => {
      if (!simulated && typeof navigator !== 'undefined' && navigator.geolocation) {
        const watchId = navigator.geolocation.watchPosition(
          (pos) => {
            onPosition({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          },
          () => {
            const first = SIMULATED_ROUTE[0];
            if (first) {
              onPosition({ ...first });
            }
          },
        );
        return () => {
          navigator.geolocation.clearWatch(watchId);
        };
      }

      let index = 0;
      const timer = setInterval(() => {
        const point = SIMULATED_ROUTE[index % SIMULATED_ROUTE.length];
        index += 1;
        if (point) {
          onPosition({ ...point });
        }
      }, 1500);

      return () => {
        clearInterval(timer);
      };
    },
  };
}
