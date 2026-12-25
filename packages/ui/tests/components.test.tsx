import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutWorkflow, OnDemandService, QuoteResult, RuleSet } from '@maetek/kinetik-core';
import { KinetikProvider } from '@maetek/kinetik-react';
import { createKinetikServer } from '@maetek/kinetik-server';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CheckoutOrchestrator,
  DynamicProductConfigurator,
  QuoteReceiptCard,
  formatMinorUnits,
} from '../src/index';

afterEach(() => {
  cleanup();
});

const rideProduct: OnDemandService = {
  id: 'prod_ride',
  tenantId: 'tnt_ui',
  slug: 'metroride-standard',
  name: 'MetroRide Standard',
  version: 1,
  description: 'City rides for up to 4 passengers.',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultRuleSetId: 'rs_ride',
  defaultWorkflowId: 'wf_ride',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['origin', 'destination', 'vehicleTier', 'passengerCount'],
    properties: {
      origin: {
        type: 'object',
        format: 'coordinates',
        title: 'Pickup',
        'x-kinetik-widget': 'map_pin',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
        required: ['lat', 'lng'],
      },
      destination: {
        type: 'object',
        format: 'coordinates',
        title: 'Dropoff',
        'x-kinetik-widget': 'map_pin',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
        required: ['lat', 'lng'],
      },
      vehicleTier: {
        type: 'string',
        enum: ['standard', 'xl'],
        title: 'Vehicle Tier',
        'x-kinetik-widget': 'tier_select',
      },
      passengerCount: {
        type: 'integer',
        minimum: 1,
        maximum: 4,
        title: 'Passengers',
        'x-kinetik-widget': 'stepper',
      },
    },
  },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
    serviceTiers: [
      { code: 'standard', label: 'Standard', capacity: 4 },
      { code: 'xl', label: 'XL', capacity: 6 },
    ],
  },
};

const rideRuleSet: RuleSet = {
  id: 'rs_ride',
  tenantId: 'tnt_ui',
  name: 'Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base',
      name: 'Base',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: {},
      actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base fare', amountMinor: 2368 }],
    },
  ],
};

const rideWorkflow: CheckoutWorkflow = {
  id: 'wf_ride',
  tenantId: 'tnt_ui',
  name: 'Ride Flow',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Quote',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Confirm Ride' },
      transitions: [
        {
          event: 'AUTHORIZE_PAYMENT',
          target: 'PreAuthHold',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
        },
      ],
    },
    PreAuthHold: {
      id: 'PreAuthHold',
      label: 'Matching Driver',
      terminal: false,
      uiStepSchema: { stepType: 'awaiting_assignment', title: 'Finding a driver' },
      transitions: [
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'cancelled', title: 'Ride cancelled' },
      transitions: [],
    },
  },
};

async function createCheckout(requiresAction = false) {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    now: () => '2026-12-22T08:00:00Z',
    requiresAction: () => requiresAction,
  });
  const eventBus = new MemoryEventBusAdapter();
  await storage.saveProduct('tnt_ui', rideProduct);
  await storage.saveRuleSet('tnt_ui', rideRuleSet);
  await storage.saveWorkflow('tnt_ui', rideWorkflow);

  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => '2026-12-22T08:00:00Z',
    auth: { verifyRequest: () => ({ userId: 'u_1', role: 'customer', tenantId: 'tnt_ui' }) },
  });
  // Bridge cross-realm jsdom AbortSignal vs. Node undici RequestInit.
  const serverFetch: FetchLike = async (input, init) => {
    const { signal: _signal, ...rest } = init ?? {};
    return server.fetch(new Request(input, rest));
  };
  const client = createKinetikClient({
    baseUrl: 'http://kinetik.local',
    tenantId: 'tnt_ui',
    fetch: serverFetch,
  });

  const { quote } = await client.createQuote({
    productSlug: 'metroride-standard',
    inputs: {
      origin: { lat: 37.7749, lng: -122.4194 },
      destination: { lat: 37.7897, lng: -122.4014 },
      vehicleTier: 'standard',
      passengerCount: 2,
    },
  });
  const { session } = await client.createSession({ quoteId: quote.id });
  return { client, session, payments };
}

describe('@maetek/kinetik-ui components', () => {
  it('formats standard and zero-decimal currencies properly', () => {
    expect(formatMinorUnits(2368, 'USD')).toBe('$23.68');
    expect(formatMinorUnits(1500, 'JPY')).toBe('¥1,500');
  });

  it('renders DynamicProductConfigurator, validates inputs, supports stepper & tier select', () => {
    const onSubmit = vi.fn();
    render(
      <DynamicProductConfigurator
        product={rideProduct}
        initialValues={{
          origin: { lat: 37.7749, lng: -122.4194 },
          destination: { lat: 37.7897, lng: -122.4014 },
          passengerCount: 1,
        }}
        onSubmit={onSubmit}
        submitLabel="Get Quote"
      />,
    );

    // Missing vehicleTier triggers validation alert
    fireEvent.click(screen.getByRole('button', { name: 'Get Quote' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    // Select tier and increment passenger stepper
    fireEvent.change(screen.getByLabelText(/Vehicle Tier/), { target: { value: 'standard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Increase Passengers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Get Quote' }));

    expect(onSubmit).toHaveBeenCalledWith({
      origin: { lat: 37.7749, lng: -122.4194 },
      destination: { lat: 37.7897, lng: -122.4014 },
      vehicleTier: 'standard',
      passengerCount: 2,
    });
  });

  it('renders QuoteReceiptCard with itemized lines, surge badge, and rejections', () => {
    const breakdown: QuoteResult = {
      eligible: true,
      currency: 'USD',
      rejections: [],
      lineItems: [
        {
          code: 'BASE_FARE',
          label: 'Standard base fare',
          amountMinor: 1470,
          ruleId: 'r1',
          ruleName: 'Base',
          phase: 'base_rate',
        },
        {
          code: 'PEAK_SURGE',
          label: 'Peak-hour surge (1.35x)',
          amountMinor: 514,
          ruleId: 'r2',
          ruleName: 'Surge',
          phase: 'modifiers',
        },
      ],
      subtotalMinor: 1984,
      totalMinor: 2368,
      phaseTotals: { base_rate: 1470, modifiers: 514, fees_and_taxes: 384 },
      trace: [],
      ruleSetId: 'rs_ride',
      ruleSetVersion: 1,
      productId: 'prod_ride',
      evaluatedAt: '2026-12-22T08:00:00Z',
    };

    const { rerender } = render(<QuoteReceiptCard breakdown={breakdown} />);
    expect(screen.getByText('Surge')).toBeTruthy();
    expect(screen.getByText('$23.68')).toBeTruthy();

    rerender(
      <QuoteReceiptCard
        rejections={[
          {
            code: 'PICKUP_OUT_OF_GEOFENCE',
            message: 'Pickup is outside the service zone.',
            ruleId: 'elig_1',
            ruleName: 'Geofence',
          },
        ]}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('PICKUP_OUT_OF_GEOFENCE');
  });

  it('drives CheckoutOrchestrator transitions and supports customStepComponents overrides', async () => {
    const { client, session } = await createCheckout();

    render(
      <KinetikProvider client={client} tenantId="tnt_ui">
        <CheckoutOrchestrator
          sessionId={session.id}
          customStepComponents={{
            awaiting_assignment: ({ session: s, dispatchEvent }) => (
              <div data-testid="custom-radar">
                Custom Radar ({s.currentState})
                <button type="button" onClick={() => void dispatchEvent('CANCEL')}>
                  Abort Ride
                </button>
              </div>
            ),
          }}
        />
      </KinetikProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Confirm Ride')).toBeTruthy();
    });
    expect(screen.getByText(/\$23\.68/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' }));

    await waitFor(() => {
      expect(screen.getByTestId('custom-radar').textContent).toContain('PreAuthHold');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Abort Ride' }));

    await waitFor(() => {
      expect(screen.getByText('Ride cancelled')).toBeTruthy();
    });
  });

  it('lets the customer verify a 3-D Secure payment, and shows why it failed', async () => {
    const { client, session, payments } = await createCheckout(true);
    let result: 'succeeded' | 'failed' = 'failed';
    const secrets: string[] = [];
    const { unmount } = render(
      <KinetikProvider client={client} tenantId="tnt_ui">
        <CheckoutOrchestrator
          sessionId={session.id}
          onPaymentAction={async ({ clientSecret, paymentIntentId }) => {
            secrets.push(clientSecret);
            payments.completeCustomerAction('tnt_ui', paymentIntentId, result);
            // The provider's webhook gets there first, so confirming finds nothing left to do.
            if (result === 'failed') {
              await client.confirmPayment(session.id).catch(() => {});
              throw new Error('Authentication failed');
            }
          }}
        />
      </KinetikProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'AUTHORIZE_PAYMENT' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify payment' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('Authentication failed');
    });
    expect(screen.queryByRole('button', { name: 'Verify payment' })).toBeNull();

    result = 'succeeded';
    fireEvent.click(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify payment' }));
    await waitFor(() => {
      expect(screen.getByText('Finding a driver')).toBeTruthy();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(secrets).toHaveLength(2);
    unmount();
  });
});
