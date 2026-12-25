import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import { describe, expect, it } from 'vitest';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
  metrorideDemoCustomer,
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
    await rider.dispatchEvent(xlSession.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: 'pm_xl_card' },
    });
    await driver.dispatchEvent(xlSession.id, {
      event: 'OPERATOR_ASSIGNED',
      payload: { operatorId: 'drv_42' },
    });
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
});
