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
      'Spin up a runnable Node.js Kinetik server in 5 minutes with in-memory adapters, built-in CORS for Studio, and a complete $25 checkout.',
    bullets: [
      'Install: pnpm add @maetek/kinetik-core @maetek/kinetik-server @maetek/kinetik-adapter-memory @maetek/kinetik-client @hono/node-server',
      'Pass cors: true during development so studio.kinetik.build can publish to http://localhost:4000.',
      'Swap in @maetek/kinetik-adapter-postgres and @maetek/kinetik-payment-stripe for production.',
    ],
    code: `import { serve } from '@hono/node-server';
import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { createKinetikClient } from '@maetek/kinetik-client';
import { createKinetikServer } from '@maetek/kinetik-server';

const kinetik = createKinetikServer({
  storage: new MemoryStorageAdapter(),
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  cors: true, // Allows Kinetik Studio to publish to http://localhost:4000
  auth: {
    verifyRequest: (req) => {
      const token = req.headers.get('Authorization')?.replace('Bearer ', '');
      if (token === 'admin_token') return { userId: 'usr_admin', role: 'admin', tenantId: 'tnt_demo' };
      if (token === 'customer_token') return { userId: 'usr_cust', role: 'customer', tenantId: 'tnt_demo' };
      return null;
    },
  },
});

serve({ fetch: kinetik.fetch, port: 4000 }, async () => {
  const admin = createKinetikClient({
    baseUrl: 'http://localhost:4000',
    tenantId: 'tnt_demo',
    getAuthToken: () => 'admin_token',
  });
  await admin.admin.upsertProduct({
    id: 'prod_pass',
    tenantId: 'tnt_demo',
    slug: 'day-pass',
    name: 'Coworking Day Pass',
    archetype: 'digital',
    baseCurrency: 'USD',
    defaultRuleSetId: 'rs_pass',
    defaultWorkflowId: 'wf_retail',
    active: true,
    inputSchema: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } },
    fulfillmentConfig: { deliveryMethod: 'email' },
  });
  await admin.admin.upsertRuleSet({
    id: 'rs_pass',
    tenantId: 'tnt_demo',
    name: 'Flat $25 Pass',
    version: 1,
    currency: 'USD',
    roundingMode: 'half_even',
    rules: [{ id: 'base', name: 'Base', phase: 'base_rate', priority: 1, enabled: true, conditions: {}, actions: [{ type: 'add_fixed', code: 'BASE', label: 'Day Pass', amountMinor: 2500 }] }],
  });
  await admin.admin.upsertWorkflow({
    id: 'wf_retail',
    tenantId: 'tnt_demo',
    name: 'Linear Checkout',
    version: 1,
    initialState: 'Quote',
    states: {
      Quote: {
        id: 'Quote', label: 'Quote', terminal: false,
        uiStepSchema: { stepType: 'payment_authorization' },
        transitions: [{ event: 'SUBMIT_PAYMENT', target: 'Receipt', allowedActors: ['customer'], effects: [{ type: 'CAPTURE_PAYMENT' }] }],
      },
      Receipt: { id: 'Receipt', label: 'Receipt', terminal: true, uiStepSchema: { stepType: 'receipt' }, transitions: [] },
    },
  });

  const customer = createKinetikClient({
    baseUrl: 'http://localhost:4000',
    tenantId: 'tnt_demo',
    getAuthToken: () => 'customer_token',
  });
  const { quote } = await customer.createQuote({ productSlug: 'day-pass', inputs: { email: 'dev@kinetik.build' } });
  const { session } = await customer.createSession({ quoteId: quote.id });
  const done = await customer.dispatchEvent(session.id, { event: 'SUBMIT_PAYMENT', payload: { paymentMethodId: 'pm_card_visa' } });
  console.log(done.toState, done.session.context.capturedAmountMinor); // Receipt 2500
});`,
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
      'Admin: POST/GET /v1/admin/products, /v1/admin/rulesets, /v1/admin/workflows, /v1/admin/inventory.',
      'Runtime: GET /v1/catalog/products/:slug, POST /v1/quotes, POST /v1/checkout/sessions, GET /v1/checkout/sessions (listSessions with state/status/customerId/operatorId/limit).',
      'Live & Payments: POST /v1/checkout/sessions/:id/events, /payment/confirm, /telemetry, GET /stream (SSE), POST /v1/webhooks/payments.',
    ],
    code: `// Discover active dispatch offers (customers are automatically pinned to their own userId)
const { sessions } = await client.listSessions({ state: 'PreAuthHold', status: 'active' });

// Dispatch an idempotent transition event with @maetek/kinetik-client
await client.dispatchEvent(sessionId, {
  event: 'TRIP_COMPLETED',
  payload: { actualDistanceMiles: 5.5, actualDurationMinutes: 16, tipMinor: 500 },
});`,
  },
  {
    id: 'payments-3ds-inventory',
    title: '3-D Secure, Webhooks, Inventory & Versioning',
    category: 'Production',
    summary:
      'Built-in payment safety guarantees including at-most-once transition leases, 3-D Secure authentication, signature-verified webhooks, atomic inventory holds, and immutable workflow/ruleset versions.',
    bullets: [
      '3-D Secure returns 402 PAYMENT_ACTION_REQUIRED with pendingPayment; call confirmPayment() or wire POST /v1/webhooks/payments.',
      'Inventory effects: RESERVE_INVENTORY, COMMIT_INVENTORY, and RELEASE_INVENTORY protect tracked physical SKUs.',
      'Active checkouts stay pinned to session.workflowVersion and final quotes use quote.ruleSetVersion.',
    ],
    code: `// After stripe.handleNextAction({ clientSecret }) completes:
const { session } = await client.confirmPayment(sessionId);

// Track stock for a physical SKU before reserving in a workflow:
await admin.admin.setStock('AERO-RUN-001', 50);`,
  },
  {
    id: 'adapters-payments',
    title: 'Postgres & Stripe Adapters',
    category: 'Production',
    summary:
      'Swap in Drizzle ORM + PostgreSQL (with PostGIS helpers) and Stripe PaymentIntents (manual holds with incremental auth, overcapture, hold buffers, and shortfall tracking) without changing domain logic.',
    bullets: [
      '@maetek/kinetik-adapter-postgres: composite tenant keys, idempotency table, WKT/PostGIS helpers.',
      '@maetek/kinetik-payment-stripe: requests incremental auth & overcapture if_available, checks eligibility on latest_charge, and falls back via onExceededHold.',
      'Pair metered flows with holdBufferPercent (e.g. 20) — Stripe limits incremental auth/overcapture by plan (IC+), card network, and MCC, and increases do not extend the ~7-day hold window.',
      'Shared contract tests verify parity with @maetek/kinetik-adapter-memory.',
    ],
    code: `import { PostgresStorageAdapter } from '@maetek/kinetik-adapter-postgres';
import { StripePaymentAdapter } from '@maetek/kinetik-payment-stripe';

const storage = new PostgresStorageAdapter({ db });
const payments = new StripePaymentAdapter({
  apiKey: stripeSecretKey,
  autoIncrementAuthorization: true,
  allowOvercapture: true,
  onExceededHold: 'capture_authorized', // or 'fail' (HTTP 402)
});`,
  },
  {
    id: 'tauri-ecosystem',
    title: 'React, UI & Tauri v2 Apps',
    category: 'Client SDK',
    summary:
      'Ship dynamic desktop and mobile apps with @maetek/kinetik-react hooks, @maetek/kinetik-ui schema-driven components, and the shared tauri-plugin-kinetik Rust offline queue.',
    bullets: [
      'useCheckoutSessions({ state, status, pollIntervalMs }) powers operator dispatch queues and trip history.',
      'apps/customer-app (build.kinetik.customer) & apps/operator-app (build.kinetik.operator) use target="mobile".',
      'apps/studio-app (build.kinetik.studio) uses target="desktop" with @maetek/kinetik-tokens/tokens.css.',
    ],
    code: `import { KinetikProvider, useCheckoutSessions } from '@maetek/kinetik-react';
import { CheckoutOrchestrator, KinetikTargetProvider } from '@maetek/kinetik-ui';

export function BookingScreen({ sessionId }: { sessionId: string }) {
  return (
    <KinetikTargetProvider target="mobile">
      <KinetikProvider client={client} tenantId="tnt_metroride">
        <CheckoutOrchestrator sessionId={sessionId} />
      </KinetikProvider>
    </KinetikTargetProvider>
  );
}`,
  },
  {
    id: 'tokens-brand',
    title: 'Design Tokens & Brand System (@maetek/kinetik-tokens)',
    category: 'Agent-First',
    summary:
      'Zero-dependency W3C design tokens, platform sub-marks, and CSS, SwiftUI, Jetpack Compose, SVG, and ANSI emitters shared across every runtime.',
    bullets: [
      'Brand sub-marks: Web (#00C6FF), Desktop (#0052FF), Mobile (#FF5500), Agent (#7B2CBF).',
      'Subpath exports: @maetek/kinetik-tokens/tokens.css and ./tokens.json.',
      'Target density presets enforce >= 48px touch targets on mobile.',
    ],
    code: `import '@maetek/kinetik-tokens/tokens.css';
import { BRAND_SUBMARKS, emitSwiftUiTokens } from '@maetek/kinetik-tokens';

const mobileHex = BRAND_SUBMARKS.mobile.hex; // "#FF5500"
const swiftCode = emitSwiftUiTokens();`,
  },
  {
    id: 'adaptive-ui',
    title: 'Adaptive UI & Layout Archetypes (@maetek/kinetik-ui)',
    category: 'Agent-First',
    summary:
      'Write screens once with Kinetik.* primitives and validate platform layout blueprints with the zero-React @maetek/kinetik-ui/archetypes contract.',
    bullets: [
      'Kinetik.Page, DataGrid, Action, Sheet, and StatusBanner adapt across web, desktop, and mobile.',
      'safeValidateScreenArchetype() catches cross-platform mismatches before build time.',
      'KinetikTargetProvider sets data-kinetik-target and data-kinetik-theme automatically.',
    ],
    code: `import { Kinetik } from '@maetek/kinetik-ui';
import { safeValidateScreenArchetype } from '@maetek/kinetik-ui/archetypes';

<Kinetik.TargetProvider target="mobile">
  <Kinetik.Page title="Dispatch">
    <Kinetik.Action fab label="Go Online" onClick={() => {}} />
  </Kinetik.Page>
</Kinetik.TargetProvider>;`,
  },
  {
    id: 'cli-mcp',
    title: 'Agent-First CLI & MCP Server (@maetek/kinetik-cli)',
    category: 'Agent-First',
    summary:
      'Scaffold multi-target screens, compile tokens, validate domain JSON, simulate pricing/workflows in-process, and expose grounded MCP tools to coding agents.',
    bullets: [
      'Every CLI command supports --json for pure machine-readable stdout.',
      'kinetik mcp exposes 7 tools and 3 resources over stdio JSON-RPC 2.0.',
      'Includes a bundled Agent Skill at skill/SKILL.md and kinetik.config.json manifest schema.',
    ],
    code: `npx @maetek/kinetik-cli validate --json
npx @maetek/kinetik-cli simulate --input sim.json --json
npx @maetek/kinetik-cli generate screen trip-history --targets web,desktop,mobile --json
npx @maetek/kinetik-cli mcp`,
  },
  {
    id: 'customers-multi-idp',
    title: 'Customer Profiles & Multi-IdP Auth',
    category: 'Backend',
    summary:
      'Link multiple OIDC Identity Providers (Clerk, Auth0, Entra ID, Cognito, Supabase) to one canonical Kinetik customer with automatic pricing hydration and PSP customer ID forwarding.',
    bullets: [
      'createOidcJwksVerifier() verifies RS256/ES256 JWTs with zero external dependencies using Web Crypto.',
      'createMultiIdpAuth() JIT-provisions and resolves (tenantId, provider, subject) -> customerId across providers.',
      'GET/PATCH /v1/customers/me lets customers manage profile and savedAddresses while locking attributes, status, and paymentCustomers.',
      'useCustomer() in @maetek/kinetik-react exposes profile loading and updates for Web/Tauri apps.',
    ],
    code: `import { createMultiIdpAuth, createOidcJwksVerifier } from '@maetek/kinetik-server';

const auth = createMultiIdpAuth({
  storage,
  providers: [
    createOidcJwksVerifier({
      provider: 'clerk',
      issuer: 'https://your-app.clerk.accounts.dev',
      jwksUri: 'https://your-app.clerk.accounts.dev/.well-known/jwks.json',
      defaultTenantId: 'tnt_demo',
    }),
  ],
});`,
  },
  {
    id: 'eventbus-redis',
    title: 'Distributed Redis Event Bus (@maetek/kinetik-eventbus-redis)',
    category: 'Production',
    summary:
      'Scale real-time SSE checkout streams across multiple server instances using any ioredis- or node-redis-compatible client.',
    bullets: [
      'URI-encoded tenant/session channels with payload verification to prevent cross-tenant spoofing.',
      'Reference-counted subscriptions with serialized async subscribe/unsubscribe.',
      'Zero process.env reads and zero driver lock-in.',
    ],
    code: `import { RedisEventBusAdapter } from '@maetek/kinetik-eventbus-redis';
import Redis from 'ioredis';

const publisher = new Redis(redisUrl);
const eventBus = new RedisEventBusAdapter({
  publisher,
  subscriber: publisher.duplicate(),
});`,
  },
  {
    id: 'self-hosting-deploy',
    title: 'Docker, PostgreSQL & Auto-Deploy',
    category: 'Production',
    summary:
      'Self-host kinetik.build, studio.kinetik.build, and api.kinetik.build behind Traefik with multi-stage Docker images, GHCR auto-deploy, and a dedicated PostgreSQL database.',
    bullets: [
      'deploy/Dockerfile.{web,studio,api} and deploy/docker-compose.prod.yml configure healthchecks, rate limits, and Traefik flushinterval=-1 for unbuffered SSE.',
      'api.kinetik.build requires KINETIK_ADMIN_TOKEN (>= 16 chars) in production and accepts DATABASE_URL, CORS_ORIGINS, and optional STRIPE_SECRET_KEY.',
      '.github/workflows/deploy.yml builds linux/amd64 images to GHCR, rolls out over SSH, and smoke-checks live HTTPS endpoints.',
    ],
    code: `# Roll back to any previous commit SHA on the VPS:
cd /opt/docker/sites/kinetik
IMAGE_TAG=sha-<short-sha> docker compose -f docker-compose.prod.yml pull
IMAGE_TAG=sha-<short-sha> docker compose -f docker-compose.prod.yml up -d`,
  },
];
