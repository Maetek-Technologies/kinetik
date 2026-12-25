import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import { createMetroRideApp } from './app';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
} from './metroride-config';

function formatUsd(minor: number): string {
  return `$${(minor / 100).toFixed(2)}`;
}

async function runDemo() {
  const { kinetik, payments } = await createMetroRideApp({
    now: () => '2026-12-22T18:00:00Z',
  });

  const inProcessFetch: FetchLike = async (input, init) => kinetik.fetch(new Request(input, init));

  const riderClient = createKinetikClient({
    baseUrl: 'http://metroride.local',
    tenantId: METRORIDE_TENANT_ID,
    getAuthToken: () => DEMO_TOKENS.rider,
    fetch: inProcessFetch,
  });

  const driverClient = createKinetikClient({
    baseUrl: 'http://metroride.local',
    tenantId: METRORIDE_TENANT_ID,
    getAuthToken: () => DEMO_TOKENS.driver,
    fetch: inProcessFetch,
  });

  console.log('=== MetroRide Peak-Hour XL Demo ===');

  const { product } = await riderClient.getProduct('metroride-xl');
  console.log(`Loaded product: ${product.name} (${product.archetype})`);

  const { quote } = await riderClient.createQuote({
    productSlug: 'metroride-xl',
    inputs: {
      origin: DOWNTOWN_PICKUP,
      destination: DOWNTOWN_DROPOFF,
      vehicleTier: 'xl',
      passengerCount: 5,
    },
  });

  console.log(`Quote ${quote.id} itemized breakdown:`);
  for (const item of quote.result.lineItems) {
    console.log(`  - [${item.phase}] ${item.label}: ${formatUsd(item.amountMinor)}`);
  }
  console.log(`  Quoted Total: ${formatUsd(quote.result.totalMinor)}`);

  const { session } = await riderClient.createSession({ quoteId: quote.id });
  const receivedEvents: string[] = [];
  const subscription = riderClient.subscribeSession(session.id, {
    onEvent: (event) => {
      receivedEvents.push(event.type);
      console.log(`  [SSE] ${event.type}`);
    },
  });

  await new Promise((r) => setTimeout(r, 15));

  const authStep = await riderClient.dispatchEvent(session.id, {
    event: 'AUTHORIZE_PAYMENT',
    payload: { paymentMethodId: 'pm_demo_apple_pay' },
  });
  console.log(
    `Transition -> ${authStep.toState} (hold: ${formatUsd(
      Number(authStep.session.context.authorizedAmountMinor),
    )})`,
  );

  const matchStep = await driverClient.dispatchEvent(session.id, {
    event: 'OPERATOR_ASSIGNED',
  });
  console.log(`Transition -> ${matchStep.toState} (driver: ${matchStep.session.operatorId})`);

  await driverClient.publishTelemetry(session.id, {
    coordinates: { lat: 37.7752, lng: -122.4185 },
    heading: 60,
    speedKmh: 34,
    etaSeconds: 150,
  });

  const startStep = await driverClient.dispatchEvent(session.id, {
    event: 'TRIP_STARTED',
  });
  console.log(`Transition -> ${startStep.toState}`);

  const endStep = await driverClient.dispatchEvent(session.id, {
    event: 'TRIP_COMPLETED',
    payload: { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 },
  });

  const paymentIntentId = String(endStep.session.context.paymentIntentId);
  const intent = await payments.getPaymentIntent(METRORIDE_TENANT_ID, paymentIntentId);
  const totalCapturedMinor = Number(
    endStep.session.context.capturedAmountMinor ?? intent?.capturedAmountMinor ?? 0,
  );
  const ledger = Array.isArray(endStep.session.context.paymentIntents)
    ? (endStep.session.context.paymentIntents as Array<{
        kind: string;
        capturedAmountMinor: number;
      }>)
    : [];
  const shortfallEntry = ledger.find((entry) => entry.kind === 'shortfall');

  console.log(`Transition -> ${endStep.toState} (status: ${endStep.session.status})`);
  console.log(
    `Final Quote: ${formatUsd(Number(endStep.session.context.finalTotalMinor))} + Tip: ${formatUsd(
      Number(endStep.session.context.tipMinor),
    )} = Captured: ${formatUsd(totalCapturedMinor)}${
      shortfallEntry
        ? ` (hold ${formatUsd(intent?.capturedAmountMinor ?? 0)} + shortfall ${formatUsd(
            shortfallEntry.capturedAmountMinor,
          )})`
        : ''
    }`,
  );

  subscription.close();
  await subscription.done;
  console.log(`Received ${receivedEvents.length} SSE events.`);
}

runDemo().catch((err) => {
  console.error('Demo failed:', err);
  process.exitCode = 1;
});
