import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

async function createCheckout(requiresAction = false, authorizeLabel?: string) {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    now: () => '2026-12-22T08:00:00Z',
    requiresAction: () => requiresAction,
  });
  const eventBus = new MemoryEventBusAdapter();
  const quoteNode = rideWorkflow.states.Quote;
  const workflowToSave: CheckoutWorkflow =
    authorizeLabel && quoteNode
      ? {
          ...rideWorkflow,
          states: {
            ...rideWorkflow.states,
            Quote: {
              ...quoteNode,
              transitions: quoteNode.transitions.map((t) => ({
                ...t,
                label: authorizeLabel,
              })),
            },
          },
        }
      : rideWorkflow;
  await storage.saveProduct('tnt_ui', rideProduct);
  await storage.saveRuleSet('tnt_ui', rideRuleSet);
  await storage.saveWorkflow('tnt_ui', workflowToSave);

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
    expect(screen.getByRole('alert').textContent).toContain('Pickup is outside the service zone.');
    expect(screen.getByRole('alert').textContent).not.toContain('PICKUP_OUT_OF_GEOFENCE');
  });

  it('DynamicProductConfigurator renders customFieldComponents matched by key, widget, or format and leaves unpicked coordinates undefined', () => {
    const onSubmit = vi.fn();
    const observedInitialValues: Record<string, unknown> = {};

    const productWithWaypoint: OnDemandService = {
      ...rideProduct,
      inputSchema: {
        ...rideProduct.inputSchema,
        properties: {
          ...rideProduct.inputSchema.properties,
          waypoint: {
            type: 'object',
            format: 'coordinates',
            title: 'Waypoint',
            properties: {
              lat: { type: 'number', minimum: -90, maximum: 90 },
              lng: { type: 'number', minimum: -180, maximum: 180 },
            },
            required: ['lat', 'lng'],
          },
        },
      },
    };

    // First verify built-in coordinates inputs do not pre-fill { lat: 0, lng: 0 }
    const { unmount: unmountBuiltIn } = render(
      <DynamicProductConfigurator
        product={rideProduct}
        initialValues={{ vehicleTier: 'standard', passengerCount: 1 }}
        onSubmit={onSubmit}
        submitLabel="Request Ride"
      />,
    );

    const latInputs = screen.getAllByLabelText('Latitude') as HTMLInputElement[];
    expect(latInputs[0]?.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Request Ride' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    unmountBuiltIn();

    // Now verify customFieldComponents matching by key ('origin'), widget ('map_pin'), and format ('coordinates')
    render(
      <DynamicProductConfigurator
        product={productWithWaypoint}
        initialValues={{ vehicleTier: 'standard', passengerCount: 2 }}
        onSubmit={onSubmit}
        submitLabel="Confirm Route"
        customFieldComponents={{
          origin: ({ name, label, value, onChange }) => {
            if (!(name in observedInitialValues)) {
              observedInitialValues[name] = value;
            }
            return (
              <button
                type="button"
                data-testid="custom-key-origin"
                onClick={() => onChange({ lat: 37.7749, lng: -122.4194 })}
              >
                Key Picker: {label} ({value ? 'picked' : 'unset'})
              </button>
            );
          },
          map_pin: ({ name, label, value, onChange }) => {
            if (!(name in observedInitialValues)) {
              observedInitialValues[name] = value;
            }
            return (
              <button
                type="button"
                data-testid={`custom-widget-${name}`}
                onClick={() => onChange({ lat: 37.7897, lng: -122.4014 })}
              >
                Widget Picker: {label} ({value ? 'picked' : 'unset'})
              </button>
            );
          },
          coordinates: ({ name, label, value, onChange }) => {
            if (!(name in observedInitialValues)) {
              observedInitialValues[name] = value;
            }
            return (
              <button
                type="button"
                data-testid={`custom-format-${name}`}
                onClick={() => onChange({ lat: 37.781, lng: -122.411 })}
              >
                Format Picker: {label} ({value ? 'picked' : 'unset'})
              </button>
            );
          },
        }}
      />,
    );

    expect(screen.getByTestId('custom-key-origin').textContent).toContain('unset');
    expect(screen.getByTestId('custom-widget-destination').textContent).toContain('unset');
    expect(screen.getByTestId('custom-format-waypoint').textContent).toContain('unset');
    expect(observedInitialValues).toEqual({
      origin: undefined,
      destination: undefined,
      waypoint: undefined,
    });

    // Submitting with unpicked required coordinates fails validation
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Route' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);

    // Pick coordinates via custom controls and submit
    fireEvent.click(screen.getByTestId('custom-key-origin'));
    fireEvent.click(screen.getByTestId('custom-widget-destination'));
    fireEvent.click(screen.getByTestId('custom-format-waypoint'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Route' }));

    expect(onSubmit).toHaveBeenCalledWith({
      origin: { lat: 37.7749, lng: -122.4194 },
      destination: { lat: 37.7897, lng: -122.4014 },
      waypoint: { lat: 37.781, lng: -122.411 },
      vehicleTier: 'standard',
      passengerCount: 2,
    });
  });

  it('QuoteReceiptCard hides internal rejection codes by default while preserving data-kinetik-rejection and custom emptyMessage', () => {
    const rejections = [
      {
        code: 'PICKUP_OUT_OF_GEOFENCE',
        message: 'Pickup is outside the service zone.',
        ruleId: 'elig_1',
        ruleName: 'Geofence',
      },
    ];

    const { container, rerender } = render(
      <QuoteReceiptCard emptyMessage="Select pickup and dropoff to preview fare." />,
    );
    expect(screen.getByText('Select pickup and dropoff to preview fare.')).toBeTruthy();

    rerender(<QuoteReceiptCard isLoading loadingMessage="Fetching real-time pricing..." />);
    expect(screen.getByText('Fetching real-time pricing...')).toBeTruthy();

    rerender(<QuoteReceiptCard rejections={rejections} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Pickup is outside the service zone.');
    expect(alert.textContent).not.toContain('PICKUP_OUT_OF_GEOFENCE');
    expect(
      container.querySelector('[data-kinetik-rejection="PICKUP_OUT_OF_GEOFENCE"]'),
    ).not.toBeNull();

    rerender(<QuoteReceiptCard rejections={rejections} showRejectionCodes />);
    expect(screen.getByRole('alert').textContent).toContain(
      'PICKUP_OUT_OF_GEOFENCE: Pickup is outside the service zone.',
    );
  });

  it('CheckoutOrchestrator passes pendingPayment to custom steps, disables default payment submit while pendingPayment is active, and humanizes screaming-snake event labels', async () => {
    const { client, session, payments } = await createCheckout(true);

    const { rerender, unmount } = render(
      <KinetikProvider client={client} tenantId="tnt_ui">
        <CheckoutOrchestrator
          sessionId={session.id}
          onPaymentAction={async ({ paymentIntentId }) => {
            payments.completeCustomerAction('tnt_ui', paymentIntentId, 'succeeded');
          }}
        />
      </KinetikProvider>,
    );

    // Screaming-snake AUTHORIZE_PAYMENT is humanized to "Authorize payment"
    const authorizeBtn = (await screen.findByRole('button', {
      name: 'Authorize payment',
    })) as HTMLButtonElement;
    expect(authorizeBtn.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'AUTHORIZE_PAYMENT' })).toBeNull();

    // Triggering payment enters requires_action -> pendingPayment becomes active
    fireEvent.click(authorizeBtn);
    await screen.findByRole('button', { name: 'Verify payment' });

    // Default payment submit button is disabled while pendingPayment is active
    expect(
      (screen.getByRole('button', { name: 'Authorize payment' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Rerender with custom payment_authorization step and custom labels to verify pendingPayment forwarding
    rerender(
      <KinetikProvider client={client} tenantId="tnt_ui">
        <CheckoutOrchestrator
          sessionId={session.id}
          labels={{
            verifyPayment: 'Authenticate card',
            transitions: { CANCEL: 'Cancel ride request' },
          }}
          onPaymentAction={async ({ paymentIntentId }) => {
            payments.completeCustomerAction('tnt_ui', paymentIntentId, 'succeeded');
          }}
          customStepComponents={{
            payment_authorization: ({ pendingPayment }) => (
              <div data-testid="custom-payment-step">
                Pending PI: {pendingPayment ? pendingPayment.paymentIntentId : 'none'}
              </div>
            ),
          }}
        />
      </KinetikProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('custom-payment-step').textContent).toMatch(/Pending PI: pi_/);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate card' }));

    await waitFor(() => {
      expect(screen.getByText('Finding a driver')).toBeTruthy();
    });
    // Cancel transition in PreAuthHold respects labels.transitions override
    expect(screen.getByRole('button', { name: 'Cancel ride request' })).toBeTruthy();
    unmount();

    // Also verify WorkflowTransition.label takes precedence over humanized event name
    const labeled = await createCheckout(false, 'Pay & Request Driver');
    const { unmount: unmountLabeled } = render(
      <KinetikProvider client={labeled.client} tenantId="tnt_ui">
        <CheckoutOrchestrator sessionId={labeled.session.id} />
      </KinetikProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Pay & Request Driver' })).toBeTruthy();
    unmountLabeled();
  });

  it('ships optional base stylesheet using --kinetik-* custom properties without hardcoded hex colors', () => {
    const cssPath = resolve(__dirname, '../src/styles.css');
    expect(existsSync(cssPath)).toBe(true);
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('[data-kinetik-component="dynamic-product-configurator"]');
    expect(css).toContain('[data-kinetik-component="quote-receipt-card"]');
    expect(css).toContain('[data-kinetik-component="checkout-orchestrator"]');
    expect(css).toContain('var(--kinetik-color-');
    expect(css).toContain(
      'var(--kinetik-color-brand-foreground, var(--kinetik-color-text-inverse, #f8fafc))',
    );
    let withoutVarCalls = css;
    while (/var\([^()]*\)/.test(withoutVarCalls)) {
      withoutVarCalls = withoutVarCalls.replace(/var\([^()]*\)/g, 'VAR_REF');
    }
    expect(withoutVarCalls).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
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

    fireEvent.click(screen.getByRole('button', { name: 'Authorize payment' }));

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

    fireEvent.click(await screen.findByRole('button', { name: 'Authorize payment' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify payment' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('Authentication failed');
    });
    expect(screen.queryByRole('button', { name: 'Verify payment' })).toBeNull();

    result = 'succeeded';
    fireEvent.click(screen.getByRole('button', { name: 'Authorize payment' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify payment' }));
    await waitFor(() => {
      expect(screen.getByText('Finding a driver')).toBeTruthy();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(secrets).toHaveLength(2);
    unmount();
  });
});
