import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  type MemoryPaymentAdapterOptions,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutSession,
  type EventBusAdapter,
  KinetikError,
  type KinetikStreamEvent,
  type SessionPaymentEntry,
  type StorageAdapter,
  type WorkflowEffect,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { type KinetikAuthContext, type KinetikServerConfig, createKinetikServer } from '../src';

const TENANT = 'tnt_post_commit';

const USERS: Record<string, KinetikAuthContext> = {
  admin: { userId: 'admin', role: 'admin', tenantId: TENANT },
  rider: { userId: 'rider_1', role: 'customer', tenantId: TENANT },
  driver: { userId: 'driver_1', role: 'operator', tenantId: TENANT },
};

async function createRideEnv(
  options: {
    confirmEffects?: WorkflowEffect[];
    completeEffects?: WorkflowEffect[];
    onPublish?: (event: KinetikStreamEvent, storage: MemoryStorageAdapter) => Promise<void> | void;
    wrapStorage?: (storage: MemoryStorageAdapter) => StorageAdapter;
    requiresAction?: MemoryPaymentAdapterOptions['requiresAction'];
    customEffectHandlers?: KinetikServerConfig['customEffectHandlers'];
  } = {},
) {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const storage = new MemoryStorageAdapter();
  const baseBus = new MemoryEventBusAdapter();
  const eventBus: EventBusAdapter = {
    publish: async (event) => {
      await options.onPublish?.(event, storage);
      await baseBus.publish(event);
    },
    subscribe: baseBus.subscribe.bind(baseBus),
    subscribeTenant: baseBus.subscribeTenant.bind(baseBus),
  };
  const payments = new MemoryPaymentAdapter({
    requiresAction: options.requiresAction,
  });

  await storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'ride-rules',
      tenantId: TENANT,
      name: 'Ride Rules',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'base',
          name: 'Metered Fare',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [
            {
              type: 'add_per_unit',
              code: 'FARE',
              label: 'Fare',
              fact: 'metrics.fareMinor',
              rateMinor: 1,
            },
          ],
        },
      ],
    }),
  );

  await storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'ride-standard',
      tenantId: TENANT,
      slug: 'ride-standard',
      name: 'Standard Ride',
      archetype: 'digital',
      baseCurrency: 'USD',
      defaultRuleSetId: 'ride-rules',
      defaultWorkflowId: 'ride-flow',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: { deliveryMethod: 'download' },
    }),
  );

  await storage.saveWorkflow(
    TENANT,
    validateWorkflow({
      id: 'ride-flow',
      tenantId: TENANT,
      name: 'Ride Flow',
      version: 1,
      initialState: 'Quote',
      states: {
        Quote: {
          id: 'Quote',
          label: 'Quote',
          uiStepSchema: { stepType: 'payment_authorization' },
          transitions: [
            {
              event: 'CONFIRM_RIDE',
              target: 'PreAuthHold',
              allowedActors: ['customer'],
              effects: options.confirmEffects ?? [
                { type: 'CREATE_PAYMENT_HOLD' },
                { type: 'EMIT_DISPATCH_EVENT', params: { channel: 'drivers' } },
              ],
            },
          ],
        },
        PreAuthHold: {
          id: 'PreAuthHold',
          label: 'Pre-Auth Hold',
          uiStepSchema: { stepType: 'live_fulfillment' },
          transitions: [
            {
              event: 'COMPLETE_RIDE',
              target: 'Completed',
              allowedActors: ['operator', 'admin'],
              effects: options.completeEffects ?? [
                { type: 'RECALCULATE_FINAL_QUOTE' },
                { type: 'CAPTURE_PAYMENT' },
                { type: 'COLLECT_PAYMENT_SHORTFALL' },
              ],
            },
          ],
        },
        Completed: {
          id: 'Completed',
          label: 'Completed',
          uiStepSchema: { stepType: 'receipt' },
          transitions: [
            {
              event: 'REFUND_RIDE',
              target: 'Refunded',
              allowedActors: ['admin'],
              effects: [{ type: 'REFUND_PAYMENT' }],
            },
          ],
        },
        Refunded: {
          id: 'Refunded',
          label: 'Refunded',
          terminal: true,
          uiStepSchema: { stepType: 'cancelled' },
        },
      },
    }),
  );

  const server = createKinetikServer({
    storage: options.wrapStorage ? options.wrapStorage(storage) : storage,
    payments,
    eventBus,
    now: () => new Date(now).toISOString(),
    auth: {
      verifyRequest: (req) => USERS[req.headers.get('Authorization') ?? ''] ?? null,
    },
    customEffectHandlers: options.customEffectHandlers,
    allowClientPricingContext: true,
  });

  async function req(user: string, method: string, path: string, body?: unknown) {
    const res = await server.app.request(path, {
      method,
      headers: {
        Authorization: user,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      body: (await res.json()) as {
        ok: boolean;
        data?: { session?: CheckoutSession; quote?: { id: string } };
        error?: { code: string; message: string };
      },
    };
  }

  async function createQuotedSession() {
    const quoted = await req('rider', 'POST', '/v1/quotes', {
      productId: 'ride-standard',
      metrics: { fareMinor: 2000 },
    });
    expect(quoted.status).toBe(201);
    const quoteId = quoted.body.data?.quote?.id as string;
    const created = await req('rider', 'POST', '/v1/checkout/sessions', {
      quoteId,
      context: { paymentMethodId: 'pm_card_ok' },
    });
    expect(created.status).toBe(201);
    return created.body.data?.session as CheckoutSession;
  }

  return { server, storage, payments, baseBus, req, createQuotedSession };
}

describe('post-commit event buffering in TransitionRunner', () => {
  it('publishes dispatch.requested only after the session transition is committed to storage', async () => {
    const observedAtPublish: Array<{
      type: string;
      storedState: string | undefined;
      hasPending: boolean;
    }> = [];

    const env = await createRideEnv({
      onPublish: async (event, storage) => {
        if (event.type === 'dispatch.requested' || event.type === 'payment.updated') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          observedAtPublish.push({
            type: event.type,
            storedState: persisted?.currentState,
            hasPending: persisted?.pendingTransition !== undefined,
          });
        }
      },
    });

    const session = await env.createQuotedSession();
    const res = await env.req('rider', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'CONFIRM_RIDE',
      payload: { paymentMethodId: 'pm_card_ok' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data?.session?.currentState).toBe('PreAuthHold');

    const dispatchObservation = observedAtPublish.find((e) => e.type === 'dispatch.requested');
    expect(dispatchObservation).toEqual({
      type: 'dispatch.requested',
      storedState: 'PreAuthHold',
      hasPending: false,
    });

    const paymentObservation = observedAtPublish.find((e) => e.type === 'payment.updated');
    expect(paymentObservation).toEqual({
      type: 'payment.updated',
      storedState: 'PreAuthHold',
      hasPending: false,
    });
  });

  it('does not publish dispatch.requested when a later effect or final CAS write fails', async () => {
    // Case 1: a later effect throws after EMIT_DISPATCH_EVENT already ran
    const envLaterEffectFails = await createRideEnv({
      confirmEffects: [
        { type: 'EMIT_DISPATCH_EVENT', params: { channel: 'drivers' } },
        { type: 'CUSTOM', params: { name: 'always_fail' } },
      ],
      customEffectHandlers: {
        always_fail: () => {
          throw new KinetikError('DOWNSTREAM_FAILED', 'Simulated later effect failure');
        },
      },
    });

    const s1 = await envLaterEffectFails.createQuotedSession();
    const r1 = await envLaterEffectFails.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${s1.id}/events`,
      { event: 'CONFIRM_RIDE', payload: { paymentMethodId: 'pm_card_ok' } },
    );
    expect(r1.status).toBe(400);
    expect(r1.body.error?.code).toBe('DOWNSTREAM_FAILED');
    expect(
      envLaterEffectFails.baseBus
        .getPublishedEvents(TENANT, s1.id)
        .filter((e) => e.type === 'dispatch.requested'),
    ).toHaveLength(0);

    // Case 2: all effects succeed, but the final CAS commit write fails (SessionConflictError)
    const envFinalCasFails = await createRideEnv({
      confirmEffects: [
        { type: 'CREATE_PAYMENT_HOLD' },
        { type: 'EMIT_DISPATCH_EVENT', params: { channel: 'drivers' } },
      ],
      wrapStorage: (inner) =>
        new Proxy(inner, {
          get(target, prop, receiver) {
            if (prop === 'compareAndSaveSession') {
              return async (
                tenantId: string,
                session: CheckoutSession,
                expectedRevision: number | null,
              ) => {
                // Fail ONLY the final commit write to PreAuthHold (where pendingTransition is cleared)
                if (
                  session.currentState === 'PreAuthHold' &&
                  session.pendingTransition === undefined
                ) {
                  return false;
                }
                return target.compareAndSaveSession(tenantId, session, expectedRevision);
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    });

    const s2 = await envFinalCasFails.createQuotedSession();
    const r2 = await envFinalCasFails.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${s2.id}/events`,
      { event: 'CONFIRM_RIDE', payload: { paymentMethodId: 'pm_card_ok' } },
    );
    expect(r2.status).toBe(409);
    expect(r2.body.error?.code).toBe('SESSION_CONFLICT');
    const publishedOnConflict = envFinalCasFails.baseBus.getPublishedEvents(TENANT, s2.id);
    expect(publishedOnConflict.filter((e) => e.type === 'dispatch.requested')).toHaveLength(0);
    expect(publishedOnConflict.filter((e) => e.type === 'payment.updated')).toHaveLength(0);
  });

  it('still publishes payment.updated(requires_action) when a payment pauses for 3-D Secure', async () => {
    const observedRequiresAction: Array<{
      paymentIntentId: unknown;
      status: unknown;
      persistedAwaitingId: string | undefined;
    }> = [];

    const env = await createRideEnv({
      requiresAction: () => true,
      onPublish: async (event, storage) => {
        if (event.type === 'payment.updated' && event.data.status === 'requires_action') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          observedRequiresAction.push({
            paymentIntentId: event.data.paymentIntentId,
            status: event.data.status,
            persistedAwaitingId: persisted?.pendingTransition?.awaitingPayment?.paymentIntentId,
          });
        }
      },
    });

    const session = await env.createQuotedSession();
    const res = await env.req('rider', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'CONFIRM_RIDE',
      payload: { paymentMethodId: 'pm_card_ok' },
    });

    expect(res.status).toBe(402);
    expect(res.body.error?.code).toBe('PAYMENT_ACTION_REQUIRED');
    expect(observedRequiresAction).toHaveLength(1);
    expect(observedRequiresAction[0]?.status).toBe('requires_action');
    expect(observedRequiresAction[0]?.paymentIntentId).toBeTruthy();
    // awaitingPayment MUST already be persisted before requires_action is published
    expect(observedRequiresAction[0]?.persistedAwaitingId).toBe(
      observedRequiresAction[0]?.paymentIntentId,
    );
    // dispatch.requested must NOT have been published while paused
    expect(
      env.baseBus
        .getPublishedEvents(TENANT, session.id)
        .filter((e) => e.type === 'dispatch.requested'),
    ).toHaveLength(0);
  });

  it('buffers events published by CUSTOM handlers until after the final CAS commit', async () => {
    const observedCustomEvents: Array<{
      storedState: string | undefined;
      hasPending: boolean;
    }> = [];

    const env = await createRideEnv({
      confirmEffects: [{ type: 'CUSTOM', params: { name: 'emit_custom_notification' } }],
      customEffectHandlers: {
        emit_custom_notification: async (ctx) => {
          await ctx.eventBus.publish({
            id: ctx.generateId('evt'),
            type: 'notification.sent',
            tenantId: ctx.tenantId,
            sessionId: ctx.session.id,
            timestamp: ctx.timestamp,
            data: { source: 'custom_handler' },
          });
          return { notified: true };
        },
      },
      onPublish: async (event, storage) => {
        if (event.type === 'notification.sent' && event.data.source === 'custom_handler') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          observedCustomEvents.push({
            storedState: persisted?.currentState,
            hasPending: persisted?.pendingTransition !== undefined,
          });
        }
      },
    });

    const session = await env.createQuotedSession();
    const res = await env.req('rider', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'CONFIRM_RIDE',
      payload: { paymentMethodId: 'pm_card_ok' },
    });

    expect(res.status).toBe(200);
    expect(observedCustomEvents).toEqual([{ storedState: 'PreAuthHold', hasPending: false }]);
  });

  it('suppresses multi-intent REFUND_PAYMENT events if onContextProgress CAS checkpoint fails, and flushes after checkpoint/commit succeed', async () => {
    let failCheckpointOnce = true;
    const refundPublishObservations: Array<{
      paymentIntentId: unknown;
      storedState: string | undefined;
      persistedRefundedStatus: string | undefined;
      hasPending: boolean;
    }> = [];

    const env = await createRideEnv({
      onPublish: async (event, storage) => {
        if (event.type === 'payment.updated' && event.data.status === 'refunded') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          const intents = (persisted?.pendingTransition?.outcome.context.paymentIntents ??
            persisted?.context.paymentIntents) as SessionPaymentEntry[] | undefined;
          refundPublishObservations.push({
            paymentIntentId: event.data.paymentIntentId,
            storedState: persisted?.currentState,
            persistedRefundedStatus: intents?.find(
              (entry) => entry.paymentIntentId === event.data.paymentIntentId,
            )?.status,
            hasPending: persisted?.pendingTransition !== undefined,
          });
        }
      },
      wrapStorage: (inner) =>
        new Proxy(inner, {
          get(target, prop, receiver) {
            if (prop === 'compareAndSaveSession') {
              return async (
                tenantId: string,
                session: CheckoutSession,
                expectedRevision: number | null,
              ) => {
                // Fail the onContextProgress CAS checkpoint once during REFUND_RIDE
                if (
                  failCheckpointOnce &&
                  session.pendingTransition?.event === 'REFUND_RIDE' &&
                  session.pendingTransition.outcome.context.__kinetikRefundProgress !== undefined
                ) {
                  failCheckpointOnce = false;
                  return false;
                }
                return target.compareAndSaveSession(tenantId, session, expectedRevision);
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    });

    const session = await env.createQuotedSession();
    const confirmed = await env.req('rider', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'CONFIRM_RIDE',
      payload: { paymentMethodId: 'pm_card_ok' },
    });
    expect(confirmed.status).toBe(200);

    // Trigger capture + shortfall capture so we have 2 captured intents to refund
    const completed = await env.req('admin', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'COMPLETE_RIDE',
      payload: { actualMetrics: { fareMinor: 3500 } },
    });
    expect(completed.status).toBe(200);
    const completedIntents = completed.body.data?.session?.context.paymentIntents as
      | SessionPaymentEntry[]
      | undefined;
    expect(completedIntents).toHaveLength(2);

    // First REFUND_RIDE hits CAS conflict on onContextProgress checkpoint -> no refunded event published!
    const firstRefund = await env.req(
      'admin',
      'POST',
      `/v1/checkout/sessions/${session.id}/events`,
      { event: 'REFUND_RIDE', payload: {} },
    );
    expect(firstRefund.status).toBe(409);
    expect(firstRefund.body.error?.code).toBe('SESSION_CONFLICT');
    expect(refundPublishObservations).toHaveLength(0);

    // Verify clean checkpoint + final commit flush order on a second multi-intent session
    const session2 = await env.createQuotedSession();
    expect(
      (
        await env.req('rider', 'POST', `/v1/checkout/sessions/${session2.id}/events`, {
          event: 'CONFIRM_RIDE',
          payload: { paymentMethodId: 'pm_card_ok' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await env.req('admin', 'POST', `/v1/checkout/sessions/${session2.id}/events`, {
          event: 'COMPLETE_RIDE',
          payload: { actualMetrics: { fareMinor: 3500 } },
        })
      ).status,
    ).toBe(200);

    const secondRefund = await env.req(
      'admin',
      'POST',
      `/v1/checkout/sessions/${session2.id}/events`,
      { event: 'REFUND_RIDE', payload: {} },
    );
    expect(secondRefund.status).toBe(200);
    expect(refundPublishObservations).toHaveLength(2);
    // Intent #1 published right after onContextProgress CAS checkpoint succeeded
    expect(refundPublishObservations[0]?.persistedRefundedStatus).toBe('refunded');
    expect(refundPublishObservations[0]?.hasPending).toBe(true);
    // Intent #2 published only after final committed write succeeded
    expect(refundPublishObservations[1]?.storedState).toBe('Refunded');
    expect(refundPublishObservations[1]?.persistedRefundedStatus).toBe('refunded');
    expect(refundPublishObservations[1]?.hasPending).toBe(false);
  });

  it('publishes payment.updated(failed) strictly after recordFailure persists on failed 3-D Secure confirmation, and suppresses it if recordFailure fails CAS', async () => {
    // Case 1: recordFailure succeeds -> payment.updated(failed) published after rollback is persisted
    const observedFailed: Array<{
      paymentIntentId: unknown;
      status: unknown;
      storedState: string | undefined;
      hasPending: boolean;
    }> = [];

    const env = await createRideEnv({
      requiresAction: () => true,
      onPublish: async (event, storage) => {
        if (event.type === 'payment.updated' && event.data.status === 'failed') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          observedFailed.push({
            paymentIntentId: event.data.paymentIntentId,
            status: event.data.status,
            storedState: persisted?.currentState,
            hasPending: persisted?.pendingTransition !== undefined,
          });
        }
      },
    });

    const session = await env.createQuotedSession();
    const paused = await env.req('rider', 'POST', `/v1/checkout/sessions/${session.id}/events`, {
      event: 'CONFIRM_RIDE',
      payload: { paymentMethodId: 'pm_card_3ds' },
    });
    expect(paused.status).toBe(402);
    expect(paused.body.error?.code).toBe('PAYMENT_ACTION_REQUIRED');

    const storedPaused = await env.storage.getSessionById(TENANT, session.id);
    const intentId = storedPaused?.pendingTransition?.awaitingPayment?.paymentIntentId as string;
    expect(intentId).toBeTruthy();

    env.payments.completeCustomerAction(TENANT, intentId, 'failed');
    const confirmed = await env.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${session.id}/payment/confirm`,
    );
    expect(confirmed.status).toBe(402);
    expect(confirmed.body.error?.code).toBe('PAYMENT_FAILED');
    expect(observedFailed).toEqual([
      {
        paymentIntentId: intentId,
        status: 'failed',
        storedState: 'Quote',
        hasPending: false,
      },
    ]);
    expect(
      env.baseBus
        .getPublishedEvents(TENANT, session.id)
        .filter((e) => e.type === 'dispatch.requested'),
    ).toHaveLength(0);

    // Case 2: recordFailure fails CAS -> payment.updated(failed) is suppressed
    let failRollbackCas = false;
    const envCasFail = await createRideEnv({
      requiresAction: () => true,
      wrapStorage: (inner) =>
        new Proxy(inner, {
          get(target, prop, receiver) {
            if (prop === 'compareAndSaveSession') {
              return async (
                tenantId: string,
                s: CheckoutSession,
                expectedRevision: number | null,
              ) => {
                if (
                  failRollbackCas &&
                  s.currentState === 'Quote' &&
                  s.pendingTransition === undefined
                ) {
                  return false;
                }
                return target.compareAndSaveSession(tenantId, s, expectedRevision);
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    });

    const session2 = await envCasFail.createQuotedSession();
    const paused2 = await envCasFail.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${session2.id}/events`,
      { event: 'CONFIRM_RIDE', payload: { paymentMethodId: 'pm_card_3ds' } },
    );
    expect(paused2.status).toBe(402);
    const storedPaused2 = await envCasFail.storage.getSessionById(TENANT, session2.id);
    const intentId2 = storedPaused2?.pendingTransition?.awaitingPayment?.paymentIntentId as string;
    expect(intentId2).toBeTruthy();

    envCasFail.payments.completeCustomerAction(TENANT, intentId2, 'failed');
    failRollbackCas = true;
    const confirmed2 = await envCasFail.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${session2.id}/payment/confirm`,
    );
    expect(confirmed2.status).toBe(402);
    expect(confirmed2.body.error?.code).toBe('PAYMENT_FAILED');
    expect(
      envCasFail.baseBus
        .getPublishedEvents(TENANT, session2.id)
        .filter((e) => e.type === 'payment.updated' && e.data.status === 'failed'),
    ).toHaveLength(0);

    // Case 3: COLLECT_PAYMENT_SHORTFALL with onFailure: 'record_shortfall' swallows failed 3DS and emits payment.updated(failed) exactly once post-commit
    const observedShortfallFailed: Array<{
      paymentIntentId: unknown;
      storedState: string | undefined;
      hasPending: boolean;
    }> = [];

    const envShortfall = await createRideEnv({
      requiresAction: (input) => input.amountMinor === 1500,
      completeEffects: [
        { type: 'RECALCULATE_FINAL_QUOTE' },
        { type: 'CAPTURE_PAYMENT' },
        { type: 'COLLECT_PAYMENT_SHORTFALL', params: { onFailure: 'record_shortfall' } },
      ],
      onPublish: async (event, storage) => {
        if (event.type === 'payment.updated' && event.data.status === 'failed') {
          const persisted = await storage.getSessionById(event.tenantId, event.sessionId);
          observedShortfallFailed.push({
            paymentIntentId: event.data.paymentIntentId,
            storedState: persisted?.currentState,
            hasPending: persisted?.pendingTransition !== undefined,
          });
        }
      },
    });

    const session3 = await envShortfall.createQuotedSession();
    expect(
      (
        await envShortfall.req('rider', 'POST', `/v1/checkout/sessions/${session3.id}/events`, {
          event: 'CONFIRM_RIDE',
          payload: { paymentMethodId: 'pm_card_ok' },
        })
      ).status,
    ).toBe(200);

    const shortfallPaused = await envShortfall.req(
      'admin',
      'POST',
      `/v1/checkout/sessions/${session3.id}/events`,
      { event: 'COMPLETE_RIDE', payload: { actualMetrics: { fareMinor: 3500 } } },
    );
    expect(shortfallPaused.status).toBe(402);
    const storedShortfall = await envShortfall.storage.getSessionById(TENANT, session3.id);
    const shortfallIntentId = storedShortfall?.pendingTransition?.awaitingPayment
      ?.paymentIntentId as string;
    expect(shortfallIntentId).toBeTruthy();

    envShortfall.payments.completeCustomerAction(TENANT, shortfallIntentId, 'failed');
    const shortfallDone = await envShortfall.req(
      'rider',
      'POST',
      `/v1/checkout/sessions/${session3.id}/payment/confirm`,
    );
    expect(shortfallDone.status).toBe(200);
    expect(shortfallDone.body.data?.session?.currentState).toBe('Completed');
    expect(observedShortfallFailed).toEqual([
      {
        paymentIntentId: shortfallIntentId,
        storedState: 'Completed',
        hasPending: false,
      },
    ]);
  });
});
