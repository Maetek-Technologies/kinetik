import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import type { PaymentAdapter, PaymentIntentRecord, StorageAdapter } from '@maetek/kinetik-core';
import {
  type IdentityProviderVerifier,
  type Kinetik,
  type KinetikAuthConfig,
  type KinetikAuthContext,
  createKinetikServer,
  createMultiIdpAuth,
  createStaticTokenVerifier,
} from '@maetek/kinetik-server';
import {
  DEMO_DRIVER_ID,
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  metrorideDemoCustomer,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
  metrorideXlProduct,
} from './metroride-config';
import { resolveMetroRidePricing } from './metroride-pricing';

export interface MetroRideTokenSet {
  admin?: string;
  auditor?: string;
  rider?: string;
  driver?: string;
}

export interface MetroRideAppOptions {
  now?: () => string;
  generateId?: (prefix: string) => string;
  storage?: StorageAdapter;
  payments?: PaymentAdapter;
  /**
   * Explicit bearer tokens. When omitted, local `DEMO_TOKENS` are registered.
   * When provided, ONLY the non-empty supplied tokens are accepted (demo tokens are disabled).
   */
  tokens?: MetroRideTokenSet;
  /** Optional additional identity providers (e.g. OIDC/JWKS verifiers for Clerk, Auth0, Entra). */
  extraAuthProviders?: readonly IdentityProviderVerifier[];
  /** Idempotently seeds MetroRide products, ruleset, and workflow. Default: `true`. */
  seedDemoData?: boolean;
  /** Optional browser origin allowlist for CORS responses and preflight handling. */
  corsOrigins?: readonly string[];
  /** Interval in ms used when `kinetik.startSweeper()` is invoked by the HTTP server. Default: `30_000`. */
  sweeperIntervalMs?: number;
  /** Maximum concurrent active sessions an operator may claim. Default: `1`. */
  maxActiveSessionsPerOperator?: number;
}

export interface MetroRideApp {
  kinetik: Kinetik;
  fetch: (request: Request) => Promise<Response> | Response;
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: MemoryEventBusAdapter;
}

function buildTokenDirectory(tokens?: MetroRideTokenSet): Record<string, KinetikAuthContext> {
  const effective: MetroRideTokenSet = tokens ?? DEMO_TOKENS;
  const directory: Record<string, KinetikAuthContext> = {};

  if (effective.admin) {
    directory[effective.admin] = {
      userId: 'usr_admin',
      role: 'admin',
      tenantId: METRORIDE_TENANT_ID,
    };
  }
  if (effective.auditor) {
    directory[effective.auditor] = {
      userId: 'usr_auditor',
      role: 'auditor',
      tenantId: METRORIDE_TENANT_ID,
    };
  }
  if (effective.rider) {
    directory[effective.rider] = {
      userId: 'usr_rider_1',
      role: 'customer',
      tenantId: METRORIDE_TENANT_ID,
    };
  }
  if (effective.driver) {
    directory[effective.driver] = {
      userId: DEMO_DRIVER_ID,
      role: 'operator',
      tenantId: METRORIDE_TENANT_ID,
    };
  }

  return directory;
}

async function seedMetroRideFixtures(storage: StorageAdapter): Promise<void> {
  if (!(await storage.getProductBySlug(METRORIDE_TENANT_ID, metrorideStandardProduct.slug))) {
    await storage.saveProduct(METRORIDE_TENANT_ID, metrorideStandardProduct);
  }
  if (!(await storage.getProductBySlug(METRORIDE_TENANT_ID, metrorideXlProduct.slug))) {
    await storage.saveProduct(METRORIDE_TENANT_ID, metrorideXlProduct);
  }
  if (!(await storage.getRuleSetById(METRORIDE_TENANT_ID, metrorideRuleSet.id))) {
    await storage.saveRuleSet(METRORIDE_TENANT_ID, metrorideRuleSet);
  }
  if (!(await storage.getWorkflowById(METRORIDE_TENANT_ID, metrorideWorkflow.id))) {
    await storage.saveWorkflow(METRORIDE_TENANT_ID, metrorideWorkflow);
  }
  if (!(await storage.getCustomerById(METRORIDE_TENANT_ID, metrorideDemoCustomer.id))) {
    await storage.saveCustomer(METRORIDE_TENANT_ID, metrorideDemoCustomer);
  }
}

export async function createMetroRideApp(options: MetroRideAppOptions = {}): Promise<MetroRideApp> {
  const storage = options.storage ?? new MemoryStorageAdapter();
  const payments = options.payments ?? new MemoryPaymentAdapter({ now: options.now });
  const eventBus = new MemoryEventBusAdapter();

  if (options.seedDemoData !== false) {
    await seedMetroRideFixtures(storage);
  }

  const tokenDirectory = buildTokenDirectory(options.tokens);
  const staticProvider = createStaticTokenVerifier({
    provider: 'demo',
    tokens: Object.fromEntries(
      Object.entries(tokenDirectory).map(([token, ctx]) => [
        token,
        {
          tenantId: ctx.tenantId,
          role: ctx.role,
          subject: ctx.userId,
          ...(ctx.role === 'customer' ? { customerId: ctx.userId } : {}),
        },
      ]),
    ),
  });
  const auth: KinetikAuthConfig = createMultiIdpAuth({
    storage,
    now: options.now,
    generateId: options.generateId,
    providers: [...(options.extraAuthProviders ?? []), staticProvider],
  });

  const kinetik = createKinetikServer({
    storage,
    payments,
    eventBus,
    cors:
      options.corsOrigins && options.corsOrigins.length > 0
        ? { origins: options.corsOrigins }
        : undefined,
    now: options.now,
    generateId: options.generateId,
    maxActiveSessionsPerOperator: options.maxActiveSessionsPerOperator ?? 1,
    sweeper: {
      intervalMs: options.sweeperIntervalMs ?? 30_000,
      tenantIds: [METRORIDE_TENANT_ID],
    },
    resolvePricingContext: resolveMetroRidePricing,
    customEffectHandlers: {
      metroride_cancel_with_policy: async ({
        tenantId,
        session,
        payments: activePayments,
        storage: activeStorage,
        idempotencyKey,
        timestamp,
      }) => {
        const paymentIntentId =
          typeof session.context.paymentIntentId === 'string' &&
          session.context.paymentIntentId.length > 0
            ? session.context.paymentIntentId
            : undefined;
        if (!paymentIntentId) {
          return { feeApplied: false, feeMinor: 0, reason: 'no_payment_intent' };
        }

        const syncLedgerEntry = (record: PaymentIntentRecord) => {
          if (!Array.isArray(session.context.paymentIntents)) {
            return;
          }
          session.context.paymentIntents = session.context.paymentIntents.map((entry) => {
            if (
              typeof entry === 'object' &&
              entry !== null &&
              (entry as { paymentIntentId?: unknown }).paymentIntentId === record.id
            ) {
              return {
                ...(entry as Record<string, unknown>),
                status: record.status,
                authorizedAmountMinor: record.authorizedAmountMinor,
                capturedAmountMinor: record.capturedAmountMinor,
                refundedAmountMinor: record.refundedAmountMinor,
                updatedAt: record.updatedAt,
              };
            }
            return entry;
          });
        };

        const product = await activeStorage.getProductById(tenantId, session.productId);
        const policy =
          product?.archetype === 'on_demand_service'
            ? product.fulfillmentConfig.cancellationPolicy
            : undefined;

        const cancelEntry = session.history[session.history.length - 1];
        const holdEntry = session.history.find((entry) => entry.toState === 'PreAuthHold');
        const holdEnteredAt = holdEntry?.timestamp ?? session.createdAt;
        const elapsedSeconds = Math.max(
          0,
          (Date.parse(timestamp) - Date.parse(holdEnteredAt)) / 1000,
        );

        const shouldChargeFee =
          cancelEntry?.actor.role === 'customer' &&
          policy !== undefined &&
          policy.feeMinor > 0 &&
          elapsedSeconds > policy.freeWindowSeconds;

        if (shouldChargeFee && policy) {
          const currency =
            typeof session.context.currency === 'string'
              ? session.context.currency
              : (product?.baseCurrency ?? 'USD');
          const captured = await activePayments.capture({
            tenantId,
            sessionId: session.id,
            paymentIntentId,
            amountMinor: policy.feeMinor,
            currency,
            idempotencyKey: idempotencyKey ? `${idempotencyKey}:cancel_fee` : undefined,
          });
          syncLedgerEntry(captured);
          session.context.cancellationFeeMinor = policy.feeMinor;
          session.context.capturedAmountMinor = captured.capturedAmountMinor;
          session.context.paymentStatus = captured.status;
          return {
            feeApplied: true,
            feeMinor: policy.feeMinor,
            elapsedSeconds,
          };
        }

        const released = await activePayments.releaseHold({
          tenantId,
          sessionId: session.id,
          paymentIntentId,
          idempotencyKey: idempotencyKey ? `${idempotencyKey}:cancel_release` : undefined,
        });
        syncLedgerEntry(released);
        session.context.cancellationFeeMinor = 0;
        session.context.paymentStatus = released.status;
        return {
          feeApplied: false,
          feeMinor: 0,
          elapsedSeconds,
        };
      },
    },
    auth,
  });

  const fetch = (request: Request) => kinetik.fetch(request);

  return { kinetik, fetch, storage, payments, eventBus };
}
