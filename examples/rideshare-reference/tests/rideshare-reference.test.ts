import { type FetchLike, createKinetixClient } from '@kinetix/client';
import { describe, expect, it } from 'vitest';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '../src/index';

describe('MetroRide reference app', () => {
  it('completes both Standard off-peak and XL peak-hour two-sided flows via @kinetix/client', async () => {
    const { kinetix, payments } = await createMetroRideApp({
      now: () => '2026-12-22T18:00:00Z',
    });

    const inProcessFetch: FetchLike = async (input, init) =>
      kinetix.fetch(new Request(input, init));

    const rider = createKinetixClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver = createKinetixClient({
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
      metrics: { distanceMiles: 4, durationMinutes: 12 },
      environment: { hourOfDay: 18, geofences: { downtown: METRORIDE_GEOFENCE } },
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
    const stdQuote = await rider.createQuote({
      productSlug: 'metroride-standard',
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: 'standard',
        passengerCount: 2,
      },
      metrics: { distanceMiles: 4, durationMinutes: 12 },
      environment: { hourOfDay: 14, geofences: { downtown: METRORIDE_GEOFENCE } },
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
