import { KinetikError } from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { PAYMENT_WEBHOOK_PATH } from '../http/paths';
import { success } from '../http/request-parsing';

/** Payment provider webhooks, authenticated by signature. */
export function registerWebhookRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Payment provider webhooks. They finish payments whose customer never came back to confirm.
  app.post(PAYMENT_WEBHOOK_PATH, async (c) => {
    const { payments, storage } = deps.config;
    if (!payments.parseWebhook) {
      throw new HttpError(404, 'NOT_FOUND', 'The payment adapter does not support webhooks');
    }
    const event = await payments.parseWebhook({
      body: await c.req.text(),
      getHeader: (name) => c.req.header(name),
    });
    const session = event ? await storage.getSessionById(event.tenantId, event.sessionId) : null;
    const pending = session?.pendingTransition;
    const awaitedId = pending?.awaitingPayment?.paymentIntentId;

    if (
      session &&
      pending &&
      pending.lastFailure !== 'definitive' &&
      (awaitedId === undefined || awaitedId === event?.paymentIntentId)
    ) {
      if (deps.runner.isLeased(pending)) {
        return c.json(success({ received: true, status: 'already_in_progress' }));
      }
      try {
        await deps.transitions.finishPending(session, pending);
      } catch (error) {
        if (
          error instanceof HttpError &&
          (error.code === 'TRANSITION_IN_PROGRESS' || error.code === 'SESSION_CONFLICT')
        ) {
          return c.json(success({ received: true, status: 'already_in_progress' }));
        }
        // A certain outcome, such as a failed payment, is recorded. The provider retries the rest.
        if (!(error instanceof KinetikError) || error.code === 'PAYMENT_INDETERMINATE') {
          throw error;
        }
      }
    }
    return c.json(success({ received: true }));
  });
}
