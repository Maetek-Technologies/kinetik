import type { KinetixClient } from '@maetek/kinetik-client';
import { type ReactNode, createContext, useContext, useMemo } from 'react';

export interface KinetixContextValue {
  client: KinetixClient;
  tenantId?: string;
}

const KinetixContext = createContext<KinetixContextValue | null>(null);

export interface KinetixProviderProps {
  client: KinetixClient;
  tenantId?: string;
  children: ReactNode;
}

export function KinetixProvider({ client, tenantId, children }: KinetixProviderProps) {
  const value = useMemo<KinetixContextValue>(() => ({ client, tenantId }), [client, tenantId]);
  return <KinetixContext.Provider value={value}>{children}</KinetixContext.Provider>;
}

export function useKinetixContext(): KinetixContextValue {
  const context = useContext(KinetixContext);
  if (!context) {
    throw new Error('useKinetixContext must be used inside a <KinetixProvider>.');
  }
  return context;
}

export function useKinetixClient(): KinetixClient {
  return useKinetixContext().client;
}
