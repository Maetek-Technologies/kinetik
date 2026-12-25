import type {
  CheckoutWorkflow,
  OnDemandService,
  PhysicalGood,
  Product,
  RuleSet,
  TimeSlotResource,
} from '@maetek/kinetik-core';
import {
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
} from '@maetek/kinetik-example-rideshare';

export type StudioTemplateId = 'rideshare' | 'coworking' | 'rental' | 'retail';

export interface StudioTemplate {
  id: StudioTemplateId;
  name: string;
  tagline: string;
  docsSlug: string;
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
  stockSeeds?: Record<string, number>;
  defaultMetrics?: Record<string, number>;
}

const coworkingProduct: TimeSlotResource = {
  id: 'prod_deskflow_pass',
  tenantId: 'tnt_deskflow',
  slug: 'deskflow-day-pass',
  name: 'DeskFlow Coworking Pass',
  version: 1,
  description: 'Bookable hot desk or private phone booth by the day.',
  archetype: 'time_slot_resource',
  baseCurrency: 'USD',
  defaultRuleSetId: 'rs_deskflow_pricing',
  defaultWorkflowId: 'wf_deskflow_booking',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['passTier', 'guestCount'],
    additionalProperties: false,
    properties: {
      passTier: {
        type: 'string',
        enum: ['hot_desk', 'private_booth'],
        title: 'Pass Tier',
        'x-kinetik-widget': 'tier_select',
      },
      guestCount: {
        type: 'integer',
        minimum: 1,
        maximum: 4,
        title: 'Guests',
        'x-kinetik-widget': 'stepper',
      },
    },
  },
  fulfillmentConfig: {
    slotDurationMinutes: 60,
    minBookingSlots: 1,
    capacityPerSlot: 12,
  },
};

const coworkingRuleSet: RuleSet = {
  id: 'rs_deskflow_pricing',
  tenantId: 'tnt_deskflow',
  name: 'DeskFlow Pass Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base_hot_desk',
      name: 'Hot desk daily rate ($25/guest)',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.passTier', operator: 'eq', value: 'hot_desk' }] },
      actions: [
        {
          type: 'add_per_unit',
          code: 'HOT_DESK',
          label: 'Hot desk pass ($25.00)',
          fact: 'inputs.guestCount',
          rateMinor: 2500,
        },
      ],
    },
    {
      id: 'base_private_booth',
      name: 'Private booth rate ($65/guest)',
      phase: 'base_rate',
      priority: 20,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.passTier', operator: 'eq', value: 'private_booth' }] },
      actions: [
        {
          type: 'add_per_unit',
          code: 'PRIVATE_BOOTH',
          label: 'Private booth ($65.00)',
          fact: 'inputs.guestCount',
          rateMinor: 6500,
        },
      ],
    },
    {
      id: 'mod_early_bird',
      name: 'Early-bird discount (15% off hours 6–9)',
      phase: 'modifiers',
      priority: 10,
      enabled: true,
      conditions: {
        all: [{ fact: 'env.hourOfDay', operator: 'between', value: [6, 9] }],
      },
      actions: [
        {
          type: 'multiply_subtotal',
          code: 'EARLY_BIRD',
          label: 'Early-bird discount (15% off)',
          factor: 0.85,
        },
      ],
    },
    {
      id: 'tax_local',
      name: 'Local hospitality tax (8%)',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_percentage',
          code: 'LOCAL_TAX',
          label: 'Local tax (8%)',
          rate: 0.08,
          basis: 'subtotal',
        },
      ],
    },
  ],
};

const coworkingWorkflow: CheckoutWorkflow = {
  id: 'wf_deskflow_booking',
  tenantId: 'tnt_deskflow',
  name: 'Coworking Pass Checkout',
  version: 1,
  initialState: 'SelectPass',
  states: {
    SelectPass: {
      id: 'SelectPass',
      label: 'Select Pass',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Confirm desk pass & pay' },
      transitions: [
        {
          event: 'PAY_AND_CONFIRM',
          target: 'Confirmed',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CAPTURE_PAYMENT' }],
        },
        { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer', 'system'] },
      ],
    },
    Confirmed: {
      id: 'Confirmed',
      label: 'Pass Confirmed',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Desk pass issued' },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'cancelled', title: 'Booking cancelled' },
      transitions: [],
    },
  },
};

const rentalProduct: OnDemandService = {
  id: 'prod_trailgear_kayak',
  tenantId: 'tnt_trailgear',
  slug: 'trailgear-kayak-rental',
  name: 'TrailGear Kayak Rental',
  version: 1,
  description: 'Hourly kayak rentals with deposit hold and final metered return capture.',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  defaultRuleSetId: 'rs_trailgear_pricing',
  defaultWorkflowId: 'wf_trailgear_rental',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['equipmentType', 'addDryBag'],
    additionalProperties: false,
    properties: {
      equipmentType: {
        type: 'string',
        enum: ['single_kayak', 'tandem_kayak'],
        title: 'Equipment',
        'x-kinetik-widget': 'tier_select',
      },
      addDryBag: {
        type: 'boolean',
        title: 'Include Waterproof Dry Bag (+$6)',
      },
    },
  },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: false,
    supportsLiveMetering: true,
    cancellationPolicy: { freeWindowSeconds: 300, feeMinor: 1000 },
  },
};

const rentalRuleSet: RuleSet = {
  id: 'rs_trailgear_pricing',
  tenantId: 'tnt_trailgear',
  name: 'TrailGear Rental Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base_single',
      name: 'Single kayak ($18/hr)',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: {
        all: [{ fact: 'inputs.equipmentType', operator: 'eq', value: 'single_kayak' }],
      },
      actions: [
        {
          type: 'add_per_unit',
          code: 'SINGLE_KAYAK',
          label: 'Single kayak ($18.00/hr)',
          fact: 'metrics.rentalHours',
          rateMinor: 1800,
        },
      ],
    },
    {
      id: 'base_tandem',
      name: 'Tandem kayak ($28/hr)',
      phase: 'base_rate',
      priority: 20,
      enabled: true,
      conditions: {
        all: [{ fact: 'inputs.equipmentType', operator: 'eq', value: 'tandem_kayak' }],
      },
      actions: [
        {
          type: 'add_per_unit',
          code: 'TANDEM_KAYAK',
          label: 'Tandem kayak ($28.00/hr)',
          fact: 'metrics.rentalHours',
          rateMinor: 2800,
        },
      ],
    },
    {
      id: 'fee_dry_bag',
      name: 'Waterproof dry bag add-on ($6)',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.addDryBag', operator: 'eq', value: true }] },
      actions: [{ type: 'add_fixed', code: 'DRY_BAG', label: 'Dry bag add-on', amountMinor: 600 }],
    },
    {
      id: 'fee_waiver',
      name: 'Damage waiver fee ($8)',
      phase: 'fees_and_taxes',
      priority: 20,
      enabled: true,
      conditions: {},
      actions: [
        { type: 'add_fixed', code: 'DAMAGE_WAIVER', label: 'Damage waiver', amountMinor: 800 },
      ],
    },
    {
      id: 'tax_rental',
      name: 'Outdoor recreation tax (7%)',
      phase: 'fees_and_taxes',
      priority: 30,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_percentage',
          code: 'REC_TAX',
          label: 'Recreation tax (7%)',
          rate: 0.07,
          basis: 'subtotal',
        },
      ],
    },
  ],
};

const rentalWorkflow: CheckoutWorkflow = {
  id: 'wf_trailgear_rental',
  tenantId: 'tnt_trailgear',
  name: 'Equipment Rental Flow',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Rental Estimate',
      terminal: false,
      uiStepSchema: {
        stepType: 'payment_authorization',
        title: 'Place deposit hold',
        description: 'Includes a 25% temporary hold buffer for late returns.',
      },
      transitions: [
        {
          event: 'HOLD_DEPOSIT',
          target: 'DepositHold',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CREATE_PAYMENT_HOLD', params: { holdBufferPercent: 25 } }],
        },
        { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer', 'system'] },
      ],
    },
    DepositHold: {
      id: 'DepositHold',
      label: 'Deposit Authorized',
      terminal: false,
      uiStepSchema: { stepType: 'awaiting_assignment', title: 'Ready for pickup at dock' },
      transitions: [
        {
          event: 'CHECK_OUT_GEAR',
          target: 'CheckedOut',
          allowedActors: ['operator', 'system'],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'system'],
          effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
        },
      ],
    },
    CheckedOut: {
      id: 'CheckedOut',
      label: 'On the Water',
      terminal: false,
      uiStepSchema: { stepType: 'live_fulfillment', title: 'Equipment checked out' },
      transitions: [
        {
          event: 'RETURN_EQUIPMENT',
          target: 'ReturnedAndCaptured',
          allowedActors: ['operator', 'system'],
          payloadSchema: {
            type: 'object',
            required: ['actualMetrics'],
            properties: {
              tipMinor: { type: 'integer', minimum: 0 },
            },
          },
          effects: [{ type: 'RECALCULATE_FINAL_QUOTE' }, { type: 'CAPTURE_PAYMENT' }],
        },
      ],
    },
    ReturnedAndCaptured: {
      id: 'ReturnedAndCaptured',
      label: 'Returned & Settled',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Equipment returned — receipt' },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'cancelled', title: 'Rental cancelled' },
      transitions: [],
    },
  },
};

const retailProduct: PhysicalGood = {
  id: 'prod_aerorun_sneaker',
  tenantId: 'tnt_aerorun',
  slug: 'aerorun-sneaker',
  name: 'AeroRun Limited Sneaker',
  version: 1,
  description: 'Limited-drop sneaker with atomic SKU inventory reservations.',
  archetype: 'physical',
  baseCurrency: 'USD',
  defaultRuleSetId: 'rs_aerorun_pricing',
  defaultWorkflowId: 'wf_aerorun_retail',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['size', 'expressShipping'],
    additionalProperties: false,
    properties: {
      size: {
        type: 'string',
        enum: ['8', '9', '10', '11'],
        title: 'Shoe Size (US)',
      },
      expressShipping: {
        type: 'boolean',
        title: 'Express Overnight Shipping (+$15)',
      },
    },
  },
  fulfillmentConfig: {
    requiresShipping: true,
    inventoryTracking: true,
    sku: 'AERO-RUN-001',
    weightGrams: 680,
  },
};

const retailRuleSet: RuleSet = {
  id: 'rs_aerorun_pricing',
  tenantId: 'tnt_aerorun',
  name: 'AeroRun Retail Pricing',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base_sneaker',
      name: 'AeroRun Sneaker base price ($140)',
      phase: 'base_rate',
      priority: 10,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_fixed',
          code: 'SNEAKER',
          label: 'AeroRun Limited Sneaker',
          amountMinor: 14000,
        },
      ],
    },
    {
      id: 'fee_express',
      name: 'Express overnight shipping ($15)',
      phase: 'fees_and_taxes',
      priority: 10,
      enabled: true,
      conditions: { all: [{ fact: 'inputs.expressShipping', operator: 'eq', value: true }] },
      actions: [
        {
          type: 'add_fixed',
          code: 'EXPRESS_SHIP',
          label: 'Express overnight shipping',
          amountMinor: 1500,
        },
      ],
    },
    {
      id: 'tax_sales',
      name: 'Sales tax (8.5%)',
      phase: 'fees_and_taxes',
      priority: 20,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_percentage',
          code: 'SALES_TAX',
          label: 'Sales tax (8.5%)',
          rate: 0.085,
          basis: 'subtotal',
        },
      ],
    },
  ],
};

const retailWorkflow: CheckoutWorkflow = {
  id: 'wf_aerorun_retail',
  tenantId: 'tnt_aerorun',
  name: 'Limited-Stock Retail Checkout',
  version: 1,
  initialState: 'Cart',
  states: {
    Cart: {
      id: 'Cart',
      label: 'Cart Review',
      terminal: false,
      uiStepSchema: { stepType: 'collect_inputs', title: 'Reserve your pair' },
      transitions: [
        {
          event: 'RESERVE_PAIR',
          target: 'StockReserved',
          allowedActors: ['customer'],
          effects: [{ type: 'RESERVE_INVENTORY', params: { ttlSeconds: 600 } }],
        },
        { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer', 'system'] },
      ],
    },
    StockReserved: {
      id: 'StockReserved',
      label: 'Stock Reserved',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization', title: 'Complete payment (10 min hold)' },
      transitions: [
        {
          event: 'PAY_NOW',
          target: 'Paid',
          allowedActors: ['customer'],
          payloadSchema: {
            type: 'object',
            required: ['paymentMethodId'],
            properties: { paymentMethodId: { type: 'string', minLength: 1 } },
          },
          effects: [{ type: 'CAPTURE_PAYMENT' }, { type: 'COMMIT_INVENTORY' }],
        },
        {
          event: 'CANCEL',
          target: 'Cancelled',
          allowedActors: ['customer', 'system'],
          effects: [{ type: 'RELEASE_INVENTORY' }],
        },
      ],
    },
    Paid: {
      id: 'Paid',
      label: 'Order Paid',
      terminal: true,
      uiStepSchema: { stepType: 'receipt', title: 'Order confirmed & stock committed' },
      transitions: [],
    },
    Cancelled: {
      id: 'Cancelled',
      label: 'Cancelled',
      terminal: true,
      uiStepSchema: { stepType: 'cancelled', title: 'Reservation released' },
      transitions: [],
    },
  },
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const STUDIO_TEMPLATES: StudioTemplate[] = [
  {
    id: 'rideshare',
    name: 'Ride-Share',
    tagline: 'MetroRide · surge pricing, 20% hold buffer, live metering',
    docsSlug: 'recipes/surge-pricing',
    product: metrorideStandardProduct,
    ruleSet: metrorideRuleSet,
    workflow: metrorideWorkflow,
    defaultMetrics: { distanceMiles: 4, durationMinutes: 12 },
  },
  {
    id: 'coworking',
    name: 'Coworking Pass',
    tagline: 'DeskFlow · time-slot tiers, early-bird discount, instant pay',
    docsSlug: 'concepts/domain-modeling',
    product: coworkingProduct,
    ruleSet: coworkingRuleSet,
    workflow: coworkingWorkflow,
    defaultMetrics: {},
  },
  {
    id: 'rental',
    name: 'Equipment Rental',
    tagline: 'TrailGear · hourly kayak rate, 25% deposit hold, add-ons',
    docsSlug: 'recipes/deposits-and-holds',
    product: rentalProduct,
    ruleSet: rentalRuleSet,
    workflow: rentalWorkflow,
    defaultMetrics: { rentalHours: 2 },
  },
  {
    id: 'retail',
    name: 'Retail w/ Stock',
    tagline: 'AeroRun · limited SKU reservation, commit & release',
    docsSlug: 'recipes/limited-stock',
    product: retailProduct,
    ruleSet: retailRuleSet,
    workflow: retailWorkflow,
    stockSeeds: { 'AERO-RUN-001': 12 },
    defaultMetrics: {},
  },
];

export function getStudioTemplate(id: string | null | undefined): StudioTemplate | undefined {
  return STUDIO_TEMPLATES.find((tpl) => tpl.id === id);
}

export function cloneTemplateWorkspace(template: StudioTemplate): {
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
} {
  return {
    product: clone(template.product),
    ruleSet: clone(template.ruleSet),
    workflow: clone(template.workflow),
  };
}
