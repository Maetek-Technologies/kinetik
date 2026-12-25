import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  KinetikError,
  type KinetikStreamEvent,
  type SweepReport,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { createKinetikServer } from '../src';
import { TENANT, setup } from './harness';

function makeTimedDispatchWorkflow() {
  return validateWorkflow({
    id: 'wf_timed_ride',
    tenantId: TENANT,
    name: 'Timed Ride Dispatch',
    version: 1,
    initialState: 'Quote',
    states: {
      Quote: {
        id: 'Quote',
        label: 'Quote',
        uiStepSchema: { stepType: 'payment_authorization' },
        transitions: [
          {
            event: 'AUTHORIZE',
            target: 'PreAuthHold',
            allowedActors: ['customer'],
            effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
          },
          {
            event: 'CANCEL',
            target: 'Cancelled',
            allowedActors: ['customer', 'system'],
          },
        ],
      },
      PreAuthHold: {
        id: 'PreAuthHold',
        label: 'Awaiting Driver',
        uiStepSchema: { stepType: 'awaiting_assignment' },
        timeout: {
          afterSeconds: 300,
          event: 'DISPATCH_TIMEOUT',
          payload: { cancellationReason: 'no_driver_available' },
        },
        transitions: [
          {
            event: 'DRIVER_ACCEPTED',
            target: 'InProgress',
            allowedActors: ['operator'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
          {
            event: 'DISPATCH_TIMEOUT',
            target: 'Cancelled',
            allowedActors: ['system'],
            effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
          },
        ],
      },
      InProgress: {
        id: 'InProgress',
        label: 'In Progress',
        uiStepSchema: { stepType: 'live_fulfillment' },
        transitions: [
          {
            event: 'COMPLETE',
            target: 'Completed',
            allowedActors: ['operator'],
            effects: [{ type: 'CAPTURE_PAYMENT' }],
          },
        ],
      },
      Completed: {
        id: 'Completed',
        label: 'Completed',
        terminal: true,
        uiStepSchema: { stepType: 'receipt' },
      },
      Cancelled: {
        id: 'Cancelled',
        label: 'Cancelled',
        terminal: true,
        uiStepSchema: { stepType: 'cancelled' },
      },
    },
  });
}

describe('declarative state timeouts and unified kinetik.sweep() engine', () => {
  it('fires due timeout transitions as system and releases payment holds when no driver accepts', async () => {
    const publishedEvents: KinetikStreamEvent[] = [];
    const eventBus = new MemoryEventBusAdapter();
    const t = await setup({
      config: { eventBus },
    });

    await t.storage.saveWorkflow(TENANT, makeTimedDispatchWorkflow());
    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'ride',
        tenantId: TENANT,
        slug: 'ride',
        name: 'Ride',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'default',
        defaultWorkflowId: 'wf_timed_ride',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    const quoted = await t.quote({ productId: 'ride' });
    const created = await t.create({ quoteId: quoted.body.data.quote.id });
    const sessionId = created.body.data.session.id;

    eventBus.subscribe(TENANT, sessionId, (evt) => {
      publishedEvents.push(evt);
    });

    const authorized = await t.send(sessionId, 'AUTHORIZE', { paymentMethodId: 'pm_card_1' });
    expect(authorized.status).toBe(200);
    expect(authorized.body.data.session.currentState).toBe('PreAuthHold');
    expect(authorized.body.data.session.stateEnteredAt).toBe('2026-12-22T08:00:00.000Z');
    expect(authorized.body.data.session.stateTimeoutAt).toBe('2026-12-22T08:05:00.000Z');

    // Before timeout elapses: sweep does nothing
    t.advance(180);
    const earlyReport = await t.server.sweep(TENANT);
    expect(earlyReport.summary.scannedTimeoutCount).toBe(0);
    expect(earlyReport.summary.firedTimeoutCount).toBe(0);
    expect((await t.get(sessionId)).body.data.session.currentState).toBe('PreAuthHold');

    // Advance past 300s timeout
    t.advance(121);
    const report = await t.server.sweep(TENANT);
    expect(report.summary.scannedTimeoutCount).toBe(1);
    expect(report.summary.firedTimeoutCount).toBe(1);
    expect(report.timeouts[0]).toMatchObject({
      sessionId,
      fromState: 'PreAuthHold',
      event: 'DISPATCH_TIMEOUT',
      outcome: 'fired',
      toState: 'Cancelled',
    });

    const after = (await t.get(sessionId)).body.data.session;
    expect(after.currentState).toBe('Cancelled');
    expect(after.status).toBe('completed');
    expect(after.stateTimeoutAt).toBeNull();
    expect(after.context.cancellationReason).toBe('no_driver_available');
    expect(after.context.paymentStatus).toBe('released');

    const lastHistory = after.history.at(-1);
    expect(lastHistory?.actor).toEqual({ id: 'system:timeout', role: 'system' });
    expect(lastHistory?.idempotencyKey).toBe(
      `timeout:${sessionId}:PreAuthHold:2026-12-22T08:00:00.000Z`,
    );

    // Payment hold was released at the payment adapter
    const intents = t.payments.listIntents(TENANT);
    expect(intents).toHaveLength(1);
    expect(intents[0]?.status).toBe('released');

    // Post-commit transition event was published
    const transitionEvent = publishedEvents.find(
      (e) => e.type === 'session.transitioned' && e.data.event === 'DISPATCH_TIMEOUT',
    );
    expect(transitionEvent).toBeDefined();
  });

  it('executes timeout exactly once when two sweepers run concurrently', async () => {
    let releaseCalls = 0;
    const t = await setup({
      wrapPayments: (payments) => {
        const origRelease = payments.releaseHold.bind(payments);
        payments.releaseHold = async (input) => {
          releaseCalls += 1;
          // Yield to let a concurrent sweeper race into CAS
          await new Promise((resolve) => setTimeout(resolve, 15));
          return origRelease(input);
        };
        return payments;
      },
    });

    await t.storage.saveWorkflow(TENANT, makeTimedDispatchWorkflow());
    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'ride',
        tenantId: TENANT,
        slug: 'ride',
        name: 'Ride',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'default',
        defaultWorkflowId: 'wf_timed_ride',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    const quoted = await t.quote({ productId: 'ride' });
    const created = await t.create({ quoteId: quoted.body.data.quote.id });
    const sessionId = created.body.data.session.id;
    expect((await t.send(sessionId, 'AUTHORIZE', { paymentMethodId: 'pm_card_1' })).status).toBe(
      200,
    );

    t.advance(301);

    const [reportA, reportB] = await Promise.all([t.server.sweep(TENANT), t.server.sweep(TENANT)]);

    const totalFired = reportA.summary.firedTimeoutCount + reportB.summary.firedTimeoutCount;
    expect(totalFired).toBe(1);
    expect(reportA.summary.failedTimeoutCount).toBe(0);
    expect(reportB.summary.failedTimeoutCount).toBe(0);
    expect(releaseCalls).toBe(1);

    const after = (await t.get(sessionId)).body.data.session;
    expect(after.currentState).toBe('Cancelled');
    expect(after.stateTimeoutAt).toBeNull();
  });

  it('combines due timeout firing and interrupted payment reconciliation in one sweep()', async () => {
    let failCaptureOnce = true;
    const t = await setup({
      effects: [{ type: 'CAPTURE_PAYMENT' }],
      wrapPayments: (payments) => {
        const origCapture = payments.capture.bind(payments);
        payments.capture = async (input) => {
          const rec = await origCapture(input);
          if (failCaptureOnce) {
            failCaptureOnce = false;
            throw new KinetikError('PAYMENT_INDETERMINATE', 'network blip');
          }
          return rec;
        };
        return payments;
      },
    });

    await t.storage.saveWorkflow(TENANT, makeTimedDispatchWorkflow());
    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'ride',
        tenantId: TENANT,
        slug: 'ride',
        name: 'Ride',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'default',
        defaultWorkflowId: 'wf_timed_ride',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    // Session 1: timed ride waiting for driver
    const qRide = await t.quote({ productId: 'ride' });
    const sRide = (await t.create({ quoteId: qRide.body.data.quote.id })).body.data.session.id;
    expect((await t.send(sRide, 'AUTHORIZE', { paymentMethodId: 'pm_ride' })).status).toBe(200);

    // Session 2: interrupted payment capture leaving a pendingTransition
    const qShoe = await t.quote({ productId: 'default' });
    const sShoe = (await t.create({ quoteId: qShoe.body.data.quote.id })).body.data.session.id;
    expect((await t.send(sShoe, 'PAY', { paymentMethodId: 'pm_shoe' })).status).toBe(503);

    // Advance 305s so timeout is due AND pending lease is expired
    t.advance(305);

    const report = await t.server.sweep(TENANT);
    expect(report.summary.firedTimeoutCount).toBe(1);
    expect(report.summary.reconciledResumedCount).toBe(1);
    expect(report.reconciliation?.summary.resumedCount).toBe(1);

    expect((await t.get(sRide)).body.data.session.currentState).toBe('Cancelled');
    expect((await t.get(sShoe)).body.data.session.currentState).toBe('Paid');
  });

  it('POST /v1/admin/sweep requires admin role and returns SweepReport', async () => {
    const t = await setup();
    await t.storage.saveWorkflow(TENANT, makeTimedDispatchWorkflow());
    await t.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'ride',
        tenantId: TENANT,
        slug: 'ride',
        name: 'Ride',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'default',
        defaultWorkflowId: 'wf_timed_ride',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    const quoted = await t.quote({ productId: 'ride' });
    const sessionId = (await t.create({ quoteId: quoted.body.data.quote.id })).body.data.session.id;
    expect((await t.send(sessionId, 'AUTHORIZE', { paymentMethodId: 'pm_1' })).status).toBe(200);
    t.advance(301);

    // Customer & operator are forbidden
    const custRes = await t.call('alice', 'POST', '/v1/admin/sweep', {});
    expect(custRes.status).toBe(403);
    const opRes = await t.call('driver', 'POST', '/v1/admin/sweep', {});
    expect(opRes.status).toBe(403);

    // Admin dry-run first
    const dryRes = await t.call('admin', 'POST', '/v1/admin/sweep', { dryRun: true });
    expect(dryRes.status).toBe(200);
    const dryReport = (dryRes.body.data as unknown as { report: SweepReport }).report;
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.timeouts[0]?.outcome).toBe('dry_run_would_fire');
    expect(dryReport.summary.firedTimeoutCount).toBe(0);
    expect((await t.get(sessionId)).body.data.session.currentState).toBe('PreAuthHold');

    // Admin live sweep
    const liveRes = await t.call('admin', 'POST', '/v1/admin/sweep', {});
    expect(liveRes.status).toBe(200);
    const liveReport = (liveRes.body.data as unknown as { report: SweepReport }).report;
    expect(liveReport.dryRun).toBe(false);
    expect(liveReport.summary.firedTimeoutCount).toBe(1);
    expect((await t.get(sessionId)).body.data.session.currentState).toBe('Cancelled');
  });

  it('supports startSweeper() and stopSweeper() background timer lifecycle', async () => {
    let now = Date.parse('2026-12-22T08:00:00Z');
    const storage = new MemoryStorageAdapter();
    const payments = new MemoryPaymentAdapter();
    const eventBus = new MemoryEventBusAdapter();

    await storage.saveRuleSet(
      TENANT,
      validateRuleSet({
        id: 'default',
        tenantId: TENANT,
        name: 'default',
        version: 1,
        currency: 'USD',
        roundingMode: 'half_even',
        rules: [
          {
            id: 'r',
            name: 'r',
            phase: 'base_rate',
            priority: 1,
            enabled: true,
            conditions: {},
            actions: [{ type: 'add_fixed', code: 'ITEM', label: 'Item', amountMinor: 1000 }],
          },
        ],
      }),
    );
    await storage.saveWorkflow(TENANT, makeTimedDispatchWorkflow());
    await storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'ride',
        tenantId: TENANT,
        slug: 'ride',
        name: 'Ride',
        archetype: 'on_demand_service',
        baseCurrency: 'USD',
        defaultRuleSetId: 'default',
        defaultWorkflowId: 'wf_timed_ride',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: {
          requiresOperatorMatch: true,
          requiresOriginDestination: false,
          supportsLiveMetering: false,
        },
      }),
    );

    const reports: SweepReport[] = [];
    const server = createKinetikServer({
      storage,
      payments,
      eventBus,
      now: () => new Date(now).toISOString(),
      auth: {
        verifyRequest: () => ({ userId: 'alice', role: 'customer', tenantId: TENANT }),
      },
      sweeper: {
        intervalMs: 25,
        tenantIds: [TENANT],
        onSweepComplete: (report) => reports.push(report),
      },
    });

    const qRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'ride' }),
    });
    const quoteId = ((await qRes.json()) as { data: { quote: { id: string } } }).data.quote.id;
    const cRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId }),
    });
    const sessionId = ((await cRes.json()) as { data: { session: { id: string } } }).data.session
      .id;
    await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'AUTHORIZE', payload: { paymentMethodId: 'pm_1' } }),
    });

    now += 301_000;
    server.startSweeper();
    try {
      await new Promise((resolve) => setTimeout(resolve, 90));
    } finally {
      server.stopSweeper();
    }

    expect(reports.length).toBeGreaterThanOrEqual(1);
    const updated = await storage.getSessionById(TENANT, sessionId);
    expect(updated?.currentState).toBe('Cancelled');
  });
});
