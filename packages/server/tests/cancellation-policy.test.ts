import { MemoryEventBusAdapter } from '@maetek/kinetik-adapter-memory';
import {
  KinetikError,
  type KinetikStreamEvent,
  KinetikValidationError,
  type SessionPaymentEntry,
  SessionPaymentEntrySchema,
  type WorkflowEffect,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { executeEffects } from '../src/services/effect-executor';
import { TENANT, setup } from './harness';

const CARD = { paymentMethodId: 'pm_card_rider' };

interface CancellationSetupOptions {
  baseFareMinor?: number;
  freeWindowSeconds?: number;
  feeMinor?: number;
  noShowFeeMinor?: number;
  noShowWaitSeconds?: number;
  cancelEffects?: WorkflowEffect[];
  noShowEffects?: WorkflowEffect[];
  omitProductPolicy?: boolean;
}

async function setupRideCancellation(options: CancellationSetupOptions = {}) {
  const eventBus = new MemoryEventBusAdapter();
  const publishedEvents: KinetikStreamEvent[] = [];
  eventBus.subscribeTenant(TENANT, (event) => {
    publishedEvents.push(event);
  });

  const t = await setup({
    config: {
      operatorSessionAccess: 'tenant_wide',
      eventBus,
    },
  });

  await t.storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'rs_cancel_ride',
      tenantId: TENANT,
      name: 'Cancel Ride Pricing',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'r_base',
          name: 'Base fare',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [
            {
              type: 'add_fixed',
              code: 'BASE',
              label: 'Base fare',
              amountMinor: options.baseFareMinor ?? 2500,
            },
          ],
        },
      ],
    }),
  );

  await t.storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'prod_cancel_ride',
      tenantId: TENANT,
      slug: 'cancel-ride',
      name: 'Cancel Ride',
      archetype: 'on_demand_service',
      baseCurrency: 'USD',
      defaultRuleSetId: 'rs_cancel_ride',
      defaultWorkflowId: 'wf_cancel_ride',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: {
        requiresOperatorMatch: true,
        requiresOriginDestination: false,
        supportsLiveMetering: false,
        ...(options.omitProductPolicy
          ? {}
          : {
              cancellationPolicy: {
                freeWindowSeconds: options.freeWindowSeconds ?? 120,
                feeMinor: options.feeMinor ?? 500,
                ...(options.noShowFeeMinor !== undefined
                  ? { noShowFeeMinor: options.noShowFeeMinor }
                  : {}),
                ...(options.noShowWaitSeconds !== undefined
                  ? { noShowWaitSeconds: options.noShowWaitSeconds }
                  : {}),
              },
            }),
      },
    }),
  );

  const cancelEffects: WorkflowEffect[] = options.cancelEffects ?? [
    { type: 'APPLY_CANCELLATION_POLICY' },
  ];
  const noShowEffects: WorkflowEffect[] = options.noShowEffects ?? [
    {
      type: 'APPLY_CANCELLATION_POLICY',
      params: { mode: 'no_show' },
    },
  ];

  await t.storage.saveWorkflow(
    TENANT,
    validateWorkflow({
      id: 'wf_cancel_ride',
      tenantId: TENANT,
      name: 'Ride Cancellation Workflow',
      version: 1,
      initialState: 'Requested',
      states: {
        Requested: {
          id: 'Requested',
          label: 'Requested',
          uiStepSchema: { stepType: 'payment_authorization' },
          transitions: [
            {
              event: 'AUTHORIZE_PAYMENT',
              target: 'PreAuthHold',
              allowedActors: ['customer'],
              payloadSchema: {
                type: 'object',
                required: ['paymentMethodId'],
                properties: {
                  paymentMethodId: { type: 'string' },
                },
              },
              effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
            },
          ],
        },
        PreAuthHold: {
          id: 'PreAuthHold',
          label: 'Authorized',
          uiStepSchema: { stepType: 'awaiting_assignment' },
          transitions: [
            {
              event: 'ACCEPT',
              target: 'Arrived',
              allowedActors: ['operator'],
              effects: [{ type: 'ASSIGN_OPERATOR' }],
            },
            {
              event: 'CANCEL',
              target: 'Cancelled',
              allowedActors: ['customer', 'operator', 'admin'],
              payloadSchema: {
                type: 'object',
                properties: {
                  reason: { type: 'string' },
                  clientTimestamp: { type: 'string' },
                },
              },
              effects: cancelEffects,
            },
          ],
        },
        Arrived: {
          id: 'Arrived',
          label: 'Driver Arrived',
          uiStepSchema: { stepType: 'live_fulfillment' },
          transitions: [
            {
              event: 'CANCEL',
              target: 'Cancelled',
              allowedActors: ['customer', 'operator', 'admin'],
              payloadSchema: {
                type: 'object',
                properties: {
                  reason: { type: 'string' },
                  clientTimestamp: { type: 'string' },
                },
              },
              effects: cancelEffects,
            },
            {
              event: 'NO_SHOW',
              target: 'NoShow',
              allowedActors: ['operator', 'admin'],
              payloadSchema: {
                type: 'object',
                properties: {
                  reason: { type: 'string' },
                  clientTimestamp: { type: 'string' },
                },
              },
              effects: noShowEffects,
            },
          ],
        },
        Cancelled: {
          id: 'Cancelled',
          label: 'Cancelled',
          terminal: true,
          uiStepSchema: { stepType: 'cancelled' },
          transitions: [
            {
              event: 'REFUND',
              target: 'Refunded',
              allowedActors: ['admin'],
              effects: [{ type: 'REFUND_PAYMENT' }],
            },
          ],
        },
        NoShow: {
          id: 'NoShow',
          label: 'No Show',
          terminal: true,
          uiStepSchema: { stepType: 'cancelled' },
          transitions: [
            {
              event: 'REFUND',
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
          uiStepSchema: { stepType: 'receipt' },
        },
      },
    }),
  );

  async function createAuthorizedRide() {
    const quoteRes = await t.quote({ productId: 'prod_cancel_ride' });
    expect(quoteRes.status).toBe(201);
    const createRes = await t.create({ quoteId: quoteRes.body.data.quote.id });
    expect(createRes.status).toBe(201);
    const sessionId = createRes.body.data.session.id;

    const authRes = await t.send(sessionId, 'AUTHORIZE_PAYMENT', CARD, 'alice');
    expect(authRes.status).toBe(200);
    publishedEvents.length = 0;
    return sessionId;
  }

  function readLedger(sessionContext: Record<string, unknown>): SessionPaymentEntry[] {
    const raw = sessionContext.paymentIntents;
    expect(Array.isArray(raw)).toBe(true);
    return (raw as unknown[]).map((entry) => SessionPaymentEntrySchema.parse(entry));
  }

  return {
    ...t,
    eventBus,
    publishedEvents,
    createAuthorizedRide,
    readLedger,
  };
}

describe('APPLY_CANCELLATION_POLICY built-in effect', () => {
  it('(a) releases hold and sets cancellationFeeMinor = 0 when cancelled within freeWindowSeconds', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });
    const sessionId = await t.createAuthorizedRide();

    t.advance(120); // Boundary: exactly at freeWindowSeconds is still free
    const cancelRes = await t.send(sessionId, 'CANCEL', {}, 'alice');
    expect(cancelRes.status).toBe(200);

    const session = cancelRes.body.data.session;
    expect(session.currentState).toBe('Cancelled');
    expect(session.context.cancellationFeeMinor).toBe(0);
    expect(session.context.paymentStatus).toBe('released');

    const ledger = t.readLedger(session.context);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.status).toBe('released');
    expect(ledger[0]?.capturedAmountMinor).toBe(0);

    const paymentEvents = t.publishedEvents.filter((evt) => evt.type === 'payment.updated');
    expect(paymentEvents).toHaveLength(1);
    expect(paymentEvents[0]?.data).toMatchObject({
      status: 'released',
      cancellationFeeMinor: 0,
    });
  });

  it('(b) captures feeMinor (capped at authorizedAmountMinor), updates payment ledger & aggregate fields, and emits payment.updated after freeWindowSeconds', async () => {
    const t = await setupRideCancellation({
      baseFareMinor: 350,
      freeWindowSeconds: 120,
      feeMinor: 500,
    });
    const sessionId = await t.createAuthorizedRide();

    t.advance(121);
    const cancelRes = await t.send(sessionId, 'CANCEL', { reason: 'changed_mind' }, 'alice');
    expect(cancelRes.status).toBe(200);

    const session = cancelRes.body.data.session;
    expect(session.currentState).toBe('Cancelled');
    expect(session.context.cancellationFeeMinor).toBe(350);
    expect(session.context.capturedAmountMinor).toBe(350);
    expect(session.context.authorizedAmountMinor).toBe(350);
    expect(session.context.paymentStatus).toBe('captured');

    const ledger = t.readLedger(session.context);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.status).toBe('captured');
    expect(ledger[0]?.authorizedAmountMinor).toBe(350);
    expect(ledger[0]?.capturedAmountMinor).toBe(350);

    const paymentEvents = t.publishedEvents.filter((evt) => evt.type === 'payment.updated');
    expect(paymentEvents).toHaveLength(1);
    expect(paymentEvents[0]?.data).toMatchObject({
      status: 'captured',
      capturedAmountMinor: 350,
      cancellationFeeMinor: 350,
      currency: 'USD',
    });
  });

  it('(b2) rejects cancellationFeeMinor when supplied by clients in payload or initialContext', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });
    const quoteRes = await t.quote({ productId: 'prod_cancel_ride' });
    const badCreate = await t.create({
      quoteId: quoteRes.body.data.quote.id,
      initialContext: { cancellationFeeMinor: 0 },
    });
    expect(badCreate.status).toBe(422);

    const sessionId = await t.createAuthorizedRide();
    t.advance(180);
    const badCancel = await t.send(sessionId, 'CANCEL', { cancellationFeeMinor: 0 }, 'alice');
    expect(badCancel.status).toBe(422);
  });

  it('(c) cancels for free when triggered by operator or admin by default (chargeActors: ["customer"])', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });

    const opSessionId = await t.createAuthorizedRide();
    expect((await t.send(opSessionId, 'ACCEPT', {}, 'driver')).status).toBe(200);
    t.advance(600);
    const opCancel = await t.send(opSessionId, 'CANCEL', {}, 'driver');
    expect(opCancel.status).toBe(200);
    expect(opCancel.body.data.session.context.cancellationFeeMinor).toBe(0);
    expect(opCancel.body.data.session.context.paymentStatus).toBe('released');

    const adminSessionId = await t.createAuthorizedRide();
    t.advance(600);
    const adminCancel = await t.send(adminSessionId, 'CANCEL', {}, 'admin');
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.data.session.context.cancellationFeeMinor).toBe(0);
    expect(adminCancel.body.data.session.context.paymentStatus).toBe('released');
  });

  it('(d) captures noShowFeeMinor (or falls back to feeMinor) in mode: "no_show" even when triggered by operator, and honors noShowWaitSeconds', async () => {
    const tWithNoShow = await setupRideCancellation({
      baseFareMinor: 2500,
      freeWindowSeconds: 120,
      feeMinor: 500,
      noShowFeeMinor: 800,
      noShowWaitSeconds: 300,
    });
    const sessionA = await tWithNoShow.createAuthorizedRide();
    expect((await tWithNoShow.send(sessionA, 'ACCEPT', {}, 'driver')).status).toBe(200);

    // Before wait window elapses -> free release
    tWithNoShow.advance(299);
    const earlyNoShow = await tWithNoShow.send(sessionA, 'NO_SHOW', {}, 'driver');
    expect(earlyNoShow.status).toBe(200);
    expect(earlyNoShow.body.data.session.context.cancellationFeeMinor).toBe(0);
    expect(earlyNoShow.body.data.session.context.paymentStatus).toBe('released');

    // At or after wait window -> charges noShowFeeMinor
    const sessionB = await tWithNoShow.createAuthorizedRide();
    expect((await tWithNoShow.send(sessionB, 'ACCEPT', {}, 'driver')).status).toBe(200);
    tWithNoShow.advance(300);
    tWithNoShow.publishedEvents.length = 0;
    const chargedNoShow = await tWithNoShow.send(sessionB, 'NO_SHOW', {}, 'driver');
    expect(chargedNoShow.status).toBe(200);
    expect(chargedNoShow.body.data.session.context.cancellationFeeMinor).toBe(800);
    expect(chargedNoShow.body.data.session.context.capturedAmountMinor).toBe(800);
    expect(chargedNoShow.body.data.session.context.paymentStatus).toBe('captured');
    expect(tWithNoShow.readLedger(chargedNoShow.body.data.session.context)[0]).toMatchObject({
      status: 'captured',
      capturedAmountMinor: 800,
    });
    expect(
      tWithNoShow.publishedEvents.filter((evt) => evt.type === 'payment.updated')[0]?.data,
    ).toMatchObject({
      status: 'captured',
      capturedAmountMinor: 800,
      cancellationFeeMinor: 800,
    });

    // Fallback to feeMinor when noShowFeeMinor is omitted
    const tFallback = await setupRideCancellation({
      baseFareMinor: 2500,
      freeWindowSeconds: 120,
      feeMinor: 600,
    });
    const sessionC = await tFallback.createAuthorizedRide();
    expect((await tFallback.send(sessionC, 'ACCEPT', {}, 'driver')).status).toBe(200);
    const fallbackNoShow = await tFallback.send(sessionC, 'NO_SHOW', {}, 'driver');
    expect(fallbackNoShow.status).toBe(200);
    expect(fallbackNoShow.body.data.session.context.cancellationFeeMinor).toBe(600);
    expect(fallbackNoShow.body.data.session.context.capturedAmountMinor).toBe(600);
    expect(fallbackNoShow.body.data.session.context.paymentStatus).toBe('captured');
  });

  it('(e) always uses authoritative server timestamp and ignores clientTimestamp', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });
    const sessionId = await t.createAuthorizedRide();

    // Server clock advances past freeWindowSeconds; client claims it cancelled 5 seconds after creation
    t.advance(300);
    const cancelRes = await t.send(
      sessionId,
      'CANCEL',
      { clientTimestamp: '2026-12-22T08:00:05.000Z' },
      'alice',
    );
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.session.context.cancellationFeeMinor).toBe(500);
    expect(cancelRes.body.data.session.context.capturedAmountMinor).toBe(500);
    expect(cancelRes.body.data.session.context.paymentStatus).toBe('captured');
  });

  it('(f) allows a subsequent REFUND_PAYMENT to cleanly refund the captured cancellation fee', async () => {
    const t = await setupRideCancellation({
      baseFareMinor: 2500,
      freeWindowSeconds: 120,
      feeMinor: 500,
    });
    const sessionId = await t.createAuthorizedRide();

    t.advance(180);
    const cancelRes = await t.send(sessionId, 'CANCEL', {}, 'alice');
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.session.context.cancellationFeeMinor).toBe(500);
    expect(cancelRes.body.data.session.context.capturedAmountMinor).toBe(500);

    t.publishedEvents.length = 0;
    const refundRes = await t.send(sessionId, 'REFUND', { reason: 'goodwill' }, 'admin');
    expect(refundRes.status).toBe(200);

    const refundedSession = refundRes.body.data.session;
    expect(refundedSession.currentState).toBe('Refunded');
    expect(refundedSession.context.capturedAmountMinor).toBe(500);
    expect(refundedSession.context.refundedAmountMinor).toBe(500);
    expect(refundedSession.context.paymentStatus).toBe('refunded');

    const ledger = t.readLedger(refundedSession.context);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: 'refunded',
      capturedAmountMinor: 500,
      refundedAmountMinor: 500,
    });

    const refundEvents = t.publishedEvents.filter((evt) => evt.type === 'payment.updated');
    expect(refundEvents).toHaveLength(1);
    expect(refundEvents[0]?.data).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: 500,
    });
  });

  it('supports effect.params overrides for policy fields and chargeActors', async () => {
    const t = await setupRideCancellation({
      omitProductPolicy: true,
      cancelEffects: [
        {
          type: 'APPLY_CANCELLATION_POLICY',
          params: {
            freeWindowSeconds: 60,
            feeMinor: 400,
            chargeActors: ['customer', 'operator'],
          },
        },
      ],
    });
    const sessionId = await t.createAuthorizedRide();
    expect((await t.send(sessionId, 'ACCEPT', {}, 'driver')).status).toBe(200);

    t.advance(61);
    const opCancel = await t.send(sessionId, 'CANCEL', {}, 'driver');
    expect(opCancel.status).toBe(200);
    expect(opCancel.body.data.session.context.cancellationFeeMinor).toBe(400);
    expect(opCancel.body.data.session.context.capturedAmountMinor).toBe(400);
    expect(opCancel.body.data.session.context.paymentStatus).toBe('captured');
  });

  it('skips cleanly and sets cancellationFeeMinor = 0 when no paymentIntentId exists', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_cancel_no_hold',
        tenantId: TENANT,
        name: 'Cancel Without Hold',
        version: 1,
        initialState: 'Requested',
        states: {
          Requested: {
            id: 'Requested',
            label: 'Requested',
            uiStepSchema: { stepType: 'collect_inputs' },
            transitions: [
              {
                event: 'CANCEL',
                target: 'Cancelled',
                allowedActors: ['customer'],
                effects: [{ type: 'APPLY_CANCELLATION_POLICY' }],
              },
            ],
          },
          Cancelled: {
            id: 'Cancelled',
            label: 'Cancelled',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
          },
        },
      }),
    );

    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_cancel_no_hold',
        tenantId: TENANT,
        slug: 'cancel-no-hold',
        name: 'Cancel No Hold',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_cancel_ride',
        defaultWorkflowId: 'wf_cancel_no_hold',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
          cancellationPolicy: {
            freeWindowSeconds: 120,
            feeMinor: 500,
          },
        },
      }),
    );

    const quoteRes = await t.quote({ productId: 'prod_cancel_no_hold' });
    const createRes = await t.create({
      quoteId: quoteRes.body.data.quote.id,
    });
    expect(createRes.status).toBe(201);
    const sessionId = createRes.body.data.session.id;

    t.advance(300);
    t.publishedEvents.length = 0;
    const cancelRes = await t.send(sessionId, 'CANCEL', {}, 'alice');
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.session.context.cancellationFeeMinor).toBe(0);
    expect(t.publishedEvents.filter((evt) => evt.type === 'payment.updated')).toHaveLength(0);
  });

  it('rejects invalid APPLY_CANCELLATION_POLICY params in validateWorkflow and executeEffects', async () => {
    await expect(
      setupRideCancellation({
        cancelEffects: [
          {
            type: 'APPLY_CANCELLATION_POLICY',
            params: { mode: 'invalid_mode' },
          },
        ],
      }),
    ).rejects.toThrow(KinetikValidationError);

    const t = await setupRideCancellation();
    const sessionId = await t.createAuthorizedRide();
    const stored = await t.storage.getSessionById(TENANT, sessionId);
    expect(stored).not.toBeNull();
    if (!stored) {
      return;
    }

    await expect(
      executeEffects({
        tenantId: TENANT,
        session: stored,
        effects: [
          {
            type: 'APPLY_CANCELLATION_POLICY',
            params: { mode: 'invalid_mode' },
          },
        ],
        payload: {},
        actor: { id: 'alice', role: 'customer' },
        timestamp: '2026-12-24T12:01:00.000Z',
        now: () => '2026-12-24T12:01:00.000Z',
        inventoryTtlSeconds: 900,
        storage: t.storage,
        payments: t.payments,
        eventBus: new MemoryEventBusAdapter(),
        generateId: (prefix) => `${prefix}_1`,
      }),
    ).rejects.toMatchObject({
      name: KinetikError.name,
      code: 'INVALID_EFFECT_PARAMS',
    });
  });

  it('uses authoritative server receipt timestamp rather than clientTimestamp for cancellation grace windows', async () => {
    const t = await setupRideCancellation({ freeWindowSeconds: 120, feeMinor: 500 });
    const sessionId = await t.createAuthorizedRide();

    // Advance server clock past the 120s grace window, while sending a clientTimestamp inside it.
    t.advance(180);
    const cancelRes = await t.call('alice', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'CANCEL',
      payload: {},
      clientTimestamp: '2026-12-24T12:00:30.000Z',
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.session.context.cancellationFeeMinor).toBe(500);
    const cancelEntry = cancelRes.body.data.session.history.find(
      (entry) => entry.event === 'CANCEL',
    );
    expect(cancelEntry?.clientTimestamp).toBe('2026-12-24T12:00:30.000Z');
    expect(cancelEntry?.timestamp).not.toBe('2026-12-24T12:00:30.000Z');
  });

  it('rejects early no-show with 422 NO_SHOW_WAIT_NOT_ELAPSED when onEarlyNoShow is "reject", keeping hold intact, and charges after wait window', async () => {
    const t = await setupRideCancellation({
      baseFareMinor: 2500,
      freeWindowSeconds: 120,
      feeMinor: 500,
      noShowFeeMinor: 800,
      noShowWaitSeconds: 300,
      noShowEffects: [
        {
          type: 'APPLY_CANCELLATION_POLICY',
          params: { mode: 'no_show', onEarlyNoShow: 'reject' },
        },
      ],
    });
    const sessionId = await t.createAuthorizedRide();
    const accepted = await t.send(sessionId, 'ACCEPT', {}, 'driver');
    expect(accepted.status).toBe(200);
    const paymentIntentId = accepted.body.data.session.context.paymentIntentId as string;
    expect(paymentIntentId).toBeTruthy();

    t.publishedEvents.length = 0;
    t.advance(299);
    const earlyRes = await t.send(sessionId, 'NO_SHOW', {}, 'driver');
    expect(earlyRes.status).toBe(422);
    expect(earlyRes.body.error.code).toBe('NO_SHOW_WAIT_NOT_ELAPSED');
    expect(earlyRes.body.error.details).toMatchObject({
      elapsedSeconds: 299,
      noShowWaitSeconds: 300,
      remainingSeconds: 1,
    });

    // Session remains in Arrived with no pending transition and payment hold intact
    const stored = await t.storage.getSessionById(TENANT, sessionId);
    expect(stored?.currentState).toBe('Arrived');
    expect(stored?.pendingTransition).toBeUndefined();
    expect(stored?.context.paymentStatus).toBe('authorized');
    expect(stored?.context.cancellationFeeMinor).toBeUndefined();

    const intent = await t.payments.getPaymentIntent(TENANT, paymentIntentId);
    expect(intent?.status).toBe('authorized');
    expect(intent?.capturedAmountMinor).toBe(0);
    expect(t.publishedEvents.filter((evt) => evt.type === 'payment.updated')).toHaveLength(0);

    // Once wait window elapses, NO_SHOW succeeds and charges noShowFeeMinor
    t.advance(1);
    const allowedRes = await t.send(sessionId, 'NO_SHOW', {}, 'driver');
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.body.data.session.currentState).toBe('NoShow');
    expect(allowedRes.body.data.session.context.cancellationFeeMinor).toBe(800);
    expect(allowedRes.body.data.session.context.capturedAmountMinor).toBe(800);
    expect(allowedRes.body.data.session.context.paymentStatus).toBe('captured');
  });

  it('rejects early no-show even when session has no paymentIntentId, and skips cleanly after wait window', async () => {
    const t = await setupRideCancellation({
      freeWindowSeconds: 120,
      feeMinor: 500,
      noShowFeeMinor: 800,
      noShowWaitSeconds: 300,
    });
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_noshow_no_hold',
        tenantId: TENANT,
        name: 'No-Show Without Hold',
        version: 1,
        initialState: 'Arrived',
        states: {
          Arrived: {
            id: 'Arrived',
            label: 'Arrived',
            uiStepSchema: { stepType: 'live_fulfillment' },
            transitions: [
              {
                event: 'NO_SHOW',
                target: 'NoShow',
                allowedActors: ['operator'],
                effects: [
                  {
                    type: 'APPLY_CANCELLATION_POLICY',
                    params: { mode: 'no_show', onEarlyNoShow: 'reject' },
                  },
                ],
              },
            ],
          },
          NoShow: {
            id: 'NoShow',
            label: 'No Show',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
          },
        },
      }),
    );

    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_noshow_no_hold',
        tenantId: TENANT,
        slug: 'noshow-no-hold',
        name: 'No-Show No Hold',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_cancel_ride',
        defaultWorkflowId: 'wf_noshow_no_hold',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
          cancellationPolicy: {
            freeWindowSeconds: 120,
            feeMinor: 500,
            noShowFeeMinor: 800,
            noShowWaitSeconds: 300,
          },
        },
      }),
    );

    const quoteRes = await t.quote({ productId: 'prod_noshow_no_hold' });
    const createRes = await t.create({ quoteId: quoteRes.body.data.quote.id });
    expect(createRes.status).toBe(201);
    const sessionId = createRes.body.data.session.id;

    t.advance(100);
    const earlyRes = await t.send(sessionId, 'NO_SHOW', {}, 'driver');
    expect(earlyRes.status).toBe(422);
    expect(earlyRes.body.error.code).toBe('NO_SHOW_WAIT_NOT_ELAPSED');
    expect(earlyRes.body.error.details).toMatchObject({
      elapsedSeconds: 100,
      noShowWaitSeconds: 300,
      remainingSeconds: 200,
    });
    expect((await t.storage.getSessionById(TENANT, sessionId))?.currentState).toBe('Arrived');

    t.advance(200);
    const afterWaitRes = await t.send(sessionId, 'NO_SHOW', {}, 'driver');
    expect(afterWaitRes.status).toBe(200);
    expect(afterWaitRes.body.data.session.currentState).toBe('NoShow');
    expect(afterWaitRes.body.data.session.context.cancellationFeeMinor).toBe(0);
  });

  it('rejects invalid onEarlyNoShow params in executeEffects', async () => {
    const t = await setupRideCancellation();
    const sessionId = await t.createAuthorizedRide();
    const stored = await t.storage.getSessionById(TENANT, sessionId);
    expect(stored).not.toBeNull();
    if (!stored) {
      return;
    }

    await expect(
      executeEffects({
        tenantId: TENANT,
        session: stored,
        effects: [
          {
            type: 'APPLY_CANCELLATION_POLICY',
            params: { mode: 'no_show', onEarlyNoShow: 'ignore' },
          },
        ],
        payload: {},
        actor: { id: 'driver', role: 'operator' },
        timestamp: '2026-12-24T12:01:00.000Z',
        now: () => '2026-12-24T12:01:00.000Z',
        inventoryTtlSeconds: 900,
        storage: t.storage,
        payments: t.payments,
        eventBus: new MemoryEventBusAdapter(),
        generateId: (prefix) => `${prefix}_1`,
      }),
    ).rejects.toMatchObject({
      name: KinetikError.name,
      code: 'INVALID_EFFECT_PARAMS',
    });
  });

  it('evaluates time-fact guards when listing availableTransitions via GET session', async () => {
    const t = await setupRideCancellation();
    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_timed_avail',
        tenantId: TENANT,
        name: 'Timed Available Transitions',
        version: 1,
        initialState: 'Arrived',
        states: {
          Arrived: {
            id: 'Arrived',
            label: 'Arrived',
            uiStepSchema: { stepType: 'live_fulfillment' },
            transitions: [
              {
                event: 'NO_SHOW',
                target: 'NoShow',
                allowedActors: ['operator'],
                guard: {
                  all: [{ fact: 'timing.elapsedInStateSeconds', operator: 'gte', value: 300 }],
                },
              },
            ],
          },
          NoShow: {
            id: 'NoShow',
            label: 'No Show',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
          },
        },
      }),
    );

    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_timed_avail',
        tenantId: TENANT,
        slug: 'timed-avail',
        name: 'Timed Avail',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_cancel_ride',
        defaultWorkflowId: 'wf_timed_avail',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    const quoteRes = await t.quote({ productId: 'prod_timed_avail' });
    const createRes = await t.create({ quoteId: quoteRes.body.data.quote.id });
    expect(createRes.status).toBe(201);
    const sessionId = createRes.body.data.session.id;

    t.advance(299);
    const earlyGet = await t.call('driver', 'GET', `/v1/checkout/sessions/${sessionId}`);
    expect(earlyGet.status).toBe(200);
    expect(
      (earlyGet.body.data as unknown as { availableTransitions: { event: string }[] })
        .availableTransitions,
    ).toEqual([]);

    t.advance(1);
    const readyGet = await t.call('driver', 'GET', `/v1/checkout/sessions/${sessionId}`);
    expect(readyGet.status).toBe(200);
    expect(
      (
        readyGet.body.data as unknown as { availableTransitions: { event: string }[] }
      ).availableTransitions.map((tr) => tr.event),
    ).toEqual(['NO_SHOW']);
  });
});
