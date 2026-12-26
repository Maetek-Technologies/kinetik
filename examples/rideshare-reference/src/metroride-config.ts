import type {
  CheckoutWorkflow,
  Customer,
  GeoPoint,
  GeoPolygon,
  OnDemandService,
  RuleSet,
} from '@maetek/kinetik-core';

export const METRORIDE_TENANT_ID = 'tnt_metroride';
export const DEMO_DRIVER_ID = 'drv_42';

export const DEMO_TOKENS = {
  admin: 'metroride_admin',
  auditor: 'metroride_auditor',
  rider: 'metroride_rider',
  driver: 'metroride_driver',
} as const;

export const METRORIDE_GEOFENCE: GeoPolygon = [
  { lat: 37.7, lng: -122.52 },
  { lat: 37.7, lng: -122.36 },
  { lat: 37.82, lng: -122.36 },
  { lat: 37.82, lng: -122.52 },
];

export const DOWNTOWN_PICKUP: GeoPoint = { lat: 37.7749, lng: -122.4194 };
export const DOWNTOWN_DROPOFF: GeoPoint = { lat: 37.7897, lng: -122.4014 };

export const metrorideDemoCustomer: Customer = {
  id: 'usr_rider_1',
  tenantId: METRORIDE_TENANT_ID,
  status: 'active',
  profile: {
    displayName: 'Alex Rivera',
    email: 'alex@metroride.example',
    phone: '+14155550142',
    locale: 'en-US',
  },
  identities: [
    {
      provider: 'demo',
      subject: 'usr_rider_1',
      email: 'alex@metroride.example',
      emailVerified: true,
      linkedAt: '2026-12-22T08:00:00Z',
    },
  ],
  attributes: {
    loyaltyTier: 'gold',
  },
  paymentCustomers: {},
  savedAddresses: [
    {
      id: 'addr_home',
      label: 'Home (Mission)',
      formattedAddress: 'Valencia St, Mission District, SF',
      coordinates: { lat: 37.7599, lng: -122.4148 },
      isDefault: true,
    },
    {
      id: 'addr_work',
      label: 'Work (Financial District)',
      formattedAddress: 'Market St, Financial District, SF',
      coordinates: DOWNTOWN_DROPOFF,
    },
  ],
  createdAt: '2026-12-22T08:00:00Z',
  updatedAt: '2026-12-22T08:00:00Z',
};

const rideInputSchema = {
  type: 'object' as const,
  required: ['origin', 'destination', 'vehicleTier', 'passengerCount'],
  additionalProperties: false,
  properties: {
    origin: {
      type: 'object' as const,
      format: 'coordinates' as const,
      title: 'Pickup Location',
      'x-kinetik-widget': 'map_pin',
      properties: {
        lat: { type: 'number' as const, minimum: -90, maximum: 90 },
        lng: { type: 'number' as const, minimum: -180, maximum: 180 },
      },
      required: ['lat', 'lng'],
    },
    destination: {
      type: 'object' as const,
      format: 'coordinates' as const,
      title: 'Dropoff Location',
      'x-kinetik-widget': 'map_pin',
      properties: {
        lat: { type: 'number' as const, minimum: -90, maximum: 90 },
        lng: { type: 'number' as const, minimum: -180, maximum: 180 },
      },
      required: ['lat', 'lng'],
    },
    vehicleTier: {
      type: 'string' as const,
      enum: ['standard', 'xl'],
      title: 'Vehicle Tier',
      'x-kinetik-widget': 'tier_select',
    },
    passengerCount: {
      type: 'integer' as const,
      minimum: 1,
      maximum: 6,
      title: 'Passengers',
      'x-kinetik-widget': 'stepper',
    },
  },
};

export const metrorideStandardProduct: OnDemandService = {
  id: 'prod_metroride_standard',
  tenantId: METRORIDE_TENANT_ID,
  slug: 'metroride-standard',
  name: 'MetroRide Standard',
  version: 1,
  description: 'Affordable everyday rides for up to 4 passengers.',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultWorkflowId: 'wf_metroride_trip',
  defaultRuleSetId: 'rs_metroride_pricing',
  active: true,
  inputSchema: rideInputSchema,
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
    serviceTiers: [
      { code: 'standard', label: 'Standard', capacity: 4 },
      { code: 'xl', label: 'XL', capacity: 6 },
    ],
    cancellationPolicy: { freeWindowSeconds: 120, feeMinor: 500 },
  },
};

export const metrorideXlProduct: OnDemandService = {
  id: 'prod_metroride_xl',
  tenantId: METRORIDE_TENANT_ID,
  slug: 'metroride-xl',
  name: 'MetroRide XL',
  version: 1,
  description: 'Spacious SUV/van rides for up to 6 passengers.',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultWorkflowId: 'wf_metroride_trip',
  defaultRuleSetId: 'rs_metroride_pricing',
  active: true,
  inputSchema: rideInputSchema,
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
    serviceTiers: [
      { code: 'standard', label: 'Standard', capacity: 4 },
      { code: 'xl', label: 'XL', capacity: 6 },
    ],
    cancellationPolicy: { freeWindowSeconds: 120, feeMinor: 700 },
  },
};

export const metrorideRuleSet: RuleSet = {
  id: 'rs_metroride_pricing',
  tenantId: METRORIDE_TENANT_ID,
  name: 'MetroRide City Pricing v1',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'elig_pickup_geofence',
      name: 'Pickup must be inside service geofence',
      phase: 'eligibility',
      priority: 10,
      enabled: true,
      conditions: {
        not: { fact: 'inputs.origin', operator: 'within_polygon', value: 'env.geofences.downtown' },
      },
      actions: [
        {
          type: 'reject',
          code: 'PICKUP_OUT_OF_GEOFENCE',
          message: 'Pickup location is outside the MetroRide service zone.',
        },
      ],
    },
    {
      id: 'elig_dropoff_geofence',
      name: 'Dropoff must be inside service geofence',
      phase: 'eligibility',
      priority: 20,
      enabled: true,
      conditions: {
        not: {
          fact: 'inputs.destination',
          operator: 'within_polygon',
          value: 'env.geofences.downtown',
        },
      },
      actions: [
        {
          type: 'reject',
          code: 'DROPOFF_OUT_OF_GEOFENCE',
          message: 'Dropoff location is outside the MetroRide service zone.',
        },
      ],
    },
    {
      id: 'elig_standard_capacity',
      name: 'Standard max 4 passengers',
      phase: 'eligibility',
      priority: 30,
      enabled: true,
      conditions: {
        all: [
          { fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' },
          { fact: 'inputs.passengerCount', operator: 'gt', value: 4 },
        ],
      },
      actions: [
        {
          type: 'reject',
          code: 'CAPACITY_EXCEEDED',
          message: 'MetroRide Standard supports up to 4 passengers.',
        },
      ],
    },
    {
      id: 'elig_xl_capacity',
      name: 'XL max 6 passengers',
      phase: 'eligibility',
      priority: 40,
      enabled: true,
      conditions: {
        all: [
          { fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' },
          { fact: 'inputs.passengerCount', operator: 'gt', value: 6 },
        ],
      },
      actions: [
        {
          type: 'reject',
          code: 'CAPACITY_EXCEEDED',
          message: 'MetroRide XL supports up to 6 passengers.',
        },
      ],
    },
    {
      id: 'base_standard',
      name: 'Standard Base + Distance + Time',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' }] },
      actions: [
        { type: 'add_fixed', code: 'BASE_FARE', label: 'Standard base fare', amountMinor: 350 },
        {
          type: 'add_per_unit',
          code: 'DISTANCE_FARE',
          label: 'Distance fare ($1.75/mi)',
          fact: 'metrics.distanceMiles',
          rateMinor: 175,
        },
        {
          type: 'add_per_unit',
          code: 'TIME_FARE',
          label: 'Duration fare ($0.35/min)',
          fact: 'metrics.durationMinutes',
          rateMinor: 35,
        },
      ],
    },
    {
      id: 'base_xl',
      name: 'XL Base + Distance + Time',
      phase: 'base_rate',
      priority: 20,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' }] },
      actions: [
        { type: 'add_fixed', code: 'BASE_FARE', label: 'XL base fare', amountMinor: 550 },
        {
          type: 'add_per_unit',
          code: 'DISTANCE_FARE',
          label: 'Distance fare ($2.60/mi)',
          fact: 'metrics.distanceMiles',
          rateMinor: 260,
        },
        {
          type: 'add_per_unit',
          code: 'TIME_FARE',
          label: 'Duration fare ($0.50/min)',
          fact: 'metrics.durationMinutes',
          rateMinor: 50,
        },
      ],
    },
    {
      id: 'mod_peak_surge',
      name: 'Peak-hour 1.35x surge',
      phase: 'modifiers',
      priority: 10,
      enabled: true,
      conditions: {
        any: [
          { fact: 'env.hourOfDay', operator: 'between', value: [7, 9] },
          { fact: 'env.hourOfDay', operator: 'between', value: [17, 19] },
        ],
      },
      actions: [
        {
          type: 'multiply_subtotal',
          code: 'PEAK_SURGE',
          label: 'Peak-hour surge (1.35x)',
          factor: 1.35,
        },
      ],
    },
    {
      id: 'mod_platinum_discount',
      name: 'Platinum loyalty discount (10% off)',
      phase: 'modifiers',
      priority: 20,
      enabled: true,
      conditions: {
        all: [{ fact: 'customer.loyaltyTier', operator: 'eq', value: 'platinum' }],
      },
      actions: [
        {
          type: 'multiply_subtotal',
          code: 'PLATINUM_DISCOUNT',
          label: 'Platinum member discount (10% off)',
          factor: 0.9,
        },
      ],
    },
    {
      id: 'mod_min_fare_standard',
      name: 'Standard minimum fare ($8.00)',
      phase: 'modifiers',
      priority: 100,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' }] },
      actions: [
        {
          type: 'enforce_minimum',
          code: 'MIN_FARE_ADJUSTMENT',
          label: 'Minimum fare adjustment',
          minAmountMinor: 800,
        },
      ],
    },
    {
      id: 'mod_min_fare_xl',
      name: 'XL minimum fare ($12.00)',
      phase: 'modifiers',
      priority: 110,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' }] },
      actions: [
        {
          type: 'enforce_minimum',
          code: 'MIN_FARE_ADJUSTMENT',
          label: 'XL minimum fare adjustment',
          minAmountMinor: 1200,
        },
      ],
    },
    {
      id: 'fee_booking',
      name: 'Platform booking fee',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: {},
      actions: [
        { type: 'add_fixed', code: 'BOOKING_FEE', label: 'Platform booking fee', amountMinor: 225 },
      ],
    },
    {
      id: 'tax_transit',
      name: 'Municipal transit tax (8%)',
      phase: 'fees_and_taxes',
      priority: 20,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_percentage',
          code: 'TRANSIT_TAX',
          label: 'Municipal transit tax (8%)',
          rate: 0.08,
          basis: 'subtotal',
        },
      ],
    },
  ],
};

export const metrorideWorkflow: CheckoutWorkflow = {
  id: 'wf_metroride_trip',
  tenantId: METRORIDE_TENANT_ID,
  name: 'MetroRide 5-Stage Trip Checkout',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Quote Review',
      terminal: false,
      uiStepSchema: {
        stepType: 'payment_authorization',
        title: 'Confirm ride & payment method',
        description:
          'Includes a 20% temporary authorization buffer; you are only charged the final metered fare plus tip.',
      },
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
          effects: [{ type: 'CREATE_PAYMENT_HOLD', params: { holdBufferPercent: 20 } }],
        },
        { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer', 'system'] },
      ],
    },
    PreAuthHold: {
      id: 'PreAuthHold',
      label: 'Pre-Authorization Hold',
      terminal: false,
      uiStepSchema: { stepType: 'awaiting_assignment', title: 'Finding a nearby driver' },
      onEnterEffects: [{ type: 'EMIT_DISPATCH_EVENT' }],
      timeout: {
        afterSeconds: 300,
        event: 'DISPATCH_TIMEOUT',
        payload: { cancellationReason: 'no_driver_available' },
      },
      transitions: [
        {
          event: 'OPERATOR_ASSIGNED',
          target: 'DispatchMatch',
          allowedActors: ['operator', 'system', 'admin'],
          payloadSchema: {
            type: 'object',
            properties: { operatorId: { type: 'string', minLength: 1 } },
          },
          effects: [
            { type: 'ASSIGN_OPERATOR' },
            { type: 'SEND_NOTIFICATION', params: { template: 'driver_matched' } },
          ],
        },
        {
          event: 'DISPATCH_TIMEOUT',
          target: 'Cancelled',
          allowedActors: ['system'],
          payloadSchema: {
            type: 'object',
            properties: { cancellationReason: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'system'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    DispatchMatch: {
      id: 'DispatchMatch',
      label: 'Driver Matched',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment', title: 'Driver en route to pickup' },
      transitions: [
        {
          event: 'TRIP_STARTED',
          target: 'InProgressMetering',
          allowedActors: ['operator', 'system'],
          guard: {
            all: [
              { fact: 'session.operatorId', operator: 'exists', value: true },
              {
                any: [
                  { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' },
                  { fact: 'actor.role', operator: 'eq', value: 'system' },
                ],
              },
            ],
          },
        },
        {
          event: 'OPERATOR_UNASSIGNED',
          target: 'PreAuthHold',
          allowedActors: ['operator', 'admin', 'system'],
          guard: {
            any: [
              {
                all: [
                  { fact: 'actor.role', operator: 'eq', value: 'operator' },
                  { fact: 'session.operatorId', operator: 'exists', value: true },
                  { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' },
                ],
              },
              { fact: 'actor.role', operator: 'in', value: ['admin', 'system'] },
            ],
          },
          effects: [{ type: 'UNASSIGN_OPERATOR' }],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'operator', 'system'],
          guard: {
            any: [
              { fact: 'actor.role', operator: 'in', value: ['customer', 'system'] },
              { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' },
            ],
          },
          effects: [{ type: 'CUSTOM', params: { name: 'metroride_cancel_with_policy' } }],
        },
      ],
    },
    InProgressMetering: {
      id: 'InProgressMetering',
      label: 'Trip In Progress',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment', title: 'Heading to destination' },
      transitions: [
        {
          event: 'TRIP_COMPLETED',
          target: 'FinalCaptureAndTip',
          allowedActors: ['operator', 'system'],
          guard: {
            all: [
              { fact: 'session.operatorId', operator: 'exists', value: true },
              {
                any: [
                  { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' },
                  { fact: 'actor.role', operator: 'eq', value: 'system' },
                ],
              },
            ],
          },
          payloadSchema: {
            type: 'object',
            required: ['actualDistanceMiles', 'actualDurationMinutes'],
            properties: {
              actualDistanceMiles: { type: 'number', minimum: 0 },
              actualDurationMinutes: { type: 'number', minimum: 0 },
              tipMinor: { type: 'integer', minimum: 0 },
            },
          },
          effects: [
            { type: 'RECALCULATE_FINAL_QUOTE' },
            { type: 'CAPTURE_PAYMENT' },
            { type: 'COLLECT_PAYMENT_SHORTFALL' },
          ],
        },
      ],
    },
    FinalCaptureAndTip: {
      id: 'FinalCaptureAndTip',
      label: 'Final Capture & Tip',
      terminal: true,
      uiStepSchema: { stepType: 'post_fulfillment', title: 'Trip complete — receipt & tip' },
      transitions: [
        {
          event: 'REFUND',
          target: 'Refunded',
          allowedActors: ['admin', 'system'],
          payloadSchema: {
            type: 'object',
            properties: {
              refundAmountMinor: { type: 'integer', minimum: 1 },
              reason: { type: 'string', minLength: 1 },
            },
          },
          effects: [{ type: 'REFUND_PAYMENT' }],
        },
      ],
    },
    Refunded: {
      id: 'Refunded',
      label: 'Refunded',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Ride fare refunded' },
      transitions: [],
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
