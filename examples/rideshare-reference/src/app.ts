import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type Kinetik, type KinetikAuthContext, createKinetikServer } from '@maetek/kinetik-server';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
  metrorideXlProduct,
} from './metroride-config';
import { resolveMetroRidePricing } from './metroride-pricing';

export interface MetroRideAppOptions {
  now?: () => string;
  generateId?: (prefix: string) => string;
}

export interface MetroRideApp {
  kinetik: Kinetik;
  storage: MemoryStorageAdapter;
  payments: MemoryPaymentAdapter;
  eventBus: MemoryEventBusAdapter;
}

export async function createMetroRideApp(options: MetroRideAppOptions = {}): Promise<MetroRideApp> {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({ now: options.now });
  const eventBus = new MemoryEventBusAdapter();

  await storage.saveProduct(METRORIDE_TENANT_ID, metrorideStandardProduct);
  await storage.saveProduct(METRORIDE_TENANT_ID, metrorideXlProduct);
  await storage.saveRuleSet(METRORIDE_TENANT_ID, metrorideRuleSet);
  await storage.saveWorkflow(METRORIDE_TENANT_ID, metrorideWorkflow);

  const tokenDirectory: Record<string, KinetikAuthContext> = {
    [DEMO_TOKENS.admin]: { userId: 'usr_admin', role: 'admin', tenantId: METRORIDE_TENANT_ID },
    [DEMO_TOKENS.rider]: { userId: 'usr_rider_1', role: 'customer', tenantId: METRORIDE_TENANT_ID },
    [DEMO_TOKENS.driver]: {
      userId: 'usr_driver_42',
      role: 'operator',
      tenantId: METRORIDE_TENANT_ID,
    },
  };

  const kinetik = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: options.now,
    generateId: options.generateId,
    resolvePricingContext: resolveMetroRidePricing,
    auth: {
      verifyRequest: (request) => {
        const token = request.headers.get('Authorization')?.replace('Bearer ', '');
        return token ? (tokenDirectory[token] ?? null) : null;
      },
    },
  });

  return { kinetik, storage, payments, eventBus };
}
