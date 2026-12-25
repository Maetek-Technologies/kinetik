import type {
  CheckoutWorkflow,
  GeoPoint,
  GeoPolygon,
  OnDemandService,
  PhysicalGood,
  RuleSet,
  TimeSlotResource,
} from '../../src/index';

/**
 * Simplified rectangular downtown service zone for MetroRide.
 * Roughly covers lat 37.70..37.82, lng -122.52..-122.36.
 */
export const METRORIDE_GEOFENCE: GeoPolygon = [
  { lat: 37.7, lng: -122.52 },
  { lat: 37.7, lng: -122.36 },
  { lat: 37.82, lng: -122.36 },
  { lat: 37.82, lng: -122.52 },
];

export const DOWNTOWN_PICKUP: GeoPoint = { lat: 37.7749, lng: -122.4194 };
export const DOWNTOWN_DROPOFF: GeoPoint = { lat: 37.7897, lng: -122.4014 };
export const OUTSIDE_GEOFENCE_POINT: GeoPoint = { lat: 37.6213, lng: -122.379 };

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
    notes: {
      type: 'string' as const,
      maxLength: 200,
    },
  },
};

export const metrorideStandardProduct: OnDemandService = {
  id: 'prod_metroride_standard',
  tenantId: 'tnt_metroride',
  slug: 'metroride-standard',
  name: 'MetroRide Standard',
  version: 1,
  description: 'Everyday affordable ride for up to 4 passengers.',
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
    cancellationPolicy: {
      freeWindowSeconds: 120,
      feeMinor: 500,
    },
  },
};

export const metrorideXlProduct: OnDemandService = {
  id: 'prod_metroride_xl',
  tenantId: 'tnt_metroride',
  slug: 'metroride-xl',
  name: 'MetroRide XL',
  version: 1,
  description: 'Spacious SUV/van ride for up to 6 passengers.',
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
    cancellationPolicy: {
      freeWindowSeconds: 120,
      feeMinor: 700,
    },
  },
};

export const metrorideRuleSet: RuleSet = {
  id: 'rs_metroride_pricing',
  tenantId: 'tnt_metroride',
  name: 'MetroRide City Pricing v1',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    // Phase 1: Eligibility
    {
      id: 'elig_pickup_geofence',
      name: 'Pickup must be inside service geofence',
      phase: 'eligibility',
      priority: 10,
      enabled: true,
      conditions: {
        not: {
          fact: 'inputs.origin',
          operator: 'within_polygon',
          value: 'env.geofences.downtown',
        },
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
      id: 'elig_max_distance',
      name: 'Maximum trip distance 100 miles',
      phase: 'eligibility',
      priority: 30,
      enabled: true,
      conditions: {
        all: [{ fact: 'metrics.distanceMiles', operator: 'gt', value: 100 }],
      },
      actions: [
        {
          type: 'reject',
          code: 'MAX_DISTANCE_EXCEEDED',
          message: 'Trip exceeds the 100-mile maximum service distance.',
        },
      ],
    },
    {
      id: 'elig_standard_capacity',
      name: 'Standard tier max 4 passengers',
      phase: 'eligibility',
      priority: 40,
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
          message: 'MetroRide Standard supports a maximum of 4 passengers.',
        },
      ],
    },
    {
      id: 'elig_xl_capacity',
      name: 'XL tier max 6 passengers',
      phase: 'eligibility',
      priority: 50,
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
          message: 'MetroRide XL supports a maximum of 6 passengers.',
        },
      ],
    },

    // Phase 2: Base Rate
    {
      id: 'base_standard',
      name: 'Standard Base + Distance + Time',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: {
        all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' }],
      },
      actions: [
        {
          type: 'add_fixed',
          code: 'BASE_FARE',
          label: 'Standard base fare',
          amountMinor: 350,
        },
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
      conditions: {
        all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' }],
      },
      actions: [
        {
          type: 'add_fixed',
          code: 'BASE_FARE',
          label: 'XL base fare',
          amountMinor: 550,
        },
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

    // Phase 3: Modifiers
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
      id: 'mod_min_fare_standard',
      name: 'Standard minimum fare ($8.00)',
      phase: 'modifiers',
      priority: 100,
      enabled: true,
      conditions: {
        all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'standard' }],
      },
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
      conditions: {
        all: [{ fact: 'inputs.vehicleTier', operator: 'eq', value: 'xl' }],
      },
      actions: [
        {
          type: 'enforce_minimum',
          code: 'MIN_FARE_ADJUSTMENT',
          label: 'XL minimum fare adjustment',
          minAmountMinor: 1200,
        },
      ],
    },

    // Phase 4: Fees & Taxes
    {
      id: 'fee_platform_booking',
      name: 'Platform booking fee',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_fixed',
          code: 'BOOKING_FEE',
          label: 'Platform booking fee',
          amountMinor: 225,
        },
      ],
    },
    {
      id: 'tax_municipal_transit',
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

/**
 * 5-stage MetroRide checkout workflow:
 * Quote -> PreAuthHold -> DispatchMatch -> InProgressMetering -> FinalCaptureAndTip
 * (plus Cancelled terminal state reachable prior to trip start).
 */
export const metrorideCheckoutWorkflow: CheckoutWorkflow = {
  id: 'wf_metroride_trip',
  tenantId: 'tnt_metroride',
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
        title: 'Confirm ride and payment method',
      },
      transitions: [
        {
          event: 'AUTHORIZE_PAYMENT',
          target: 'PreAuthHold',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: {
              paymentMethodId: { type: 'string', minLength: 1 },
            },
          },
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
      label: 'Pre-Authorization Hold',
      terminal: false,
      uiStepSchema: {
        stepType: 'awaiting_assignment',
        title: 'Finding a nearby driver',
      },
      onEnterEffects: [{ type: 'EMIT_DISPATCH_EVENT' }],
      transitions: [
        {
          event: 'OPERATOR_ASSIGNED',
          target: 'DispatchMatch',
          allowedActors: ['operator', 'system'],
          payloadSchema: {
            type: 'object',
            required: ['operatorId'],
            properties: {
              operatorId: { type: 'string', minLength: 1 },
            },
          },
          effects: [
            { type: 'ASSIGN_OPERATOR' },
            { type: 'SEND_NOTIFICATION', params: { template: 'driver_matched' } },
          ],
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
      uiStepSchema: {
        stepType: 'live_fulfillment',
        title: 'Driver en route to pickup',
      },
      transitions: [
        {
          event: 'TRIP_STARTED',
          target: 'InProgressMetering',
          allowedActors: ['operator', 'system'],
          guard: {
            all: [{ fact: 'context.operatorId', operator: 'exists', value: true }],
          },
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'operator', 'system'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    InProgressMetering: {
      id: 'InProgressMetering',
      label: 'Trip In Progress',
      terminal: false,
      uiStepSchema: {
        stepType: 'live_fulfillment',
        title: 'Heading to destination',
      },
      transitions: [
        {
          event: 'TRIP_COMPLETED',
          target: 'FinalCaptureAndTip',
          allowedActors: ['operator', 'system'],
          payloadSchema: {
            type: 'object',
            required: ['actualDistanceMiles', 'actualDurationMinutes'],
            properties: {
              actualDistanceMiles: { type: 'number', minimum: 0 },
              actualDurationMinutes: { type: 'number', minimum: 0 },
              tipMinor: { type: 'integer', minimum: 0 },
            },
          },
          effects: [{ type: 'RECALCULATE_FINAL_QUOTE' }, { type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    FinalCaptureAndTip: {
      id: 'FinalCaptureAndTip',
      label: 'Final Capture & Tip',
      terminal: true,
      uiStepSchema: {
        stepType: 'post_fulfillment',
        title: 'Trip complete — receipt & tip',
      },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: {
        stepType: 'cancelled',
        title: 'Ride cancelled',
      },
      transitions: [],
    },
  },
};

export const sneakerProduct: PhysicalGood = {
  id: 'prod_runner_sneaker',
  tenantId: 'tnt_retail',
  slug: 'aero-runner-sneaker',
  name: 'Aero Runner Sneaker',
  version: 1,
  archetype: 'physical',
  baseCurrency: 'USD',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['size', 'color'],
    additionalProperties: false,
    properties: {
      size: { type: 'number', minimum: 5, maximum: 15 },
      color: { type: 'string', enum: ['black', 'white', 'cobalt'] },
    },
  },
  fulfillmentConfig: {
    requiresShipping: true,
    inventoryTracking: true,
    sku: 'AERO-RUN-001',
    weightGrams: 680,
    dimensionsCm: { length: 33, width: 22, height: 12 },
  },
};

export const linearRetailWorkflow: CheckoutWorkflow = {
  id: 'wf_linear_retail',
  tenantId: 'tnt_retail',
  name: 'Linear Retail Checkout',
  version: 1,
  initialState: 'Cart',
  states: {
    Cart: {
      id: 'Cart',
      label: 'Cart',
      terminal: false,
      uiStepSchema: { stepType: 'collect_inputs', title: 'Review Cart' },
      transitions: [
        {
          event: 'PROCEED_TO_PAY',
          target: 'Pay',
          allowedActors: ['customer'],
        },
      ],
    },
    Pay: {
      id: 'Pay',
      label: 'Payment',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Pay Now' },
      transitions: [
        {
          event: 'SUBMIT_PAYMENT',
          target: 'Receipt',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: {
              paymentMethodId: { type: 'string', minLength: 1 },
            },
          },
          effects: [{ type: 'RESERVE_INVENTORY' }, { type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    Receipt: {
      id: 'Receipt',
      label: 'Receipt',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Order Confirmed' },
      transitions: [],
    },
  },
};

export const conferenceRoomProduct: TimeSlotResource = {
  id: 'prod_conf_room_a',
  tenantId: 'tnt_workspace',
  slug: 'conference-room-a',
  name: 'Conference Room A',
  version: 1,
  archetype: 'time_slot_resource',
  baseCurrency: 'USD',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['startTime', 'slotCount'],
    properties: {
      startTime: { type: 'string', format: 'date-time' },
      slotCount: { type: 'integer', minimum: 1, maximum: 8 },
      equipment: {
        type: 'array',
        items: { type: 'string', enum: ['projector', 'whiteboard', 'video_conf'] },
      },
    },
  },
  fulfillmentConfig: {
    slotDurationMinutes: 30,
    minBookingSlots: 1,
    maxBookingSlots: 8,
    capacityPerSlot: 12,
    advanceBookingMinMinutes: 60,
    advanceBookingMaxDays: 30,
    timezone: 'America/Los_Angeles',
  },
};
