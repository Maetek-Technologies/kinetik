import type { KinetikClient } from '@maetek/kinetik-client';
import { type ReactNode, createContext, useContext, useMemo } from 'react';

export interface KinetikContextValue {
  client: KinetikClient;
  tenantId?: string;
}

const KinetikContext = createContext<KinetikContextValue | null>(null);

export interface KinetikProviderProps {
  client: KinetikClient;
  tenantId?: string;
  children: ReactNode;
}

export function KinetikProvider({ client, tenantId, children }: KinetikProviderProps) {
  const value = useMemo<KinetikContextValue>(() => ({ client, tenantId }), [client, tenantId]);
  return <KinetikContext.Provider value={value}>{children}</KinetikContext.Provider>;
}

export function useKinetikContext(): KinetikContextValue {
  const context = useContext(KinetikContext);
  if (!context) {
    throw new Error('useKinetikContext must be used inside a <KinetikProvider>.');
  }
  return context;
}

export function useKinetikClient(): KinetikClient {
  return useKinetikContext().client;
}
