import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  WorkflowActorRoleSchema,
  validateCustomer,
  validateProduct,
  validateRuleSet,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import {
  type KinetikAuthRole,
  createKinetikServer,
  createMultiIdpAuth,
  createOidcJwksVerifier,
  createStaticTokenVerifier,
  isAuditReadRole,
  isBackOfficeRole,
} from '../src';
import { TENANT, workflow } from './harness';

function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signEs256Jwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const encodedHeader = toBase64Url(JSON.stringify(header));
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signingInput = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    signingInput,
  );
  return `${encodedHeader}.${encodedPayload}.${toBase64Url(new Uint8Array(signature))}`;
}

async function setupAuditorServer(options?: {
  authorizeSession?: Parameters<typeof createKinetikServer>[0]['authorizeSession'];
}) {
  const nowIso = '2026-12-25T10:00:00.000Z';
  const nowMs = Date.parse(nowIso);
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    requiresAction: () => true,
  });
  const eventBus = new MemoryEventBusAdapter();

  await storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'rs_1',
      tenantId: TENANT,
      name: 'Standard',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'r1',
          name: 'Base',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 5000 }],
        },
      ],
    }),
  );

  await storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'prod_1',
      tenantId: TENANT,
      slug: 'ride',
      name: 'Ride',
      archetype: 'physical',
      baseCurrency: 'USD',
      defaultRuleSetId: 'rs_1',
      defaultWorkflowId: 'wf_1',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: { requiresShipping: false, inventoryTracking: true, sku: 'RIDE-1' },
    }),
  );
  await storage.setStockOnHand(TENANT, 'RIDE-1', 10);

  await storage.saveWorkflow(TENANT, workflow('wf_1', [{ type: 'CAPTURE_PAYMENT' }]));

  await storage.saveCustomer(
    TENANT,
    validateCustomer({
      id: 'cust_alice',
      tenantId: TENANT,
      status: 'active',
      profile: { displayName: 'Alice', email: 'alice@example.com' },
      identities: [{ provider: 'static', subject: 'alice', linkedAt: nowIso }],
      attributes: {},
      paymentCustomers: {},
      savedAddresses: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    }),
  );

  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const oidcToken = await signEs256Jwt(
    keyPair.privateKey,
    { alg: 'ES256', kid: 'aud-key-1', typ: 'JWT' },
    {
      iss: 'https://idp.example.com',
      aud: 'kinetik-api',
      sub: 'oidc-auditor-1',
      role: 'auditor',
      tenantId: TENANT,
      exp: Math.floor(nowMs / 1000) + 3600,
    },
  );

  const staticTokens: Record<string, { role: KinetikAuthRole; tenantId: string; subject: string }> =
    {
      'tok-admin': { role: 'admin', tenantId: TENANT, subject: 'admin-1' },
      'tok-auditor': { role: 'auditor', tenantId: TENANT, subject: 'auditor-1' },
      'tok-auditor-other': { role: 'auditor', tenantId: 'tnt_other', subject: 'auditor-2' },
      'tok-alice': { role: 'customer', tenantId: TENANT, subject: 'alice' },
      'tok-operator': { role: 'operator', tenantId: TENANT, subject: 'op-1' },
    };

  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => nowIso,
    authorizeSession: options?.authorizeSession,
    auth: createMultiIdpAuth({
      storage,
      providers: [
        createStaticTokenVerifier({ tokens: staticTokens }),
        createOidcJwksVerifier({
          provider: 'corp-oidc',
          issuer: 'https://idp.example.com',
          audience: 'kinetik-api',
          jwks: { keys: [{ ...publicJwk, kid: 'aud-key-1', use: 'sig', alg: 'ES256' }] },
          nowMs: () => nowMs,
          mapClaims: (claims) => ({
            tenantId: String(claims.tenantId),
            role: claims.role as KinetikAuthRole,
          }),
        }),
      ],
    }),
  });

  async function req(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    return server.app.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  // Seed one quote and one session owned by alice
  const quoteRes = await req('tok-alice', 'POST', '/v1/quotes', {
    productId: 'prod_1',
    inputs: {},
  });
  expect(quoteRes.status).toBe(201);
  const quoteJson = (await quoteRes.json()) as { data: { quote: { id: string } } };
  const quoteId = quoteJson.data.quote.id;

  const sessionRes = await req('tok-alice', 'POST', '/v1/checkout/sessions', { quoteId });
  expect(sessionRes.status).toBe(201);
  const sessionJson = (await sessionRes.json()) as { data: { session: { id: string } } };
  const sessionId = sessionJson.data.session.id;

  // Trigger a requires_action pending payment so we can assert auditor never sees clientSecret
  const payRes = await req('tok-alice', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
    event: 'PAY',
    payload: {},
  });
  expect(payRes.status).toBe(402);

  return { server, storage, req, quoteId, sessionId, oidcToken };
}

describe('auditor role', () => {
  it('keeps WorkflowActorRoleSchema unchanged and exposes strict role helpers', () => {
    expect(WorkflowActorRoleSchema.safeParse('auditor').success).toBe(false);
    expect(isBackOfficeRole('admin')).toBe(true);
    expect(isBackOfficeRole('system')).toBe(true);
    expect(isBackOfficeRole('auditor')).toBe(false);
    expect(isBackOfficeRole('operator')).toBe(false);
    expect(isBackOfficeRole('customer')).toBe(false);

    expect(isAuditReadRole('admin')).toBe(true);
    expect(isAuditReadRole('system')).toBe(true);
    expect(isAuditReadRole('auditor')).toBe(true);
    expect(isAuditReadRole('operator')).toBe(false);
    expect(isAuditReadRole('customer')).toBe(false);
  });

  it('allows auditor on all read-only admin, session, quote, and admin SSE endpoints (static and OIDC)', async () => {
    const { storage, req, quoteId, sessionId, oidcToken } = await setupAuditorServer();

    const readPaths = [
      '/v1/admin/products',
      '/v1/admin/rulesets',
      '/v1/admin/rulesets/rs_1/versions',
      '/v1/admin/rulesets/rs_1/versions/1',
      '/v1/admin/workflows',
      '/v1/admin/workflows/wf_1/versions',
      '/v1/admin/workflows/wf_1/versions/1',
      '/v1/admin/inventory',
      '/v1/admin/inventory/RIDE-1',
      '/v1/admin/customers',
      '/v1/admin/customers/cust_alice',
      '/v1/admin/reconciliation',
      '/v1/admin/reports/sessions',
      '/v1/catalog/products/ride',
      '/v1/checkout/sessions',
      `/v1/checkout/sessions/${sessionId}`,
      `/v1/checkout/sessions/${sessionId}/audit`,
      `/v1/quotes/${quoteId}`,
    ];

    for (const path of readPaths) {
      const res = await req('tok-auditor', 'GET', path);
      expect(res.status, `expected 200 for GET ${path}`).toBe(200);
    }

    // Verify OIDC-issued auditor token also works and neither creates a Customer record
    const oidcReport = await req(oidcToken, 'GET', '/v1/admin/reports/sessions');
    expect(oidcReport.status).toBe(200);
    expect(await storage.getCustomerById(TENANT, 'auditor-1')).toBeNull();
    expect(await storage.getCustomerById(TENANT, 'oidc-auditor-1')).toBeNull();

    // Auditor receives no availableTransitions and no clientSecret on pendingPayment
    const detail = (await (
      await req('tok-auditor', 'GET', `/v1/checkout/sessions/${sessionId}`)
    ).json()) as {
      data: {
        availableTransitions: unknown[];
        pendingPayment: { clientSecret?: string } | null;
      };
    };
    expect(detail.data.availableTransitions).toEqual([]);
    expect(detail.data.pendingPayment?.clientSecret).toBeUndefined();

    // Admin and session SSE streams succeed with initial snapshot frame
    const adminStreamRes = await req('tok-auditor', 'GET', '/v1/admin/events/stream');
    expect(adminStreamRes.status).toBe(200);
    expect(adminStreamRes.headers.get('content-type')).toContain('text/event-stream');
    const adminReader = adminStreamRes.body?.getReader();
    let adminText = '';
    while (!adminText.includes('tenant.snapshot')) {
      const chunk = await adminReader?.read();
      if (!chunk || chunk.done) {
        break;
      }
      adminText += new TextDecoder().decode(chunk.value);
    }
    expect(adminText).toContain('tenant.snapshot');
    await adminReader?.cancel();

    const sessionStreamRes = await req(
      'tok-auditor',
      'GET',
      `/v1/checkout/sessions/${sessionId}/stream`,
    );
    expect(sessionStreamRes.status).toBe(200);
    expect(sessionStreamRes.headers.get('content-type')).toContain('text/event-stream');
    const sessionReader = sessionStreamRes.body?.getReader();
    const sessionFirst = await sessionReader?.read();
    expect(new TextDecoder().decode(sessionFirst?.value)).toContain('session.snapshot');
    await sessionReader?.cancel();

    // Cross-tenant isolation still enforced
    const crossTenant = await req('tok-auditor-other', 'GET', '/v1/admin/products', undefined, {
      'X-Kinetik-Tenant': TENANT,
    });
    expect(crossTenant.status).toBe(403);
  });

  it('refuses auditor with 403 on operator stream and every mutating route', async () => {
    const { req, quoteId, sessionId } = await setupAuditorServer();

    const deniedCalls: Array<[string, string, unknown?]> = [
      ['GET', '/v1/operator/events/stream'],
      ['POST', '/v1/admin/products', { id: 'p2' }],
      ['POST', '/v1/admin/rulesets', { id: 'rs2' }],
      ['POST', '/v1/admin/workflows', { id: 'wf2' }],
      ['POST', '/v1/admin/definitions/publish', {}],
      ['PUT', '/v1/admin/inventory/RIDE-1', { onHand: 99 }],
      ['POST', '/v1/admin/inventory/RIDE-1/adjust', { delta: -1 }],
      ['POST', '/v1/admin/reconciliation/run', { dryRun: true }],
      ['POST', '/v1/admin/sweep', { dryRun: true }],
      ['POST', '/v1/admin/customers', { id: 'cust_new' }],
      ['PATCH', '/v1/admin/customers/cust_alice', { status: 'suspended' }],
      ['POST', '/v1/admin/customers/cust_alice/identities', { provider: 'x', subject: 'y' }],
      ['DELETE', '/v1/admin/customers/cust_alice/identities/static/alice'],
      ['POST', '/v1/admin/customers/cust_alice/payment-customer', {}],
      ['POST', `/v1/admin/sessions/${sessionId}/replay`, {}],
      ['PATCH', `/v1/admin/sessions/${sessionId}/metadata`, { metadata: { test: true } }],
      ['POST', '/v1/quotes', { productId: 'prod_1', inputs: {} }],
      ['POST', '/v1/checkout/sessions', { quoteId }],
      ['POST', `/v1/checkout/sessions/${sessionId}/events`, { event: 'CANCEL', payload: {} }],
      ['POST', `/v1/checkout/sessions/${sessionId}/payment/confirm`, {}],
      [
        'POST',
        `/v1/checkout/sessions/${sessionId}/telemetry`,
        { coordinates: { lat: 37.7, lng: -122.4 } },
      ],
      ['PATCH', '/v1/customers/me', { profile: { displayName: 'Nope' } }],
      ['POST', '/v1/customers/me/payment-customer', {}],
    ];

    for (const [method, path, body] of deniedCalls) {
      const res = await req('tok-auditor', method, path, body);
      expect(res.status, `expected 403 for ${method} ${path}`).toBe(403);
    }
  });

  it('still honors authorizeSession restrictions for auditor', async () => {
    const { req, sessionId } = await setupAuditorServer({
      authorizeSession: ({ auth }) => auth.role !== 'auditor',
    });
    const res = await req('tok-auditor', 'GET', `/v1/checkout/sessions/${sessionId}`);
    expect(res.status).toBe(404);
  });

  it('never resolves or auto-provisions a Customer row for an auditor identity even with customerId', async () => {
    const storage = new MemoryStorageAdapter();
    const auth = createMultiIdpAuth({
      storage,
      autoProvisionCustomers: true,
      providers: [
        createStaticTokenVerifier({
          provider: 'static',
          tokens: {
            'tok-misconfig-auditor': {
              tenantId: TENANT,
              role: 'auditor',
              subject: 'aud_misconfig',
              customerId: 'cust_should_not_exist',
            },
          },
        }),
      ],
    });
    const ctx = await auth.verifyRequest(
      new Request('http://api.local/v1/admin/reconciliation', {
        headers: { Authorization: 'Bearer tok-misconfig-auditor' },
      }),
    );
    expect(ctx?.role).toBe('auditor');
    expect(await storage.getCustomerById(TENANT, 'cust_should_not_exist')).toBeNull();
  });
});
