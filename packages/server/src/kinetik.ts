import {
  KinetikError,
  type ReconciliationOptions,
  type ReconciliationReport,
  type StorageHealthResult,
  type SweepOptions,
  type SweepReport,
  type WorkflowActorRole,
  auditWorkflowPublishRules,
} from '@maetek/kinetik-core';
import { Hono } from 'hono';
import { type ServerDependencies, createServerDependencies } from './dependencies';
import type { AppVariables } from './http/app-types';
import { registerRoutes } from './routes/index';
import { reconcileTenantSessions } from './services/reconciler';
import { hashRequest } from './services/request-hash';
import { sweepTenant } from './services/sweeper';
import type { KinetikAuthContext, KinetikServerConfig, KinetikSweeperConfig } from './types';

const HEALTH_TIMED_OUT = Symbol('HEALTH_TIMED_OUT');

export class Kinetik {
  public readonly app: Hono<{ Variables: AppVariables }>;
  public readonly fetch: (request: Request) => Response | Promise<Response>;

  private readonly deps: ServerDependencies;
  private sweeperTimer: ReturnType<typeof setInterval> | null = null;
  private sweeperInFlight = false;

  constructor(config: KinetikServerConfig) {
    this.deps = createServerDependencies(config, {
      reconcile: (tenantId, options) => this.reconcile(tenantId, options),
      sweep: (tenantId, options) => this.sweep(tenantId, options),
      runHealthCheckWithCause: () => this.runHealthCheckWithCause(),
    });

    this.app = new Hono<{ Variables: AppVariables }>();
    registerRoutes(this.app, this.deps);
    this.fetch = (request: Request) => this.app.fetch(request);
  }

  /**
   * Scans a tenant for stuck pending transitions, expiring payment holds, and captured shortfalls.
   * By default runs in dry-run mode; pass `{ dryRun: false }` to safely resume eligible transitions.
   */
  async reconcile(
    tenantId: string,
    options?: ReconciliationOptions,
  ): Promise<ReconciliationReport> {
    return reconcileTenantSessions(
      {
        storage: this.deps.config.storage,
        payments: this.deps.config.payments,
        now: this.deps.now,
        isLeased: (pending) => this.deps.runner.isLeased(pending),
        finishPending: (session, pending) => this.deps.transitions.finishPending(session, pending),
      },
      tenantId,
      options,
    );
  }

  /**
   * Lists stored workflow versions that would fail today's publish-time rules. Such versions keep
   * working for sessions (they are only checked structurally), so this never blocks traffic; run it
   * after an upgrade to find definitions worth republishing.
   */
  async auditStoredDefinitions(tenantId: string): Promise<StoredDefinitionAuditEntry[]> {
    const entries: StoredDefinitionAuditEntry[] = [];
    const latest = await this.deps.config.storage.listWorkflows(tenantId);
    for (const head of latest) {
      const versions = await this.deps.config.storage.listWorkflowVersions(tenantId, head.id);
      for (const workflow of versions.length > 0 ? versions : [head]) {
        const issues = auditWorkflowPublishRules(workflow);
        if (issues.length > 0) {
          entries.push({
            kind: 'workflow',
            id: workflow.id,
            version: workflow.version,
            issues: issues.map((issue) => ({
              code: issue.code,
              path: issue.path,
              message: issue.message,
            })),
          });
        }
      }
    }
    return entries;
  }
  /**
   * Executes a unified tenant sweep: fires due declarative state timeouts as `system:timeout`
   * through the CAS-safe transition pipeline, then runs `reconcile()`.
   */
  async sweep(tenantId: string, options?: SweepOptions): Promise<SweepReport> {
    return sweepTenant(
      {
        storage: this.deps.config.storage,
        now: this.deps.now,
        isLeased: (pending) => this.deps.runner.isLeased(pending),
        loadSessionWorkflow: (session) => this.deps.workflows.loadSessionWorkflow(session),
        dispatchSystemEvent: async ({
          tenantId: targetTenantId,
          session,
          workflow,
          event,
          payload,
          actor,
          idempotencyKey,
        }) => {
          const auth: KinetikAuthContext & { role: WorkflowActorRole } = {
            userId: actor.id,
            role: actor.role,
            tenantId: targetTenantId,
          };
          const requestHash = await hashRequest(actor.id, { event, payload });
          const result = await this.deps.transitions.dispatchEventInternal({
            auth,
            session,
            workflow,
            eventName: event,
            payload,
            scopedEventKey: idempotencyKey,
            requestHash,
          });
          return { session: result.session, replayed: result.replayed };
        },
        reconcile: (targetTenantId, reconcileOptions) =>
          this.reconcile(targetTenantId, reconcileOptions),
      },
      tenantId,
      options,
    );
  }

  /**
   * Starts the periodic background sweeper configured in `config.sweeper` (or the given override).
   * Calls `.unref?.()` on the timer so Node processes and test runners do not hang on exit.
   */
  startSweeper(overrideConfig?: KinetikSweeperConfig): void {
    const sweeperConfig = overrideConfig ?? this.deps.config.sweeper;
    if (!sweeperConfig) {
      throw new KinetikError(
        'INVALID_SWEEPER_CONFIG',
        'Sweeper configuration with intervalMs and tenantIds is required to start the sweeper',
      );
    }
    if (!Number.isFinite(sweeperConfig.intervalMs) || sweeperConfig.intervalMs <= 0) {
      throw new KinetikError(
        'INVALID_SWEEPER_CONFIG',
        'Sweeper intervalMs must be a positive finite number',
      );
    }

    this.stopSweeper();

    const runTick = async () => {
      if (this.sweeperInFlight) {
        return;
      }
      this.sweeperInFlight = true;
      try {
        for (const tenantId of sweeperConfig.tenantIds) {
          try {
            const report = await this.sweep(tenantId, sweeperConfig.options);
            sweeperConfig.onSweepComplete?.(report);
          } catch (error) {
            if (sweeperConfig.onSweepError) {
              sweeperConfig.onSweepError(error, tenantId);
            } else {
              this.deps.notifyOnError(error, { method: 'SWEEP', path: 'sweeper', tenantId });
            }
          }
        }
      } finally {
        this.sweeperInFlight = false;
      }
    };

    const timer = setInterval(() => {
      void runTick();
    }, sweeperConfig.intervalMs);
    (timer as { unref?: () => void }).unref?.();
    this.sweeperTimer = timer;
  }

  private async runHealthCheckWithCause(): Promise<{
    health: StorageHealthResult;
    rawError?: unknown;
    timedOut?: boolean;
  }> {
    if (!this.deps.config.storage.checkHealth) {
      return { health: { ok: true } };
    }
    const timeoutMs = this.deps.settings.healthCheckTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const check = Promise.resolve().then(() => this.deps.config.storage.checkHealth?.());
      let outcome: StorageHealthResult | undefined | typeof HEALTH_TIMED_OUT;
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        // A hung database must not hang the probe: platforms would restart every instance at once.
        check.catch(() => {});
        outcome = await Promise.race([
          check,
          new Promise<typeof HEALTH_TIMED_OUT>((resolve) => {
            timer = setTimeout(() => resolve(HEALTH_TIMED_OUT), timeoutMs);
          }),
        ]);
      } else {
        outcome = await check;
      }
      if (outcome === HEALTH_TIMED_OUT) {
        const message = `Storage health check timed out after ${timeoutMs} ms`;
        return { health: { ok: false, message }, rawError: new Error(message), timedOut: true };
      }
      const health = outcome ?? { ok: true };
      const cause =
        typeof health === 'object' && health !== null && 'cause' in health
          ? (health as { cause?: unknown }).cause
          : undefined;
      return { health, rawError: cause };
    } catch (error) {
      const health: StorageHealthResult = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
      Object.defineProperty(health, 'cause', {
        value: error,
        enumerable: false,
        configurable: true,
      });
      return { health, rawError: error };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Checks storage health when the configured adapter implements `checkHealth()`.
   * Returns `{ ok: true }` if the adapter does not expose a health check hook.
   */
  async checkHealth(): Promise<StorageHealthResult> {
    const { health } = await this.runHealthCheckWithCause();
    return health;
  }

  /** Stops the periodic background sweeper if it is running. */
  stopSweeper(): void {
    if (this.sweeperTimer !== null) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
  }
}

export interface StoredDefinitionAuditEntry {
  kind: 'workflow';
  id: string;
  version: number;
  issues: Array<{ code: string; path: string; message: string }>;
}

export function createKinetikServer(config: KinetikServerConfig): Kinetik {
  return new Kinetik(config);
}
