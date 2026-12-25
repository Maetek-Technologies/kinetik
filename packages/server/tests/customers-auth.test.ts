import { MemoryEventBusAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import type {
  CheckoutWorkflow,
  CreatePaymentHoldInput,
  PaymentAdapter,
  PaymentIntentRecord,
  PhysicalGood,
  RuleSet,
} from '@maetek/kinetik-core';
import { describe, expect, it, vi } from 'vitest';
import {
  createKinetikServer,
  createMultiIdpAuth,
  createOidcJwksVerifier,
  createStaticTokenVerifier,
} from '../src';

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signJwt(
  alg: 'RS256' | 'ES256',
  kid: string,
  privateKey: CryptoKey,
  payload: Record<string, unknown>,
): Promise<string> {
  const header = toBase64Url(JSON.stringify({ alg, typ: 'JWT', kid }));
  const body = toBase64Url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${header}.${body}`);
  const sig = await globalThis.crypto.subtle.sign(
    alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5' } : { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    data,
  );
  return `${header}.${body}.${toBase64Url(new Uint8Array(sig))}`;
}

const sampleProduct: PhysicalGood = {
  id: 'prod_widget',
  tenantId: 'tnt_1',
  slug: 'widget',
  name: 'Widget',
  version: 1,
  archetype: 'physical',
  baseCurrency: 'USD',
  defaultRuleSetId: 'rs_loyalty',
  defaultWorkflowId: 'wf_simple',
  active: true,
  inputSchema: { type: 'object', properties: {} },
  fulfillmentConfig: {
    requiresShipping: false,
    inventoryTracking: false,
  },
};

const loyaltyRuleSet: RuleSet = {
  id: 'rs_loyalty',
  tenantId: 'tnt_1',
  name: 'Loyalty Pricing',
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
      actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base price', amountMinor: 1000 }],
    },
    {
      id: 'platinum_discount',
      name: 'Platinum 20% discount',
      phase: 'modifiers',
      priority: 10,
      enabled: true,
      conditions: {
        all: [{ fact: 'customer.loyaltyTier', operator: 'eq', value: 'platinum' }],
      },
      actions: [
        { type: 'multiply_subtotal', code: 'PLATINUM', label: 'Platinum discount', factor: 0.8 },
      ],
    },
  ],
};

const simpleWorkflow: CheckoutWorkflow = {
  id: 'wf_simple',
  tenantId: 'tnt_1',
  name: 'Simple Hold',
  version: 1,
  initialState: 'Quote',
  states: {
    Quote: {
      id: 'Quote',
      label: 'Quote',
      terminal: false,
      uiStepSchema: { stepType: 'payment_authorization' },
      transitions: [
        {
          event: 'AUTH',
          target: 'Held',
          allowedActors: ['customer'],
          effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
        },
      ],
    },
    Held: {
      id: 'Held',
      label: 'Held',
      terminal: true,
      uiStepSchema: { stepType: 'receipt' },
      transitions: [],
    },
  },
};

describe('Customer profiles & multi-IdP OIDC/JWKS auth', () => {
  it('links Clerk RS256 and Auth0 ES256 identities to one canonical customer, hydrates pricing, and forwards paymentCustomerId', async () => {
    const nowSeconds = Math.floor(Date.parse('2026-12-23T12:00:00Z') / 1000);
    const nowMs = () => nowSeconds * 1000;
    const nowIso = () => '2026-12-23T12:00:00Z';

    const rsaPair = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const ecPair = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );

    const rsaJwk = {
      ...(await globalThis.crypto.subtle.exportKey('jwk', rsaPair.publicKey)),
      kid: 'clerk-1',
      use: 'sig',
      alg: 'RS256',
    };
    const ecJwk = {
      ...(await globalThis.crypto.subtle.exportKey('jwk', ecPair.publicKey)),
      kid: 'auth0-1',
      use: 'sig',
      alg: 'ES256',
    };

    const storage = new MemoryStorageAdapter();
    await storage.saveProduct('tnt_1', sampleProduct);
    await storage.saveRuleSet('tnt_1', loyaltyRuleSet);
    await storage.saveWorkflow('tnt_1', simpleWorkflow);

    const createHoldSpy = vi.fn(
      async (input: CreatePaymentHoldInput): Promise<PaymentIntentRecord> => ({
        id: 'pi_test_1',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        status: 'authorized',
        currency: input.currency,
        authorizedAmountMinor: input.amountMinor,
        capturedAmountMinor: 0,
        refundedAmountMinor: 0,
        paymentMethodId: input.paymentMethodId,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }),
    );
    const payments: PaymentAdapter = {
      createHold: createHoldSpy,
      capture: vi.fn(),
      releaseHold: vi.fn(),
      refund: vi.fn(),
      getPaymentIntent: vi.fn(async () => null),
    };

    const server = createKinetikServer({
      storage,
      payments,
      eventBus: new MemoryEventBusAdapter(),
      now: nowIso,
      auth: createMultiIdpAuth({
        storage,
        now: nowIso,
        providers: [
          createOidcJwksVerifier({
            provider: 'clerk',
            issuer: 'https://clerk.example.com',
            audience: 'kinetik-api',
            jwks: { keys: [rsaJwk] },
            defaultTenantId: 'tnt_1',
            nowMs,
          }),
          createOidcJwksVerifier({
            provider: 'auth0',
            issuer: 'https://auth0.example.com',
            audience: 'kinetik-api',
            jwks: { keys: [ecJwk] },
            defaultTenantId: 'tnt_1',
            nowMs,
          }),
          createStaticTokenVerifier({
            tokens: {
              admin_tok: { tenantId: 'tnt_1', role: 'admin', subject: 'usr_admin' },
            },
          }),
        ],
      }),
    });

    const clerkToken = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_1',
      email: 'alex@example.com',
      email_verified: true,
      name: 'Alex Rivera',
      exp: nowSeconds + 3600,
    });
    const auth0Token = await signJwt('ES256', 'auth0-1', ecPair.privateKey, {
      iss: 'https://auth0.example.com',
      aud: 'kinetik-api',
      sub: 'auth0|alex_1',
      email: 'alex@example.com',
      exp: nowSeconds + 3600,
    });
    const expiredClerkToken = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_1',
      exp: nowSeconds - 300,
    });
    const wrongAudToken = await signJwt('ES256', 'auth0-1', ecPair.privateKey, {
      iss: 'https://auth0.example.com',
      aud: 'other-api',
      sub: 'auth0|alex_1',
      exp: nowSeconds + 3600,
    });

    // Reject expired & wrong audience tokens
    expect(
      (
        await server.app.request('/v1/customers/me', {
          headers: { Authorization: `Bearer ${expiredClerkToken}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await server.app.request('/v1/customers/me', {
          headers: { Authorization: `Bearer ${wrongAudToken}` },
        })
      ).status,
    ).toBe(401);

    // 1. First Clerk login JIT-provisions canonical customer
    const meRes = await server.app.request('/v1/customers/me', {
      headers: { Authorization: `Bearer ${clerkToken}` },
    });
    expect(meRes.status).toBe(200);
    const clerkMe = (
      (await meRes.json()) as {
        data: { customer: { id: string; profile: { displayName?: string } } };
      }
    ).data.customer;
    expect(clerkMe.id).toMatch(/^cust_/);
    expect(clerkMe.profile.displayName).toBe('Alex Rivera');

    // 2. Customer updates profile & savedAddresses, but cannot escalate attributes/status
    const patchForbidden = await server.app.request('/v1/customers/me', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${clerkToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ attributes: { loyaltyTier: 'platinum' } }),
    });
    expect(patchForbidden.status).toBe(403);

    const patchOk = await server.app.request('/v1/customers/me', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${clerkToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: { displayName: 'Alex R.', email: 'alex@example.com' },
        savedAddresses: [
          { id: 'addr_1', label: 'Home', coordinates: { lat: 37.76, lng: -122.41 } },
        ],
      }),
    });
    expect(patchOk.status).toBe(200);

    // 3. Admin links Auth0 identity + sets platinum loyalty tier & Stripe customer ID
    const linkRes = await server.app.request(`/v1/admin/customers/${clerkMe.id}/identities`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'auth0', subject: 'auth0|alex_1' }),
    });
    expect(linkRes.status).toBe(200);

    const adminPatch = await server.app.request(`/v1/admin/customers/${clerkMe.id}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attributes: { loyaltyTier: 'platinum' },
        paymentCustomers: { stripe: 'cus_stripe_alex' },
      }),
    });
    expect(adminPatch.status).toBe(200);

    // 4. Logging in via Auth0 resolves to the EXACT SAME customerId
    const auth0MeRes = await server.app.request('/v1/customers/me', {
      headers: { Authorization: `Bearer ${auth0Token}` },
    });
    const auth0Me = ((await auth0MeRes.json()) as { data: { customer: { id: string } } }).data
      .customer;
    expect(auth0Me.id).toBe(clerkMe.id);

    // 5. Quote automatically hydrates platinum discount (1000 -> 800 minor units)
    const quoteRes = await server.app.request('/v1/quotes', {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth0Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ productSlug: 'widget' }),
    });
    expect(quoteRes.status).toBe(201);
    const quote = (
      (await quoteRes.json()) as { data: { quote: { id: string; result: { totalMinor: number } } } }
    ).data.quote;
    expect(quote.result.totalMinor).toBe(800);

    // 6. Session created via Auth0 is visible via Clerk & forwards Stripe customer ID on payment hold
    const sessRes = await server.app.request('/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth0Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteId: quote.id }),
    });
    const sessionId = ((await sessRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    const authHold = await server.app.request(`/v1/checkout/sessions/${sessionId}/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${clerkToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'AUTH', payload: { paymentMethodId: 'pm_card_1' } }),
    });
    expect(authHold.status).toBe(200);
    expect(createHoldSpy).toHaveBeenCalledWith(
      expect.objectContaining({ paymentCustomerId: 'cus_stripe_alex', amountMinor: 800 }),
    );

    const listRes = await server.app.request('/v1/checkout/sessions', {
      headers: { Authorization: `Bearer ${clerkToken}` },
    });
    const sessions = ((await listRes.json()) as { data: { sessions: Array<{ id: string }> } }).data
      .sessions;
    expect(sessions.map((s) => s.id)).toContain(sessionId);

    // 7. Identity conflict returns 409; suspended customer returns 403
    const otherCust = await server.app.request('/v1/admin/customers', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'cust_other' }),
    });
    expect(otherCust.status).toBe(201);
    const conflictRes = await server.app.request('/v1/admin/customers/cust_other/identities', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'auth0', subject: 'auth0|alex_1' }),
    });
    expect(conflictRes.status).toBe(409);

    await server.app.request(`/v1/admin/customers/${clerkMe.id}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'suspended' }),
    });
    const suspendedRes = await server.app.request('/v1/customers/me', {
      headers: { Authorization: `Bearer ${auth0Token}` },
    });
    expect(suspendedRes.status).toBe(403);
  });

  async function createRsaVerifierSetup(options?: { requireExpiration?: boolean }) {
    const nowSeconds = Math.floor(Date.parse('2026-12-23T12:00:00Z') / 1000);
    const nowMs = () => nowSeconds * 1000;
    const nowIso = () => '2026-12-23T12:00:00Z';

    const rsaPair = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const rsaJwk = {
      ...(await globalThis.crypto.subtle.exportKey('jwk', rsaPair.publicKey)),
      kid: 'clerk-1',
      use: 'sig',
      alg: 'RS256',
    };

    const verifier = createOidcJwksVerifier({
      provider: 'clerk',
      issuer: 'https://clerk.example.com',
      audience: 'kinetik-api',
      jwks: { keys: [rsaJwk] },
      defaultTenantId: 'tnt_1',
      requireExpiration: options?.requireExpiration,
      nowMs,
    });

    return { nowSeconds, nowIso, rsaPair, verifier };
  }

  it('rejects OIDC tokens without an exp claim by default', async () => {
    const { nowIso, rsaPair, verifier } = await createRsaVerifierSetup();

    const tokenWithoutExp = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_no_exp',
    });

    const req = new Request('https://api.example.com/v1/customers/me', {
      headers: { Authorization: `Bearer ${tokenWithoutExp}` },
    });
    expect(await verifier.verify(req)).toBeNull();

    const storage = new MemoryStorageAdapter();
    const server = createKinetikServer({
      storage,
      payments: {
        createHold: vi.fn(),
        capture: vi.fn(),
        releaseHold: vi.fn(),
        refund: vi.fn(),
        getPaymentIntent: vi.fn(async () => null),
      },
      eventBus: new MemoryEventBusAdapter(),
      now: nowIso,
      auth: createMultiIdpAuth({
        storage,
        now: nowIso,
        providers: [verifier],
      }),
    });

    const res = await server.app.request('/v1/customers/me', {
      headers: { Authorization: `Bearer ${tokenWithoutExp}` },
    });
    expect(res.status).toBe(401);
  });

  it('rejects OIDC tokens with non-finite or string exp', async () => {
    const { nowSeconds, rsaPair, verifier } = await createRsaVerifierSetup();
    const { verifier: verifierRelaxed } = await createRsaVerifierSetup({
      requireExpiration: false,
    });

    const stringExpToken = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_str_exp',
      exp: String(nowSeconds + 3600),
    });
    const nullExpToken = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_null_exp',
      exp: null,
    });

    for (const badToken of [stringExpToken, nullExpToken]) {
      const req = new Request('https://api.example.com/v1/customers/me', {
        headers: { Authorization: `Bearer ${badToken}` },
      });
      expect(await verifier.verify(req)).toBeNull();
      // Even when requireExpiration is false, a present but invalid exp must be rejected
      expect(await verifierRelaxed.verify(req)).toBeNull();
    }
  });

  it('allows missing exp only when requireExpiration is explicitly false', async () => {
    const { rsaPair, verifier } = await createRsaVerifierSetup({ requireExpiration: false });

    const tokenWithoutExp = await signJwt('RS256', 'clerk-1', rsaPair.privateKey, {
      iss: 'https://clerk.example.com',
      aud: 'kinetik-api',
      sub: 'clerk_user_no_exp',
    });

    const req = new Request('https://api.example.com/v1/customers/me', {
      headers: { Authorization: `Bearer ${tokenWithoutExp}` },
    });
    expect(await verifier.verify(req)).toEqual(
      expect.objectContaining({
        provider: 'clerk',
        subject: 'clerk_user_no_exp',
        tenantId: 'tnt_1',
        role: 'customer',
      }),
    );
  });
});
