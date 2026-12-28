import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  sanitizeSessionTelemetry,
} from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HookFaultError, HttpError, mapErrorToHttp } from '../errors';
import {
  type KinetikAuthContext,
  type SessionAction,
  type SessionAuthorizationRequest,
  isBackOfficeRole,
} from '../types';
import { getAssignedOperatorId, isStateClaimableByOperator } from './operator-assignment';
import { withoutPending } from './transition-runner';
import type { WorkflowLookup } from './workflow-lookup';

/** True for a client error (4xx) thrown on purpose by `authorizeSession`. */
function isRefusal(error: unknown): boolean {
  return (
    (error instanceof HttpError || error instanceof KinetikError) &&
    mapErrorToHttp(error).status < 500
  );
}

export interface SessionHookObserver {
  /** `authorizeSession` returned an answer or refused on purpose: the hook itself works. */
  answered?: () => void;
  /** Receives the error when `authorizeSession` refuses by throwing one. */
  refused?: (error: unknown) => void;
}

export type SessionAccessDependencies = Pick<ServerBase, 'config' | 'settings'> & {
  workflows: Pick<WorkflowLookup, 'findSessionWorkflow' | 'resolveWorkflowCached'>;
};

/** Decides who may see or act on a session. */
export class SessionAccess {
  constructor(private readonly deps: SessionAccessDependencies) {}

  private canOperatorAccessSession(
    workflow: CheckoutWorkflow | null,
    session: CheckoutSession,
    auth: KinetikAuthContext,
    action: SessionAction,
  ): boolean {
    if (this.deps.config.operatorSessionAccess === 'tenant_wide') {
      return true;
    }
    const assignedOperatorId = getAssignedOperatorId(session);
    if (action === 'telemetry') {
      return assignedOperatorId !== undefined && assignedOperatorId === auth.userId;
    }
    if (assignedOperatorId !== undefined) {
      return assignedOperatorId === auth.userId;
    }
    if (session.status === 'completed') {
      return false;
    }
    return isStateClaimableByOperator(workflow, session.currentState);
  }

  /**
   * The answer of `authorizeSession`, or `true` without one. A thrown client error is a refusal
   * with a reason; anything else is a fault in the hook and is thrown as `HookFaultError`, because
   * its code and message are for `onError`, not for the caller.
   */
  async askSessionHook(
    request: SessionAuthorizationRequest,
    observer?: SessionHookObserver,
  ): Promise<boolean> {
    if (!this.deps.config.authorizeSession) {
      return true;
    }
    let allowed = false;
    try {
      allowed = await this.deps.config.authorizeSession(request);
    } catch (error) {
      if (!isRefusal(error)) {
        throw new HookFaultError(error);
      }
      observer?.refused?.(error);
    }
    observer?.answered?.();
    return allowed;
  }

  async canAccessSession(
    auth: KinetikAuthContext,
    rawSession: CheckoutSession,
    action: SessionAction,
    workflowCache?: Map<string, CheckoutWorkflow | null>,
    dispatched?: { event?: string; payload: Record<string, unknown> },
    observer?: SessionHookObserver,
  ): Promise<boolean> {
    const clean = withoutPending(rawSession);
    let allowed = true;
    if (auth.role === 'auditor') {
      allowed = action === 'read' || action === 'stream';
    } else if (auth.role === 'customer') {
      allowed = clean.customerId === auth.userId;
    } else if (auth.role === 'operator') {
      const assignedOperatorId =
        clean.operatorId ??
        (typeof clean.context.operatorId === 'string' && clean.context.operatorId.length > 0
          ? clean.context.operatorId
          : undefined);
      let workflow: CheckoutWorkflow | null = null;
      if (
        this.deps.config.operatorSessionAccess !== 'tenant_wide' &&
        action !== 'telemetry' &&
        assignedOperatorId === undefined
      ) {
        workflow = workflowCache
          ? await this.deps.workflows.resolveWorkflowCached(clean, workflowCache)
          : await this.deps.workflows.findSessionWorkflow(clean);
      }
      allowed = this.canOperatorAccessSession(workflow, clean, auth, action);
    }
    if (!allowed) {
      return false;
    }
    return this.askSessionHook(
      {
        auth,
        session: clean,
        action,
        ...(dispatched
          ? {
              ...(dispatched.event !== undefined ? { event: dispatched.event } : {}),
              payload: dispatched.payload,
            }
          : {}),
      },
      observer,
    );
  }

  /** Loads a session the caller may access. Others look missing, so IDs cannot be probed. */
  async loadSession(
    auth: KinetikAuthContext,
    sessionId: string,
    action: SessionAction,
    dispatched?: { event?: string; payload: Record<string, unknown> },
  ): Promise<CheckoutSession> {
    const rawSession = await this.deps.config.storage.getSessionById(auth.tenantId, sessionId);
    let refusal: unknown;
    if (
      !rawSession ||
      !(await this.canAccessSession(auth, rawSession, action, undefined, dispatched, {
        refused: (error) => {
          refusal = error;
        },
      }))
    ) {
      // Only the back office learns the reason: it would tell others that the session exists.
      if (refusal !== undefined && isBackOfficeRole(auth.role)) {
        throw refusal;
      }
      throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
    }
    return sanitizeSessionTelemetry(rawSession, {
      allowUnassignedOperator: this.deps.settings.allowUnassignedOperatorTelemetry,
    });
  }
}
