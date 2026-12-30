import { MemoryPaymentAdapter } from '@maetek/kinetik-adapter-memory';
import { type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import { describe, expect, it } from 'vitest';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '../src/index';

/*
 * Locks what a MetroRide trip charges, stores, reports and sends to the payment provider. A change
 * that is not about rides must leave the snapshot alone; do not update it to make a build pass.
 */

const START = Date.parse('2026-12-22T18:00:00Z');

/** Replaces generated IDs by numbered ones, in order of first appearance. */
function createNormalizer() {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  const uuid = '[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}';
  const generated = new RegExp(`(?:([a-z][a-z_]*)_)?${uuid}`, 'g');
  return (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value).replace(generated, (id, prefix: string | undefined) => {
        let name = names.get(id);
        if (!name) {
          const kind = prefix ?? 'uuid';
          const count = (counts.get(kind) ?? 0) + 1;
          counts.set(kind, count);
          name = `<${kind}:${count}>`;
          names.set(id, name);
        }
        return name;
      }),
    );
}

async function createRideWorld() {
  let nowMs = START;
  const now = () => new Date(nowMs).toISOString();
  const payments = new MemoryPaymentAdapter({ now });
  const { kinetik, storage, eventBus } = await createMetroRideApp({ now, payments });
  const clientFor = (token: string): KinetikClient =>
    createKinetikClient({
      baseUrl: 'http://metroride.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => token,
      fetch: async (input, init) => kinetik.fetch(new Request(input, init)),
    });
  const rider = clientFor(DEMO_TOKENS.rider);
  const driver = clientFor(DEMO_TOKENS.driver);
  const admin = clientFor(DEMO_TOKENS.admin);

  const events: unknown[] = [];
  /** Session IDs in creation order. Listing order varies when timestamps tie. */
  const sessionIds: string[] = [];

  const advance = (seconds: number) => {
    nowMs += seconds * 1000;
  };
  const bookRide = async (tier: 'standard' | 'xl') => {
    const { quote } = await rider.createQuote({
      productSlug: `metroride-${tier}`,
      inputs: {
        origin: DOWNTOWN_PICKUP,
        destination: DOWNTOWN_DROPOFF,
        vehicleTier: tier,
        passengerCount: 2,
      },
    });
    const { session } = await rider.createSession({ quoteId: quote.id });
    sessionIds.push(session.id);
    eventBus.subscribe(METRORIDE_TENANT_ID, session.id, (event) => {
      events.push(event);
    });
    advance(10);
    await rider.dispatchEvent(session.id, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId: `pm_ride_${sessionIds.length}` },
    });
    return session.id;
  };
  const drive = async (id: string, trip: Record<string, number>) => {
    advance(60);
    await driver.dispatchEvent(id, { event: 'OPERATOR_ASSIGNED' });
    advance(120);
    await driver.dispatchEvent(id, { event: 'TRIP_STARTED' });
    advance(900);
    await driver.dispatchEvent(id, { event: 'TRIP_COMPLETED', payload: trip });
  };
  const refund = async (id: string, payload: Record<string, unknown>) => {
    advance(60);
    await admin.dispatchEvent(id, { event: 'REFUND', payload });
  };

  /** Everything a ride leaves behind, with stable IDs. */
  const capture = async () => {
    const sessions = [];
    for (const id of sessionIds) {
      sessions.push(await storage.getSessionById(METRORIDE_TENANT_ID, id));
    }
    return createNormalizer()({
      sessions,
      paymentLog: payments.getOperationLog(),
      intents: payments.listIntents(METRORIDE_TENANT_ID),
      events,
      report: await admin.admin.getSessionReport({ groupBy: 'state' }),
      reconciliation: await kinetik.reconcile(METRORIDE_TENANT_ID, { dryRun: true }),
    });
  };
  return { kinetik, rider, driver, advance, bookRide, drive, refund, capture };
}

describe('MetroRide payment golden snapshot', () => {
  it('captures a trip that stays under the hold', async () => {
    const world = await createRideWorld();
    const id = await world.bookRide('standard');
    await world.drive(id, { actualDistanceMiles: 4, actualDurationMinutes: 12 });
    expect(await world.capture()).toMatchSnapshot();
  });

  it('collects a trip over the hold with shortfall and tip', async () => {
    const world = await createRideWorld();
    const id = await world.bookRide('xl');
    await world.drive(id, { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 });
    expect(await world.capture()).toMatchSnapshot();
  });

  it('refunds part of a trip across both charges', async () => {
    const world = await createRideWorld();
    const id = await world.bookRide('xl');
    await world.drive(id, { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 });
    await world.refund(id, { refundAmountMinor: 1000, reason: 'late pickup' });
    expect(await world.capture()).toMatchSnapshot();
  });

  it('releases the hold when the rider cancels inside the free window', async () => {
    const world = await createRideWorld();
    const id = await world.bookRide('standard');
    world.advance(30);
    await world.driver.dispatchEvent(id, { event: 'OPERATOR_ASSIGNED' });
    world.advance(30);
    await world.rider.dispatchEvent(id, { event: 'CANCEL' });
    expect(await world.capture()).toMatchSnapshot();
  });

  it('charges the fee when the rider cancels late', async () => {
    const world = await createRideWorld();
    const id = await world.bookRide('standard');
    world.advance(60);
    await world.driver.dispatchEvent(id, { event: 'OPERATOR_ASSIGNED' });
    world.advance(200);
    await world.rider.dispatchEvent(id, { event: 'CANCEL' });
    expect(await world.capture()).toMatchSnapshot();
  });

  it('releases the hold when no driver accepts in time', async () => {
    const world = await createRideWorld();
    await world.bookRide('standard');
    world.advance(301);
    await world.kinetik.sweep(METRORIDE_TENANT_ID);
    expect(await world.capture()).toMatchSnapshot();
  });
});
