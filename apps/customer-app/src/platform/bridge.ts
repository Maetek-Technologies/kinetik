import type { GeoPoint } from '@maetek/kinetik-core';
import { invoke } from '@tauri-apps/api/core';

export const DEFAULT_DEMO_COORDINATES: GeoPoint = {
  lat: 37.7749,
  lng: -122.4194,
};

export interface LocationProvider {
  getCurrentPosition(): Promise<GeoPoint>;
}

export interface SecureVault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface PaymentSelectionResult {
  paymentMethodId: string;
  callbackUrl?: string;
}

export interface PaymentSheetBridge {
  selectPaymentMethod(options?: { preferredId?: string }): Promise<PaymentSelectionResult>;
}

export interface PlatformBridge {
  runtime: 'tauri' | 'web';
  location: LocationProvider;
  vault: SecureVault;
  payments: PaymentSheetBridge;
}

export interface PlatformBridgeOverrides {
  runtime?: 'tauri' | 'web';
  location?: LocationProvider;
  vault?: SecureVault;
  payments?: PaymentSheetBridge;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function createDefaultLocationProvider(): LocationProvider {
  return {
    getCurrentPosition: async () => {
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        return new Promise<GeoPoint>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (position) => {
              resolve({
                lat: position.coords.latitude,
                lng: position.coords.longitude,
              });
            },
            () => {
              resolve({ ...DEFAULT_DEMO_COORDINATES });
            },
            { timeout: 3000 },
          );
        });
      }
      return { ...DEFAULT_DEMO_COORDINATES };
    },
  };
}

function createDefaultVault(runtime: 'tauri' | 'web'): SecureVault {
  if (runtime === 'tauri') {
    return {
      get: async (key) => invoke<string | null>('vault_get', { key }),
      set: async (key, value) => {
        await invoke('vault_set', { key, value });
      },
      remove: async (key) => {
        await invoke('vault_remove', { key });
      },
    };
  }

  const memoryFallback = new Map<string, string>();
  const getStorage = (): Storage | null => {
    try {
      return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch {
      return null;
    }
  };

  return {
    get: async (key) => {
      const storage = getStorage();
      if (storage) {
        return storage.getItem(key);
      }
      return memoryFallback.get(key) ?? null;
    },
    set: async (key, value) => {
      const storage = getStorage();
      if (storage) {
        storage.setItem(key, value);
        return;
      }
      memoryFallback.set(key, value);
    },
    remove: async (key) => {
      const storage = getStorage();
      if (storage) {
        storage.removeItem(key);
        return;
      }
      memoryFallback.delete(key);
    },
  };
}

function createDefaultPaymentSheet(runtime: 'tauri' | 'web'): PaymentSheetBridge {
  return {
    selectPaymentMethod: async (options) => {
      const paymentMethodId = options?.preferredId ?? 'pm_demo_apple_pay';
      if (runtime === 'tauri') {
        return {
          paymentMethodId,
          callbackUrl: 'kinetix://checkout/callback',
        };
      }
      return { paymentMethodId };
    },
  };
}

export function createPlatformBridge(overrides: PlatformBridgeOverrides = {}): PlatformBridge {
  const runtime = overrides.runtime ?? (isTauriRuntime() ? 'tauri' : 'web');
  return {
    runtime,
    location: overrides.location ?? createDefaultLocationProvider(),
    vault: overrides.vault ?? createDefaultVault(runtime),
    payments: overrides.payments ?? createDefaultPaymentSheet(runtime),
  };
}
