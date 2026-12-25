import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutSession,
  type CheckoutWorkflow,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { type KinetikAuthContext, type KinetikServerConfig, createKinetikServer } from '../src';

const TENANT = 'tnt_trust';

const USERS: Record<string, KinetikAuthContext> = {
  admin: { userId: 'usr_admin', role: 'admin', tenantId: TENANT },
  system: { userId: 'usr_system', role: 'system', tenantId: TENANT },
  alice: { userId: 'cust_alice', role: 'customer', tenantId: TENANT },
  bob: { userId: 'cust_bob', role: 'customer', tenantId: TENANT },
  drv_A: { userId: 'drv_A', role: 'operator', tenantId: TENANT },
  drv_B: { userId: 'drv_B', role: 'operator', tenantId: TENANT },
};

interface TestReply {
  status: number;
  body: {
    ok: boolean;
    data: {
      quote?: { id: string; result: { totalMinor: number } };
      session?: CheckoutSession;
      sessions?: CheckoutSession[];
    };
    error?: { code: string; message: string; details?: Record<string, unknown> };
  };
}

function makeSelfClaimWorkflow(id = 'wf_self_claim'): CheckoutWorkflow {
  return validateWorkflow({
    id,
    tenantId: TENANT,
    name: 'Self-Claim Dispatch',
    version: 1,
    initialState: 'OfferOpen',
    states: {
      OfferOpen: {
        id: 'OfferOpen',
        label: 'Offer Open',
        uiStepSchema: { stepType: 'awaiting_assignment' },
        transitions: [
          {
            event: 'CLAIM',
            target: 'Assigned',
            allowedActors: ['operator', 'system', 'admin'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
          {
            event: 'RECLAIM',
            target: 'OfferOpen',
            allowedActors: ['operator', 'system', 'admin'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
        ],
      },
      Assigned: {
        id: 'Assigned',
        label: 'Assigned',
        uiStepSchema: { stepType: 'live_fulfillment' },
        transitions: [
          {
            event: 'REASSIGN',
            target: 'Assigned',
            allowedActors: ['operator', 'system', 'admin'],
            effects: [{ type: 'ASSIGN_OPERATOR', params: { allowReassign: false } }],
          },
          {
            event: 'COMPLETE',
            target: 'Done',
            allowedActors: ['operator', 'system', 'admin'],
          },
        ],
      },
      Done: {
        id: 'Done',
        label: 'Done',
        terminal: true,
        uiStepSchema: { stepType: 'receipt' },
      },
    },
  });
}

function makeDispatchOnlyWorkflow(id = 'wf_dispatch_only'): CheckoutWorkflow {
  return validateWorkflow({
    id,
    tenantId: TENANT,
    name: 'Central Dispatch Only',
    version: 1,
    initialState: 'OfferOpen',
    states: {
      OfferOpen: {
        id: 'OfferOpen',
        label: 'Offer Open',
        uiStepSchema: { stepType: 'awaiting_assignment' },
        transitions: [
          {
            event: 'DISPATCH',
            target: 'Assigned',
            allowedActors: ['system', 'admin'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
        ],
      },
      Assigned: {
        id: 'Assigned',
        label: 'Assigned',
        uiStepSchema: { stepType: 'live_fulfillment' },
        transitions: [
          {
            event: 'COMPLETE',
            target: 'Done',
            allowedActors: ['operator', 'system'],
          },
        ],
      },
      Done: {
        id: 'Done',
        label: 'Done',
        terminal: true,
        uiStepSchema: { stepType: 'receipt' },
      },
    },
  });
}

async function createHarness(configOverrides: Partial<KinetikServerConfig> = {}) {
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter();
  const eventBus = new MemoryEventBusAdapter();

  await storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'rs_metered',
      tenantId: TENANT,
      name: 'Metered',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'r_km',
          name: 'Per km',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [
            {
              type: 'add_per_unit',
              code: 'KM',
              label: 'Km',
              fact: 'metrics.km',
              rateMinor: 100,
            },
          ],
        },
        {
          id: 'r_fixed',
          name: 'Base',
          phase: 'base_rate',
          priority: 2,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 500 }],
        },
      ],
    }),
  );

  await storage.saveWorkflow(TENANT, makeSelfClaimWorkflow());
  await storage.saveWorkflow(TENANT, makeDispatchOnlyWorkflow());

  await storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'prod_ride',
      tenantId: TENANT,
      slug: 'ride',
      name: 'Ride',
      archetype: 'digital',
      baseCurrency: 'USD',
      defaultRuleSetId: 'rs_metered',
      defaultWorkflowId: 'wf_self_claim',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: { deliveryMethod: 'download' },
    }),
  );

  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => '2026-12-24T12:00:00Z',
    auth: {
      verifyRequest: (req) => USERS[req.headers.get('Authorization') ?? ''] ?? null,
    },
    ...configOverrides,
  });

  async function req(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<TestReply> {
    const res = await server.app.request(path, {
      method,
      headers: {
        Authorization: user,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      body: (await res.json()) as TestReply['body'],
    };
  }

  async function reqRaw(user: string, method: string, path: string): Promise<Response> {
    return server.app.request(path, {
      method,
      headers: { Authorization: user },
    });
  }

  return { server, storage, payments, eventBus, req, reqRaw };
}

describe('operator trust, ASSIGN_OPERATOR, and initialContext enforcement', () => {
  it('blocks operator from supplying quote metrics, environment, or customer attributes', async () => {
    const h = await createHarness();

    for (const payload of [
      { productId: 'prod_ride', metrics: { km: 1 } },
      { productId: 'prod_ride', environment: { hourOfDay: 2 } },
      { productId: 'prod_ride', customer: { loyaltyTier: 'platinum' } },
    ]) {
      const res = await h.req('drv_A', 'POST', '/v1/quotes', payload);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('UNTRUSTED_PRICING_INPUT');
    }

    // Admin and system remain trusted back-office roles
    const adminQuote = await h.req('admin', 'POST', '/v1/quotes', {
      productId: 'prod_ride',
      metrics: { km: 4 },
    });
    expect(adminQuote.status).toBe(201);
    expect(adminQuote.body.data.quote?.result.totalMinor).toBe(900);

    const systemQuote = await h.req('system', 'POST', '/v1/quotes', {
      productId: 'prod_ride',
      metrics: { km: 4 },
    });
    expect(systemQuote.status).toBe(201);
    expect(systemQuote.body.data.quote?.result.totalMinor).toBe(900);

    // With resolvePricingContext configured, operator overrides are ignored in favor of resolver
    const resolvedHarness = await createHarness({
      resolvePricingContext: () => ({
        metrics: { km: 10 },
        environment: { region: 'us-west' },
        customer: { loyaltyTier: 'standard' },
      }),
    });
    const opResolved = await resolvedHarness.req('drv_A', 'POST', '/v1/quotes', {
      productId: 'prod_ride',
      metrics: { km: 1 },
      environment: { region: 'spoofed' },
      customer: { loyaltyTier: 'platinum' },
    });
    expect(opResolved.status).toBe(201);
    // 500 base + 10 * 100 = 1500 (not 600 from spoofed km: 1)
    expect(opResolved.body.data.quote?.result.totalMinor).toBe(1500);
  });

  it('blocks operator from creating a checkout session for another customer', async () => {
    const h = await createHarness();

    // Direct productId + another customerId
    const direct = await h.req('drv_A', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      customerId: 'cust_alice',
    });
    expect(direct.status).toBe(403);
    expect(direct.body.error?.code).toBe('FORBIDDEN');

    // Via another customer's quoteId
    const aliceQuote = await h.req('admin', 'POST', '/v1/quotes', {
      productId: 'prod_ride',
      metrics: { km: 2 },
      customer: { id: 'cust_alice' },
    });
    expect(aliceQuote.status).toBe(201);
    const viaQuote = await h.req('drv_A', 'POST', '/v1/checkout/sessions', {
      quoteId: aliceQuote.body.data.quote?.id,
    });
    expect(viaQuote.status).toBe(403);
    expect(viaQuote.body.error?.code).toBe('FORBIDDEN');

    // System and admin may still create sessions on behalf of a customer
    const bySystem = await h.req('system', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      customerId: 'cust_alice',
    });
    expect(bySystem.status).toBe(201);
    expect(bySystem.body.data.session?.customerId).toBe('cust_alice');
  });

  it('blocks customer from sending paymentCustomerId or undeclared initialContext', async () => {
    const h = await createHarness();

    // Reserved key paymentCustomerId -> 422 RESERVED_CONTEXT_KEY
    const reserved = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      initialContext: { paymentCustomerId: 'cus_hijack' },
    });
    expect(reserved.status).toBe(422);
    expect(reserved.body.error?.code).toBe('RESERVED_CONTEXT_KEY');

    // Undeclared initialContext when workflow has no initialContextSchema -> 422 INVALID_INITIAL_CONTEXT
    const undeclared = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      initialContext: { foo: 'bar' },
    });
    expect(undeclared.status).toBe(422);
    expect(undeclared.body.error?.code).toBe('INVALID_INITIAL_CONTEXT');

    // Empty initialContext is allowed when schema is absent
    const emptyOk = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      initialContext: {},
    });
    expect(emptyOk.status).toBe(201);

    // Workflow with explicit initialContextSchema allows declared keys and blocks undeclared keys
    await h.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        ...makeSelfClaimWorkflow('wf_with_init_schema'),
        initialContextSchema: {
          type: 'object',
          properties: {
            pickupNote: { type: 'string', minLength: 1 },
          },
          additionalProperties: true,
        },
      }),
    );
    await h.storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_ride_init',
        tenantId: TENANT,
        slug: 'ride-init',
        name: 'Ride Init',
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_metered',
        defaultWorkflowId: 'wf_with_init_schema',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: { deliveryMethod: 'download' },
      }),
    );

    const declaredOnly = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride_init',
      initialContext: { pickupNote: 'curbside', undeclaredSecret: 'drop-me' },
    });
    expect(declaredOnly.status).toBe(201);
    expect(declaredOnly.body.data.session?.context).toEqual({ pickupNote: 'curbside' });
    expect(declaredOnly.body.data.session?.context).not.toHaveProperty('undeclaredSecret');

    // Invalid type against initialContextSchema -> 422 INVALID_INITIAL_CONTEXT
    const badType = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride_init',
      initialContext: { pickupNote: 42 },
    });
    expect(badType.status).toBe(422);
    expect(badType.body.error?.code).toBe('INVALID_INITIAL_CONTEXT');

    // Admin may still pass non-reserved arbitrary initialContext
    const adminInit = await h.req('admin', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      customerId: 'cust_alice',
      initialContext: { internalDispatchTag: 'priority' },
    });
    expect(adminInit.status).toBe(201);
    expect(adminInit.body.data.session?.context.internalDispatchTag).toBe('priority');
  });

  it('supports self-claim ASSIGN_OPERATOR bound to actor.id and blocks second operator', async () => {
    const h = await createHarness();
    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.session?.id as string;

    // Both operators can see the open self-claim offer before assignment
    const listBefore = await h.req('drv_A', 'GET', '/v1/checkout/sessions');
    expect(listBefore.status).toBe(200);
    expect(listBefore.body.data.sessions?.map((s) => s.id)).toContain(sessionId);

    // Driver A self-claims with spoofed operatorId -> bound to actor.id ('drv_A')
    const claim = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'CLAIM',
      payload: { operatorId: 'drv_other' },
    });
    expect(claim.status).toBe(200);
    expect(claim.body.data.session?.operatorId).toBe('drv_A');
    expect(claim.body.data.session?.context.operatorId).toBe('drv_A');

    // Second/reassign attempt for a different operator fails with 409 OPERATOR_ALREADY_ASSIGNED when allowReassign is false
    const secondClaim = await h.req('system', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'REASSIGN',
      payload: { operatorId: 'drv_B' },
    });
    expect(secondClaim.status).toBe(409);
    expect(secondClaim.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');

    // Concurrent self-claim race on a fresh unassigned session: one wins (200), loser gets 409 OPERATOR_ALREADY_ASSIGNED
    const raceSession = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    const raceId = raceSession.body.data.session?.id as string;
    const [raceA, raceB] = await Promise.all([
      h.req('drv_A', 'POST', `/v1/checkout/sessions/${raceId}/events`, { event: 'CLAIM' }),
      h.req('drv_B', 'POST', `/v1/checkout/sessions/${raceId}/events`, { event: 'CLAIM' }),
    ]);
    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const loser = raceA.status === 409 ? raceA : raceB;
    expect(loser.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');

    // Driver B gets 404 SESSION_NOT_FOUND on GET, POST /events, POST /telemetry, GET /stream
    const getB = await h.req('drv_B', 'GET', `/v1/checkout/sessions/${sessionId}`);
    expect(getB.status).toBe(404);
    expect(getB.body.error?.code).toBe('SESSION_NOT_FOUND');

    const eventB = await h.req('drv_B', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'COMPLETE',
    });
    expect(eventB.status).toBe(404);
    expect(eventB.body.error?.code).toBe('SESSION_NOT_FOUND');

    const telemetryB = await h.req(
      'drv_B',
      'POST',
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      {
        coordinates: { lat: 37.77, lng: -122.41 },
      },
    );
    expect(telemetryB.status).toBe(404);
    expect(telemetryB.body.error?.code).toBe('SESSION_NOT_FOUND');

    const streamB = await h.reqRaw('drv_B', 'GET', `/v1/checkout/sessions/${sessionId}/stream`);
    expect(streamB.status).toBe(404);
    expect(((await streamB.json()) as TestReply['body']).error?.code).toBe('SESSION_NOT_FOUND');

    // Driver B does not see sessionId in GET /v1/checkout/sessions
    const listB = await h.req('drv_B', 'GET', '/v1/checkout/sessions');
    expect(listB.status).toBe(200);
    expect(listB.body.data.sessions?.map((s) => s.id)).not.toContain(sessionId);

    // Driver A still has full access to GET, telemetry, stream, list, and events
    expect((await h.req('drv_A', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(200);
    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/telemetry`, {
          coordinates: { lat: 37.77, lng: -122.41 },
        })
      ).status,
    ).toBe(202);
    const listA = await h.req('drv_A', 'GET', '/v1/checkout/sessions');
    expect(listA.body.data.sessions?.map((s) => s.id)).toContain(sessionId);
    const completeA = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'COMPLETE',
    });
    expect(completeA.status).toBe(200);
  });

  it('supports dispatch-only ASSIGN_OPERATOR when allowedActors excludes operator', async () => {
    const h = await createHarness();
    const created = await h.req('system', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
      workflowId: 'wf_dispatch_only',
      customerId: 'cust_alice',
    });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.session?.id as string;

    // Before system assigns, driver A gets 404 and does not see session in list
    expect((await h.req('drv_A', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(404);
    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'DISPATCH',
        })
      ).status,
    ).toBe(404);
    const listBefore = await h.req('drv_A', 'GET', '/v1/checkout/sessions');
    expect(listBefore.body.data.sessions?.map((s) => s.id)).not.toContain(sessionId);

    // System dispatch without operatorId fails with 422 INVALID_TRANSITION_PAYLOAD
    const missingAssignee = await h.req(
      'system',
      'POST',
      `/v1/checkout/sessions/${sessionId}/events`,
      { event: 'DISPATCH', payload: {} },
    );
    expect(missingAssignee.status).toBe(422);
    expect(missingAssignee.body.error?.code).toBe('INVALID_TRANSITION_PAYLOAD');

    // System dispatches to drv_A
    const dispatched = await h.req('system', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'DISPATCH',
      payload: { operatorId: 'drv_A' },
    });
    expect(dispatched.status).toBe(200);
    expect(dispatched.body.data.session?.operatorId).toBe('drv_A');
    expect(dispatched.body.data.session?.context.operatorId).toBe('drv_A');

    // After assignment, drv_A can access and complete; drv_B still gets 404
    expect((await h.req('drv_A', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(200);
    expect((await h.req('drv_B', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(404);
    const listA = await h.req('drv_A', 'GET', '/v1/checkout/sessions?operatorId=drv_A');
    expect(listA.body.data.sessions?.map((s) => s.id)).toEqual([sessionId]);
    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'COMPLETE',
        })
      ).status,
    ).toBe(200);
  });

  it('blocks operator from overriding amountMinor or refundAmountMinor in payment payloads', async () => {
    const h = await createHarness();
    await h.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_pay_trust',
        tenantId: TENANT,
        name: 'Payment Trust',
        version: 1,
        initialState: 'Open',
        states: {
          Open: {
            id: 'Open',
            label: 'Open',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'CLAIM',
                target: 'Assigned',
                allowedActors: ['operator', 'admin', 'system'],
                effects: [{ type: 'ASSIGN_OPERATOR' }],
              },
            ],
          },
          Assigned: {
            id: 'Assigned',
            label: 'Assigned',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'CHARGE',
                target: 'Paid',
                allowedActors: ['operator', 'admin', 'system'],
                effects: [{ type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          Paid: {
            id: 'Paid',
            label: 'Paid',
            uiStepSchema: { stepType: 'receipt' },
            transitions: [
              {
                event: 'REFUND',
                target: 'Refunded',
                allowedActors: ['operator', 'admin', 'system'],
                effects: [{ type: 'REFUND_PAYMENT', params: { amountMinor: 200 } }],
              },
            ],
          },
          Refunded: {
            id: 'Refunded',
            label: 'Refunded',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
          },
        },
      }),
    );

    // 1) Operator cannot supply amountMinor on a quoteless session
    const sNoQuote = (
      await h.req('admin', 'POST', '/v1/checkout/sessions', {
        productId: 'prod_ride',
        workflowId: 'wf_pay_trust',
        customerId: 'cust_alice',
      })
    ).body.data.session?.id as string;
    expect(
      (await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sNoQuote}/events`, { event: 'CLAIM' }))
        .status,
    ).toBe(200);

    const opCharge = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sNoQuote}/events`, {
      event: 'CHARGE',
      payload: { paymentMethodId: 'pm_1', amountMinor: 1 },
    });
    expect(opCharge.status).toBe(422);
    expect(opCharge.body.error?.code).toBe('MISSING_PAYMENT_AMOUNT');

    // Admin CAN supply amountMinor on the same session
    const adminCharge = await h.req('admin', 'POST', `/v1/checkout/sessions/${sNoQuote}/events`, {
      event: 'CHARGE',
      payload: { paymentMethodId: 'pm_1', amountMinor: 1000 },
    });
    expect(adminCharge.status).toBe(200);
    expect(adminCharge.body.data.session?.context.capturedAmountMinor).toBe(1000);

    // 2) Operator cannot override refundAmountMinor (falls back to effect.params.amountMinor = 200)
    const opRefund = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sNoQuote}/events`, {
      event: 'REFUND',
      payload: { refundAmountMinor: 1000 },
    });
    expect(opRefund.status).toBe(200);
    expect(opRefund.body.data.session?.context.refundedAmountMinor).toBe(200);

    // Admin CAN override refundAmountMinor on a fresh session
    const sAdmin = (
      await h.req('admin', 'POST', '/v1/checkout/sessions', {
        productId: 'prod_ride',
        workflowId: 'wf_pay_trust',
        customerId: 'cust_alice',
      })
    ).body.data.session?.id as string;
    await h.req('admin', 'POST', `/v1/checkout/sessions/${sAdmin}/events`, {
      event: 'CLAIM',
      payload: { operatorId: 'drv_A' },
    });
    await h.req('admin', 'POST', `/v1/checkout/sessions/${sAdmin}/events`, {
      event: 'CHARGE',
      payload: { paymentMethodId: 'pm_1', amountMinor: 1000 },
    });
    const adminRefund = await h.req('admin', 'POST', `/v1/checkout/sessions/${sAdmin}/events`, {
      event: 'REFUND',
      payload: { refundAmountMinor: 750 },
    });
    expect(adminRefund.status).toBe(200);
    expect(adminRefund.body.data.session?.context.refundedAmountMinor).toBe(750);
  });

  it('rejects operator telemetry on unassigned claimable sessions in assigned_only mode while allowing assigned and tenant_wide operators', async () => {
    const h = await createHarness();
    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.session?.id as string;

    // Session is in OfferOpen (claimable by any operator), so GET succeeds...
    expect((await h.req('drv_A', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(200);

    // ...but unassigned operator posting telemetry gets 404 SESSION_NOT_FOUND
    const unassignedTelemetry = await h.req(
      'drv_A',
      'POST',
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      { coordinates: { lat: 37.7749, lng: -122.4194 } },
    );
    expect(unassignedTelemetry.status).toBe(404);
    expect(unassignedTelemetry.body.error?.code).toBe('SESSION_NOT_FOUND');

    // Once drv_A claims the session, drv_A can post telemetry (202), while drv_B still gets 404
    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'CLAIM',
        })
      ).status,
    ).toBe(200);
    const assignedTelemetry = await h.req(
      'drv_A',
      'POST',
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      { coordinates: { lat: 37.7755, lng: -122.418 } },
    );
    expect(assignedTelemetry.status).toBe(202);
    const otherOperatorTelemetry = await h.req(
      'drv_B',
      'POST',
      `/v1/checkout/sessions/${sessionId}/telemetry`,
      { coordinates: { lat: 37.7755, lng: -122.418 } },
    );
    expect(otherOperatorTelemetry.status).toBe(404);

    // In explicit tenant_wide mode, an unassigned operator can post telemetry
    const wideHarness = await createHarness({ operatorSessionAccess: 'tenant_wide' });
    const wideSessionId = (
      await wideHarness.req('alice', 'POST', '/v1/checkout/sessions', {
        productId: 'prod_ride',
      })
    ).body.data.session?.id as string;
    const wideTelemetry = await wideHarness.req(
      'drv_B',
      'POST',
      `/v1/checkout/sessions/${wideSessionId}/telemetry`,
      { coordinates: { lat: 37.78, lng: -122.41 } },
    );
    expect(wideTelemetry.status).toBe(202);
  });
});
