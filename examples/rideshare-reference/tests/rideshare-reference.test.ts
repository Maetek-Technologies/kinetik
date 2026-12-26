import {
  type FetchLike,
  type KinetikClientError,
  createKinetikClient,
} from '@maetek/kinetik-client';
import {
  type SessionPaymentEntry,
  createCheckoutSession,
  transitionSession,
} from '@maetek/kinetik-core';
import { createStaticTokenVerifier } from '@maetek/kinetik-server';
import { describe, expect, it } from 'vitest';
import {
  DEMO_DRIVER_ID,
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
  metrorideDemoCustomer,
  metrorideStandardProduct,
  metrorideWorkflow,
} from '../src/index';

describe('MetroRide reference app', () => {
  it('completes both Standard off-peak and XL peak-hour two-sided flows via @maetek/kinetik-client', async () => {
    expect(metrorideDemoCustomer.paymentCustomers).toEqual({});
    let now = '2026-12-22T18:00:00Z';
    const { kinetik, payments } = await createMetroRideApp({
      now: () => now,
    });

    const inProcessFetch: FetchLike = async (input, init) =>
      kinetik.fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });

    // XL peak-hour quote: base 550 + 4*260 (1040) + 12*50 (600) = 2190
    // 1.35x surge -> 2956; fees: 225 + round(2956*0.08=236.48->236) = 461; total = 3417
    const xlQuote = await rider.createQuote({
      productSlug: 'metroride-xl',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'xl',
        passengerCount: 5,
      },
    });
    expect(xlQuote.quote.result.totalMinor).toBe(3417);

    const { session: xlSession } = await rider.createSession({ quoteId: xlQuote.quote.id });
    const xlHeld = await rider.dispatchEvent(xlSession.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_xl_card' },
    });
    expect(xlHeld.session.stateTimeoutAt).toBe('2026-12-22T18:05:00.000Z');

    // Driver self-claims via ASSIGN_OPERATOR with no payload required
    const assigned = await driver.dispatchEvent(xlSession.id, {
      event: 'OPERATOR_ASSIGNED',
    });
    expect(assigned.session.operatorId).toBe(DEMO_DRIVER_ID);
    expect(assigned.session.context.operatorId).toBe(DEMO_DRIVER_ID);
    expect(assigned.session.stateTimeoutAt).toBeNull();

    await driver.dispatchEvent(xlSession.id, { event: 'TRIP_STARTED' });
    const xlDone = await driver.dispatchEvent(xlSession.id, {
      event: 'TRIP_COMPLETED',
      payload: { actualDistanceMiles: 4, actualDurationMinutes: 12, tipMinor: 500 },
    });
    expect(xlDone.toState).toBe('FinalCaptureAndTip');
    expect(xlDone.session.context.finalChargeMinor).toBe(3917);

    const xlIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(xlDone.session.context.paymentIntentId),
    );
    expect(xlIntent?.status).toBe('captured');
    expect(xlIntent?.capturedAmountMinor).toBe(3917);

    // Standard off-peak quote: base 350 + 4*175 (700) + 12*35 (420) = 1470
    // fees: 225 + round(1470*0.08=117.6->118) = 343; total = 1813
    now = '2026-12-22T14:00:00Z';
    const stdQuote = await rider.createQuote({
      productSlug: 'metroride-standard',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 2,
      },
    });
    expect(stdQuote.quote.result.totalMinor).toBe(1813);

    const { session: stdSession } = await rider.createSession({ quoteId: stdQuote.quote.id });
    await rider.dispatchEvent(stdSession.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_std_card' },
    });
    const cancelled = await rider.dispatchEvent(stdSession.id, { event: 'CANCEL' });
    expect(cancelled.toState).toBe('Cancelled');
    const stdIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(cancelled.session.context.paymentIntentId),
    );
    expect(stdIntent?.status).toBe('released');
  });

  it('collects payment shortfall when a detour exceeds the 20% hold and refunds across both intents', async () => {
    const now = '2026-12-22T18:00:00Z';
    const { kinetik, payments } = await createMetroRideApp({ now: () => now });
    const inProcessFetch: FetchLike = async (input, init) =>
      kinetik.fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });
    const admin = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.admin,
      fetch: inProcessFetch,
    });

    // XL peak-hour quote = 3417 -> 20% hold = ceil(3417 * 1.2) = 4101 ($41.01)
    const { quote } = await rider.createQuote({
      productSlug: 'metroride-xl',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'xl',
        passengerCount: 5,
      },
    });
    const { session } = await rider.createSession({ quoteId: quote.id });
    const held = await rider.dispatchEvent(session.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_detour_card' },
    });
    expect(held.session.context.authorizedAmountMinor).toBe(4101);

    await driver.dispatchEvent(session.id, { event: 'OPERATOR_ASSIGNED' });
    await driver.dispatchEvent(session.id, { event: 'TRIP_STARTED' });

    // Longer metered trip: 5.5 mi, 16 min, $5.00 tip -> finalTotal 4278 + 500 = 4778 ($47.78)
    // Exceeds $41.01 hold by $6.77 (677 minor) -> COLLECT_PAYMENT_SHORTFALL charges second intent
    const completed = await driver.dispatchEvent(session.id, {
      event: 'TRIP_COMPLETED',
      payload: { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 },
    });
    expect(completed.toState).toBe('FinalCaptureAndTip');
    expect(completed.session.status).toBe('completed');
    expect(completed.session.context.finalChargeMinor).toBe(4778);
    expect(completed.session.context.capturedAmountMinor).toBe(4778);
    expect(completed.session.context.paymentShortfallMinor).toBe(0);

    const ledger = completed.session.context.paymentIntents as SessionPaymentEntry[];
    expect(ledger).toHaveLength(2);
    expect(ledger[0]).toMatchObject({
      kind: 'hold',
      status: 'captured',
      authorizedAmountMinor: 4101,
      capturedAmountMinor: 4101,
    });
    expect(ledger[1]).toMatchObject({
      kind: 'shortfall',
      status: 'captured',
      capturedAmountMinor: 677,
    });

    // Terminal-to-terminal REFUND from FinalCaptureAndTip -> Refunded refunds across both intents
    const refunded = await admin.dispatchEvent(session.id, {
      event: 'REFUND',
      payload: { reason: 'customer_goodwill' },
    });
    expect(refunded.toState).toBe('Refunded');
    expect(refunded.session.status).toBe('completed');
    expect(refunded.session.context.paymentStatus).toBe('refunded');
    expect(refunded.session.context.refundedAmountMinor).toBe(4778);

    const primaryEntry = ledger[0];
    const shortfallEntry = ledger[1];
    expect(primaryEntry).toBeDefined();
    expect(shortfallEntry).toBeDefined();
    const primaryIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(primaryEntry?.paymentIntentId),
    );
    const shortfallIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(shortfallEntry?.paymentIntentId),
    );
    expect(primaryIntent?.status).toBe('refunded');
    expect(primaryIntent?.refundedAmountMinor).toBe(4101);
    expect(shortfallIntent?.status).toBe('refunded');
    expect(shortfallIntent?.refundedAmountMinor).toBe(677);
  });

  it('auto-expires unclaimed PreAuthHold rides after 300s via kinetik.sweep() and enforces assigned-driver guards', async () => {
    let now = '2026-12-22T18:00:00Z';
    const otherDriverVerifier = createStaticTokenVerifier({
      provider: 'demo-extra',
      tokens: {
        metroride_driver_99: {
          tenantId: METRORIDE_TENANT_ID,
          role: 'operator',
          subject: 'drv_99',
        },
      },
    });
    const { kinetik, payments } = await createMetroRideApp({
      now: () => now,
      extraAuthProviders: [otherDriverVerifier],
    });
    const inProcessFetch: FetchLike = async (input, init) =>
      kinetik.fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver42 = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });
    const driver99 = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => 'metroride_driver_99',
      fetch: inProcessFetch,
    });

    // 1. Declarative 300s PreAuthHold timeout fired by kinetik.sweep()
    const { quote: q1 } = await rider.createQuote({
      productSlug: 'metroride-standard',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 1,
      },
    });
    const { session: timedOutSession } = await rider.createSession({ quoteId: q1.id });
    const held = await rider.dispatchEvent(timedOutSession.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_timeout_card' },
    });
    const holdIntentId = String(held.session.context.paymentIntentId);

    // Before 300s: sweep does not cancel
    now = '2026-12-22T18:04:00Z';
    const earlySweep = await kinetik.sweep(METRORIDE_TENANT_ID);
    expect(earlySweep.summary.firedTimeoutCount).toBe(0);

    // Past 300s: sweep fires DISPATCH_TIMEOUT, releases hold, and moves to Cancelled
    now = '2026-12-22T18:05:01Z';
    const dueSweep = await kinetik.sweep(METRORIDE_TENANT_ID);
    expect(dueSweep.summary.firedTimeoutCount).toBe(1);
    const expiredView = await rider.getSession(timedOutSession.id);
    expect(expiredView.session.currentState).toBe('Cancelled');
    expect(expiredView.session.context.cancellationReason).toBe('no_driver_available');
    expect((await payments.getPaymentIntent(METRORIDE_TENANT_ID, holdIntentId))?.status).toBe(
      'released',
    );

    // 2. Assigned-driver isolation (server 404 under assigned_only + pure core valueFromFact guard)
    const { quote: q2 } = await rider.createQuote({
      productSlug: 'metroride-standard',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 2,
      },
    });
    const { session: activeRide } = await rider.createSession({ quoteId: q2.id });
    await rider.dispatchEvent(activeRide.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_guard_card' },
    });

    // Self-claim ignores any spoofed operatorId in payload and binds actor.id ('drv_42')
    const claimed = await driver42.dispatchEvent(activeRide.id, {
      event: 'OPERATOR_ASSIGNED',
      payload: { operatorId: 'drv_spoofed' },
    });
    expect(claimed.session.operatorId).toBe(DEMO_DRIVER_ID);

    // Unassigned driver99 is isolated from drv_42's ride on the server (404 SESSION_NOT_FOUND)
    await expect(
      driver99.dispatchEvent(activeRide.id, { event: 'TRIP_STARTED' }),
    ).rejects.toMatchObject({
      name: 'KinetikClientError',
      status: 404,
    } satisfies Partial<KinetikClientError>);

    // Pure core WorkflowEngine also blocks a different operator via valueFromFact guard on TRIP_STARTED & TRIP_COMPLETED
    const { session: pureInit } = createCheckoutSession(metrorideWorkflow, {
      id: 'sess_guard_unit',
      productId: metrorideStandardProduct.id,
      timestamp: now,
    });
    const pureHeld = transitionSession(metrorideWorkflow, pureInit, {
      event: 'AUTHORIZE_PAYMENT',
      actor: { id: 'usr_rider_1', role: 'customer' },
      payload: { paymentMethodId: 'pm_1' },
      timestamp: now,
    });
    const pureMatched = {
      ...transitionSession(metrorideWorkflow, pureHeld.session, {
        event: 'OPERATOR_ASSIGNED',
        actor: { id: 'drv_42', role: 'operator' },
        timestamp: now,
      }).session,
      operatorId: 'drv_42',
    };
    expect(() =>
      transitionSession(metrorideWorkflow, pureMatched, {
        event: 'TRIP_STARTED',
        actor: { id: 'drv_99', role: 'operator' },
        timestamp: now,
      }),
    ).toThrow(/Guard condition failed/);

    const pureStarted = transitionSession(metrorideWorkflow, pureMatched, {
      event: 'TRIP_STARTED',
      actor: { id: 'drv_42', role: 'operator' },
      timestamp: now,
    }).session;
    expect(() =>
      transitionSession(metrorideWorkflow, pureStarted, {
        event: 'TRIP_COMPLETED',
        actor: { id: 'drv_99', role: 'operator' },
        payload: { actualDistanceMiles: 4, actualDurationMinutes: 12 },
        timestamp: now,
      }),
    ).toThrow(/Guard condition failed/);
  });

  it('supports OPERATOR_UNASSIGNED back to PreAuthHold and enforces maxActiveSessionsPerOperator: 1 by default', async () => {
    const now = '2026-12-22T18:00:00Z';
    const otherDriverVerifier = createStaticTokenVerifier({
      provider: 'demo-extra',
      tokens: {
        metroride_driver_99: {
          tenantId: METRORIDE_TENANT_ID,
          role: 'operator',
          subject: 'drv_99',
        },
      },
    });
    const { kinetik } = await createMetroRideApp({
      now: () => now,
      extraAuthProviders: [otherDriverVerifier],
    });
    const inProcessFetch: FetchLike = async (input, init) =>
      kinetik.fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver42 = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });
    const driver99 = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => 'metroride_driver_99',
      fetch: inProcessFetch,
    });
    const admin = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.admin,
      fetch: inProcessFetch,
    });

    const createHeldRide = async (pmId: string) => {
      const { quote } = await rider.createQuote({
        productSlug: 'metroride-standard',
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 1,
        },
      });
      const { session } = await rider.createSession({ quoteId: quote.id });
      await rider.dispatchEvent(session.id, {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: pmId },
      });
      return session.id;
    };

    const ride1Id = await createHeldRide('pm_ride_1');
    const ride2Id = await createHeldRide('pm_ride_2');

    // Driver 42 claims ride 1
    const claimed1 = await driver42.dispatchEvent(ride1Id, { event: 'OPERATOR_ASSIGNED' });
    expect(claimed1.toState).toBe('DispatchMatch');
    expect(claimed1.session.operatorId).toBe(DEMO_DRIVER_ID);

    // Default maxActiveSessionsPerOperator: 1 rejects second concurrent claim by driver 42 with 409 OPERATOR_AT_CAPACITY
    await expect(
      driver42.dispatchEvent(ride2Id, { event: 'OPERATOR_ASSIGNED' }),
    ).rejects.toMatchObject({
      name: 'KinetikClientError',
      status: 409,
      code: 'OPERATOR_AT_CAPACITY',
    } satisfies Partial<KinetikClientError>);

    // Wrong driver (drv_99) cannot unassign drv_42's ride on server (404) or in pure workflow engine (guard failure)
    await expect(
      driver99.dispatchEvent(ride1Id, { event: 'OPERATOR_UNASSIGNED' }),
    ).rejects.toMatchObject({
      name: 'KinetikClientError',
      status: 404,
    } satisfies Partial<KinetikClientError>);
    expect(() =>
      transitionSession(metrorideWorkflow, claimed1.session, {
        event: 'OPERATOR_UNASSIGNED',
        actor: { id: 'drv_99', role: 'operator' },
        timestamp: now,
      }),
    ).toThrow(/Guard condition failed/);

    // Assigned driver 42 releases ride 1 via OPERATOR_UNASSIGNED -> back to PreAuthHold
    const unassigned = await driver42.dispatchEvent(ride1Id, { event: 'OPERATOR_UNASSIGNED' });
    expect(unassigned.toState).toBe('PreAuthHold');
    expect(unassigned.session.operatorId).toBeUndefined();
    expect(unassigned.session.context.operatorId).toBeUndefined();
    expect(unassigned.session.stateTimeoutAt).toBe('2026-12-22T18:05:00.000Z');

    // Driver 99 can now claim ride 1, and Driver 42 is free to claim ride 2
    const claimed1By99 = await driver99.dispatchEvent(ride1Id, { event: 'OPERATOR_ASSIGNED' });
    expect(claimed1By99.session.operatorId).toBe('drv_99');

    const claimed2By42 = await driver42.dispatchEvent(ride2Id, { event: 'OPERATOR_ASSIGNED' });
    expect(claimed2By42.session.operatorId).toBe(DEMO_DRIVER_ID);

    // Admin can also unassign a matched ride
    const adminUnassigned = await admin.dispatchEvent(ride1Id, { event: 'OPERATOR_UNASSIGNED' });
    expect(adminUnassigned.toState).toBe('PreAuthHold');
    expect(adminUnassigned.session.operatorId).toBeUndefined();
  });

  it('allows configuring a higher maxActiveSessionsPerOperator on createMetroRideApp', async () => {
    const { kinetik } = await createMetroRideApp({
      now: () => '2026-12-22T18:00:00Z',
      maxActiveSessionsPerOperator: 2,
    });
    const inProcessFetch: FetchLike = async (input, init) =>
      kinetik.fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver = createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });

    const claimNewRide = async (pmId: string) => {
      const { quote } = await rider.createQuote({
        productSlug: 'metroride-standard',
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 1,
        },
      });
      const { session } = await rider.createSession({ quoteId: quote.id });
      await rider.dispatchEvent(session.id, {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: pmId },
      });
      return driver.dispatchEvent(session.id, { event: 'OPERATOR_ASSIGNED' });
    };

    const first = await claimNewRide('pm_multi_1');
    const second = await claimNewRide('pm_multi_2');
    expect(first.session.operatorId).toBe(DEMO_DRIVER_ID);
    expect(second.session.operatorId).toBe(DEMO_DRIVER_ID);
  });
});
