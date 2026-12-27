import type { CheckoutSession, CheckoutWorkflow } from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HttpError } from '../errors';

const MAX_TENANT_WORKFLOW_CACHE_ENTRIES = 500;

export type WorkflowLookupDependencies = Pick<ServerBase, 'config'>;

/** Resolves the workflow version a session is pinned to. */
export class WorkflowLookup {
  constructor(private readonly deps: WorkflowLookupDependencies) {}

  async resolveWorkflowCached(
    session: CheckoutSession,
    workflowCache: Map<string, CheckoutWorkflow | null>,
  ): Promise<CheckoutWorkflow | null> {
    const cacheKey = JSON.stringify([
      session.tenantId,
      session.workflowId,
      session.workflowVersion,
    ]);
    if (workflowCache.has(cacheKey)) {
      const cached = workflowCache.get(cacheKey) ?? null;
      workflowCache.delete(cacheKey);
      workflowCache.set(cacheKey, cached);
      return cached;
    }
    const { workflow, cacheable } = await this.findSessionWorkflowWithCacheability(session);
    if (cacheable && workflow !== null) {
      if (workflowCache.has(cacheKey)) {
        workflowCache.delete(cacheKey);
      } else if (workflowCache.size >= MAX_TENANT_WORKFLOW_CACHE_ENTRIES) {
        const oldestKey = workflowCache.keys().next().value;
        if (oldestKey !== undefined) {
          workflowCache.delete(oldestKey);
        }
      }
      workflowCache.set(cacheKey, workflow);
    }
    return workflow;
  }

  private async findSessionWorkflowWithCacheability(
    session: CheckoutSession,
  ): Promise<{ workflow: CheckoutWorkflow | null; cacheable: boolean }> {
    const { tenantId, workflowId, workflowVersion } = session;
    const versioned = await this.deps.config.storage.getWorkflowVersion(
      tenantId,
      workflowId,
      workflowVersion,
    );
    if (versioned !== null) {
      return { workflow: versioned, cacheable: true };
    }
    const fallback = await this.deps.config.storage.getWorkflowById(tenantId, workflowId);
    return { workflow: fallback, cacheable: false };
  }

  async findSessionWorkflow(session: CheckoutSession): Promise<CheckoutWorkflow | null> {
    const { workflow } = await this.findSessionWorkflowWithCacheability(session);
    return workflow;
  }

  async loadWorkflow(tenantId: string, workflowId: string): Promise<CheckoutWorkflow> {
    const workflow = await this.deps.config.storage.getWorkflowById(tenantId, workflowId);
    if (!workflow) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" not found`);
    }
    return workflow;
  }

  /** The workflow version the session started with, whatever was published since. */
  async loadSessionWorkflow(session: CheckoutSession): Promise<CheckoutWorkflow> {
    const { tenantId, workflowId, workflowVersion } = session;
    return (
      (await this.deps.config.storage.getWorkflowVersion(tenantId, workflowId, workflowVersion)) ??
      // Sessions from before versions were kept can only continue on the current one.
      (await this.loadWorkflow(tenantId, workflowId))
    );
  }
}
