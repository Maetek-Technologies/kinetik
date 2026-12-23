export interface DocSection {
  id: string;
  title: string;
  category: string;
  summary: string;
  code: string;
  bullets: string[];
}

export const DOC_SECTIONS: DocSection[] = [
  {
    id: 'quickstart',
    title: 'Quickstart',
    category: 'Getting Started',
    summary:
      'Spin up a Web-Standard Kinetik server in minutes using in-memory adapters and swap in Postgres/Stripe when ready for production.',
    bullets: [
      'Zero process.env coupling — pass adapters and auth hooks explicitly.',
      'Runs on Node.js, Bun, Deno, and Cloudflare Workers via standard Request/Response.',
      'Built-in Idempotency-Key replay and Server-Sent Events streaming.',
    ],
    code: `import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { createKinetikServer } from '@maetek/kinetik-server';

const kinetik = createKinetikServer({
  storage: new MemoryStorageAdapter(),
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  auth: {
    verifyRequest: async () => ({
      userId: 'usr_1',
      role: 'customer',
      tenantId: 'tnt_default',
    }),
  },
});

export default { port: 4000, fetch: kinetik.fetch };`,
  },
  {
    id: 'core-schemas',
    title: '@maetek/kinetik-core Product Schemas',
    category: 'Core Engine',
    summary:
      'Model static physical SKUs, ephemeral on-demand services, time-slotted resources, and digital entitlements with tenant-defined JSON Schema inputs.',
    bullets: [
      'Archetypes: physical, on_demand_service, time_slot_resource, digital.',
      'Custom inputSchema validates both backend requests and DynamicProductConfigurator.',
      'Zero Node-only runtime dependencies — only zod.',
    ],
    code: `import { validateProduct, validateProductInputs } from '@maetek/kinetik-core';

const ride = validateProduct({
  id: 'prod_std',
  tenantId: 'tnt_metroride',
  slug: 'metroride-standard',
  name: 'MetroRide Standard',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  active: true,
  inputSchema: {
    type: 'object',
    required: ['origin', 'destination', 'vehicleTier'],
    properties: {
      origin: { type: 'object', format: 'coordinates', properties: {} },
      destination: { type: 'object', format: 'coordinates', properties: {} },
      vehicleTier: { type: 'string', enum: ['standard', 'xl'] },
    },
  },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: true,
    supportsLiveMetering: true,
  },
});`,
  },
  {
    id: 'pricing-pipeline',
    title: 'Deterministic Pricing Pipeline',
    category: 'Core Engine',
    summary:
      'Pure stateless evaluator running eligibility, base_rate, modifiers, and fees_and_taxes in integer minor units with an auditable rule execution trace.',
    bullets: [
      'Rejections fail fast in phase 1 and skip pricing phases 2–4.',
      'Deterministic banker (half_even) or half_up rounding prevents float drift.',
      'Supports geospatial operators (within_polygon, within_radius_km).',
    ],
    code: `import { evaluatePricing } from '@maetek/kinetik-core';

const quote = evaluatePricing(product, cartContext, envContext, ruleSet);
if (quote.eligible) {
  console.log(quote.subtotalMinor, quote.totalMinor, quote.lineItems);
} else {
  console.log(quote.rejections);
}`,
  },
  {
    id: 'state-machine',
    title: 'Checkout State Machines',
    category: 'Core Engine',
    summary:
      'Define linear retail flows (Cart → Pay → Receipt) or multi-stage service fulfillment graphs (Quote → PreAuthHold → DispatchMatch → InProgressMetering → FinalCaptureAndTip).',
    bullets: [
      '8-rule structural validator catches dangling targets, orphan states, and loops.',
      'Enforces allowed actor roles, payload JSON Schemas, guards, and idempotency.',
      'Emits ordered onExit, transition, and onEnter side effects.',
    ],
    code: `import { transitionSession, validateWorkflow } from '@maetek/kinetik-core';

validateWorkflow(workflow);
const next = transitionSession(workflow, session, {
  event: 'AUTHORIZE_PAYMENT',
  actor: { id: 'usr_1', role: 'customer' },
  payload: { paymentMethodId: 'pm_card' },
  idempotencyKey: 'idem_001',
  timestamp: new Date().toISOString(),
});`,
  },
  {
    id: 'server-api',
    title: 'REST & SSE API Reference',
    category: 'Server',
    summary:
      'Tenant-scoped HTTP and Server-Sent Events routes returning consistent { ok, data } / { ok, error } envelopes.',
    bullets: [
      'Admin: POST/GET /v1/admin/products, /v1/admin/rulesets, /v1/admin/workflows.',
      'Runtime: GET /v1/catalog/products/:slug, POST /v1/quotes, POST /v1/checkout/sessions.',
      'Live: POST /v1/checkout/sessions/:id/events, /telemetry, GET /stream (SSE).',
    ],
    code: `// Dispatch an idempotent transition event with @maetek/kinetik-client
await client.dispatchEvent(sessionId, {
  event: 'TRIP_COMPLETED',
  payload: { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 },
});`,
  },
  {
    id: 'adapters-payments',
    title: 'Postgres & Stripe Adapters',
    category: 'Production',
    summary:
      'Swap in Drizzle ORM + PostgreSQL (with PostGIS helpers) and Stripe PaymentIntents (manual holds + automatic incremental authorization) without changing domain logic.',
    bullets: [
      '@maetek/kinetik-adapter-postgres: composite tenant keys, idempotency table, WKT/PostGIS helpers.',
      '@maetek/kinetik-payment-stripe: manual-capture holds, auto incrementAuthorization, refunds, webhooks.',
      'Shared contract tests verify parity with @maetek/kinetik-adapter-memory.',
    ],
    code: `import { PostgresStorageAdapter } from '@maetek/kinetik-adapter-postgres';
import { StripePaymentAdapter } from '@maetek/kinetik-payment-stripe';

const storage = new PostgresStorageAdapter({ db });
const payments = new StripePaymentAdapter({ apiKey: stripeSecretKey });`,
  },
  {
    id: 'tauri-ecosystem',
    title: 'React, UI & Tauri v2 Apps',
    category: 'Client SDK',
    summary:
      'Ship dynamic desktop and mobile apps with @maetek/kinetik-react hooks, @maetek/kinetik-ui schema-driven components, and the shared tauri-plugin-kinetik Rust offline queue.',
    bullets: [
      'apps/customer-app (build.kinetik.customer): responsive rider storefront + RouteCanvas.',
      'apps/operator-app (build.kinetik.operator): driver console + offline queue auto-flush.',
      'apps/studio-app (build.kinetik.studio): visual authoring workspace for studio.kinetik.build.',
    ],
    code: `import { KinetikProvider } from '@maetek/kinetik-react';
import { CheckoutOrchestrator } from '@maetek/kinetik-ui';

export function BookingScreen({ sessionId }: { sessionId: string }) {
  return (
    <KinetikProvider client={client} tenantId="tnt_metroride">
      <CheckoutOrchestrator sessionId={sessionId} />
    </KinetikProvider>
  );
}`,
  },
];
