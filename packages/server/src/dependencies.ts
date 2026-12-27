import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  type PendingTransition,
  type ReconciliationOptions,
  type ReconciliationReport,
  type StorageHealthResult,
  type SweepOptions,
  type SweepReport,
  type WorkflowActorRole,
} from '@maetek/kinetik-core';
import { CatalogService } from './services/catalog-service';
import { QuoteService } from './services/quote-service';
import { SessionAccess } from './services/session-access';
import { SessionService } from './services/session-service';
import { TransitionRunner } from './services/transition-runner';
import { WorkflowLookup } from './services/workflow-lookup';
import { StreamService } from './streams/stream-service';
import type { ExecutedEffectRecord, KinetikAuthContext, KinetikServerConfig } from './types';

/** What every service may use: configuration, clock, ID generator, and the transition runner. */
export interface ServerBase {
  readonly config: KinetikServerConfig;
  readonly now: () => string;
  readonly generateId: (prefix: string) => string;
  readonly runner: TransitionRunner;
  /** Configuration defaults, resolved once. */
  readonly settings: {
    readonly defaultQuoteTtlSeconds: number;
    readonly maxClientTimestampFutureSkewSeconds: number;
    readonly clientTimestampFuturePolicy: 'flag' | 'reject';
    readonly healthCheckTimeoutMs: number;
    readonly allowUnassignedOperatorTelemetry: boolean;
  };
  readonly notifyOnError: (
    error: unknown,
    context: { method: string; path: string; tenantId?: string },
  ) => void;
}

/** Everything a route registrar can reach. Internal: never exported from the package. */
export interface ServerDependencies extends ServerBase {
  readonly workflows: WorkflowLookup;
  readonly quotes: QuoteService;
  readonly catalog: CatalogService;
  readonly access: SessionAccess;
  readonly sessions: SessionService;
  readonly streams: StreamService;
  readonly transitions: TransitionDispatch;
  readonly ops: ServerOps;
}

/** Runs and resumes workflow transitions. */
export interface TransitionDispatch {
  finishPending(session: CheckoutSession, pending: PendingTransition): Promise<CheckoutSession>;
  dispatchEventInternal(params: {
    auth: KinetikAuthContext & { role: WorkflowActorRole };
    session: CheckoutSession;
    workflow: CheckoutWorkflow;
    eventName: string;
    payload: Record<string, unknown>;
    clientTimestamp?: string;
    clientTimestampSkewed?: boolean;
    scopedEventKey?: string;
    requestHash: string;
  }): Promise<{
    session: CheckoutSession;
    fromState: string;
    effectsExecuted: ExecutedEffectRecord[];
    replayed: boolean;
    timestamp: string;
  }>;
}

/** Maintenance entry points that stay on the `Kinetik` class, as routes reach them. */
export interface ServerOps {
  reconcile(tenantId: string, options?: ReconciliationOptions): Promise<ReconciliationReport>;
  sweep(tenantId: string, options?: SweepOptions): Promise<SweepReport>;
  runHealthCheckWithCause(): Promise<{
    health: StorageHealthResult;
    rawError?: unknown;
    timedOut?: boolean;
  }>;
}

function defaultGenerateId(prefix: string): string {
  const globalCrypto = globalThis.crypto;
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return `${prefix}_${globalCrypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2000;

/** Validates the configuration and resolves its defaults. */
export function createServerBase(config: KinetikServerConfig): ServerBase {
  if (
    config.maxClientTimestampFutureSkewSeconds !== undefined &&
    (typeof config.maxClientTimestampFutureSkewSeconds !== 'number' ||
      Number.isNaN(config.maxClientTimestampFutureSkewSeconds) ||
      config.maxClientTimestampFutureSkewSeconds < 0)
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'maxClientTimestampFutureSkewSeconds must be a non-negative finite number or Infinity',
    );
  }
  if (
    config.clientTimestampFuturePolicy !== undefined &&
    config.clientTimestampFuturePolicy !== 'flag' &&
    config.clientTimestampFuturePolicy !== 'reject'
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'clientTimestampFuturePolicy must be "flag" or "reject"',
    );
  }
  if (
    config.maxActiveSessionsPerOperator !== undefined &&
    (!Number.isInteger(config.maxActiveSessionsPerOperator) ||
      config.maxActiveSessionsPerOperator < 1)
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'maxActiveSessionsPerOperator must be a positive integer',
    );
  }
  if (
    config.operatorCapacityExcludeStates !== undefined &&
    config.operatorCapacityIncludeStates !== undefined
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'Cannot specify both operatorCapacityExcludeStates and operatorCapacityIncludeStates',
    );
  }
  for (const [key, states] of [
    ['operatorCapacityExcludeStates', config.operatorCapacityExcludeStates],
    ['operatorCapacityIncludeStates', config.operatorCapacityIncludeStates],
  ] as const) {
    if (
      states !== undefined &&
      (!Array.isArray(states) ||
        states.some((state) => typeof state !== 'string' || state.trim().length === 0))
    ) {
      throw new KinetikError('INVALID_CONFIG', `${key} must contain only non-empty strings`);
    }
  }
  if (
    config.healthCheckTimeoutMs !== undefined &&
    (typeof config.healthCheckTimeoutMs !== 'number' ||
      Number.isNaN(config.healthCheckTimeoutMs) ||
      config.healthCheckTimeoutMs < 0)
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'healthCheckTimeoutMs must be a non-negative number (0 disables the limit)',
    );
  }
  if (
    config.streamAuthRecheckSeconds !== undefined &&
    (typeof config.streamAuthRecheckSeconds !== 'number' ||
      !Number.isFinite(config.streamAuthRecheckSeconds) ||
      config.streamAuthRecheckSeconds <= 0)
  ) {
    throw new KinetikError(
      'INVALID_CONFIG',
      'streamAuthRecheckSeconds must be a positive finite number',
    );
  }
  const healthCheckTimeoutMs = config.healthCheckTimeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
  const now = config.now ?? (() => new Date().toISOString());
  const generateId = config.generateId ?? defaultGenerateId;
  const defaultQuoteTtlSeconds = config.defaultQuoteTtlSeconds ?? 900;
  const maxClientTimestampFutureSkewSeconds = config.maxClientTimestampFutureSkewSeconds ?? 300;
  const clientTimestampFuturePolicy = config.clientTimestampFuturePolicy ?? 'flag';
  const runner = new TransitionRunner({
    storage: config.storage,
    payments: config.payments,
    eventBus: config.eventBus,
    customEffectHandlers: config.customEffectHandlers,
    resolveFinalMetrics: config.resolveFinalMetrics,
    maxActiveSessionsPerOperator: config.maxActiveSessionsPerOperator,
    operatorCapacityExcludeStates:
      config.operatorCapacityExcludeStates !== undefined
        ? [...config.operatorCapacityExcludeStates]
        : undefined,
    operatorCapacityIncludeStates:
      config.operatorCapacityIncludeStates !== undefined
        ? [...config.operatorCapacityIncludeStates]
        : undefined,
    now: now,
    generateId: generateId,
    leaseSeconds: config.transitionLeaseSeconds ?? 120,
    inventoryTtlSeconds: config.inventoryReservationTtlSeconds ?? 900,
    allowClientPricingContext: config.allowClientPricingContext ?? false,
  });

  function notifyOnError(
    error: unknown,
    context: { method: string; path: string; tenantId?: string },
  ): void {
    try {
      Promise.resolve(config.onError?.(error, context)).catch(() => {});
    } catch {
      // Ignore errors thrown synchronously by user-provided onError callbacks.
    }
  }

  return {
    config,
    now,
    generateId,
    runner,
    settings: {
      defaultQuoteTtlSeconds,
      maxClientTimestampFutureSkewSeconds,
      clientTimestampFuturePolicy,
      healthCheckTimeoutMs,
      get allowUnassignedOperatorTelemetry() {
        return config.operatorSessionAccess === 'tenant_wide';
      },
    },
    notifyOnError,
  };
}

/** Builds the services in dependency order; each one names only the peers it needs. */
export function createServerDependencies(
  config: KinetikServerConfig,
  late: Pick<ServerDependencies, 'transitions' | 'ops'>,
): ServerDependencies {
  const base = createServerBase(config);
  const workflows = new WorkflowLookup(base);
  const quotes = new QuoteService(base);
  const catalog = new CatalogService(base);
  const access = new SessionAccess({ ...base, workflows });
  const sessions = new SessionService({ ...base, workflows, quotes });
  const streams = new StreamService({ ...base, workflows, quotes, access });
  return { ...base, workflows, quotes, catalog, access, sessions, streams, ...late };
}
