import {
  type CheckoutSession,
  type CheckoutWorkflow,
  type StoredQuote,
  type WorkflowActorRole,
  getAvailableTransitions,
  sanitizeSessionTelemetry,
} from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HttpError } from '../errors';
import { success } from '../http/request-parsing';
import type { ExecutedEffectRecord, KinetikAuthContext, PendingPayment } from '../types';
import type { QuoteService } from './quote-service';
import { withoutPending } from './transition-runner';
import type { WorkflowLookup } from './workflow-lookup';

export type SessionServiceDependencies = Pick<
  ServerBase,
  'config' | 'generateId' | 'now' | 'runner' | 'settings'
> & {
  quotes: Pick<QuoteService, 'loadQuoteSummary'>;
  workflows: Pick<WorkflowLookup, 'loadSessionWorkflow'>;
};

/** Finishes session creation and builds the session view returned to callers. */
export class SessionService {
  constructor(private readonly deps: SessionServiceDependencies) {}

  requireUnlocked(session: CheckoutSession): void {
    if (session.pendingTransition && this.deps.runner.isLeased(session.pendingTransition)) {
      throw new HttpError(
        409,
        'TRANSITION_IN_PROGRESS',
        `Another transition is in progress for checkout session "${session.id}"`,
      );
    }
  }

  async completeSessionCreation(
    auth: KinetikAuthContext & { role: WorkflowActorRole },
    session: CheckoutSession,
    workflow: CheckoutWorkflow,
    effectsExecuted: ExecutedEffectRecord[],
    idempotency: { key: string; scope: string; requestHash: string } | undefined,
    preloadedQuote?: StoredQuote | null,
  ) {
    const timestamp = this.deps.now();
    await this.deps.config.eventBus.publish({
      id: this.deps.generateId('evt'),
      type: 'session.created',
      tenantId: auth.tenantId,
      sessionId: session.id,
      timestamp,
      data: {
        currentState: session.currentState,
        status: session.status,
        productId: session.productId,
        quoteId: session.quoteId,
      },
    });

    const quoteSummary = await this.deps.quotes.loadQuoteSummary(
      auth.tenantId,
      session,
      preloadedQuote,
    );
    const responseBody = success({
      session,
      currentStep: workflow.states[session.currentState]?.uiStepSchema ?? null,
      availableTransitions: getAvailableTransitions(
        workflow,
        session,
        {
          id: auth.userId,
          role: auth.role,
        },
        undefined,
        timestamp,
      ),
      effectsExecuted,
      quoteSummary,
    });

    if (idempotency) {
      await this.deps.config.storage.saveIdempotencyRecord(auth.tenantId, {
        ...idempotency,
        tenantId: auth.tenantId,
        statusCode: 201,
        responseBody,
        createdAt: timestamp,
      });
    }
    return responseBody;
  }

  /** The payment the customer has to authenticate. Only the session's owner gets its secret. */
  private async describePendingPayment(
    auth: KinetikAuthContext,
    session: CheckoutSession,
  ): Promise<PendingPayment | null> {
    const pending = session.pendingTransition;
    if (!pending?.awaitingPayment) {
      return null;
    }
    const { paymentIntentId } = pending.awaitingPayment;
    const base = { event: pending.event, paymentIntentId };
    if (auth.role !== 'customer') {
      return { ...base, status: 'requires_action' };
    }
    try {
      const intent = await this.deps.config.payments.getPaymentIntent(
        auth.tenantId,
        paymentIntentId,
      );
      return {
        ...base,
        status: intent?.status ?? 'requires_action',
        ...(intent?.clientSecret ? { clientSecret: intent.clientSecret } : {}),
      };
    } catch {
      // The session stays readable while the payment provider is down.
      return { ...base, status: 'requires_action' };
    }
  }

  async describeSession(auth: KinetikAuthContext, stored: CheckoutSession) {
    const session = sanitizeSessionTelemetry(withoutPending(stored), {
      allowUnassignedOperator: this.deps.settings.allowUnassignedOperatorTelemetry,
    });
    const [workflow, pendingPayment, quoteSummary] = await Promise.all([
      this.deps.workflows.loadSessionWorkflow(session),
      this.describePendingPayment(auth, stored),
      this.deps.quotes.loadQuoteSummary(auth.tenantId, session),
    ]);
    return {
      session,
      currentStep: workflow.states[session.currentState]?.uiStepSchema ?? null,
      availableTransitions:
        auth.role === 'auditor'
          ? []
          : getAvailableTransitions(
              workflow,
              session,
              {
                id: auth.userId,
                role: auth.role,
              },
              undefined,
              this.deps.now(),
            ),
      pendingPayment,
      quoteSummary,
    };
  }
}
