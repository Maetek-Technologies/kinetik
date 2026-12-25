import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  PendingTransitionSchema,
  WorkflowEffectTypeSchema,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { type KinetikAuthContext, type KinetikServerConfig, createKinetikServer } from '../src';

const TENANT = 'tnt_assign';

const USERS: Record<string, KinetikAuthContext> = {
  admin: { userId: 'usr_admin', role: 'admin', tenantId: TENANT },
  system: { userId: 'usr_system', role: 'system', tenantId: TENANT },
  alice: { userId: 'cust_alice', role: 'customer', tenantId: TENANT },
  drv_A: { userId: 'drv_A', role: 'operator', tenantId: TENANT },
  drv_B: { userId: 'drv_B', role: 'operator', tenantId: TENANT },
  drv_C: { userId: 'drv_C', role: 'operator', tenantId: TENANT },
};

interface TestReply {
  status: number;
  body: {
    ok: boolean;
    data: {
      session?: CheckoutSession;
      sessions?: CheckoutSession[];
      effectsExecuted?: Array<{
        type: string;
        status: string;
        details?: Record<string, unknown>;
      }>;
    };
    error?: { code: string; message: string; details?: Record<string, unknown> };
  };
}

function makeAssignmentWorkflow(id = 'wf_assignment'): CheckoutWorkflow {
  return validateWorkflow({
    id,
    tenantId: TENANT,
    name: 'Operator Assignment Lifecycle',
    version: 1,
    initialState: 'Searching',
    states: {
      Searching: {
        id: 'Searching',
        label: 'Searching',
        uiStepSchema: { stepType: 'awaiting_assignment' },
        transitions: [
          {
            event: 'CLAIM',
            target: 'Assigned',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
          {
            event: 'UNASSIGN_NOOP',
            target: 'Searching',
            allowedActors: ['admin', 'system'],
            effects: [{ type: 'UNASSIGN_OPERATOR' }],
          },
        ],
      },
      Assigned: {
        id: 'Assigned',
        label: 'Assigned',
        uiStepSchema: { stepType: 'live_fulfillment' },
        transitions: [
          {
            event: 'RELEASE',
            target: 'Searching',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [{ type: 'UNASSIGN_OPERATOR' }],
          },
          {
            event: 'RELEASE_AND_FAIL',
            target: 'Searching',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [
              { type: 'UNASSIGN_OPERATOR' },
              { type: 'CUSTOM', params: { name: 'failAfterUnassign' } },
            ],
          },
          {
            event: 'RELEASE_AND_INSPECT',
            target: 'Searching',
            allowedActors: ['admin', 'system'],
            effects: [
              { type: 'UNASSIGN_OPERATOR' },
              { type: 'CUSTOM', params: { name: 'inspectSession' } },
            ],
          },
          {
            event: 'RELEASE_CAPTURE_AND_NOTIFY',
            target: 'Searching',
            allowedActors: ['admin', 'system'],
            effects: [
              { type: 'UNASSIGN_OPERATOR' },
              { type: 'CAPTURE_PAYMENT' },
              { type: 'SEND_NOTIFICATION', params: { topic: 'driver_released' } },
            ],
          },
          {
            event: 'REPLACE',
            target: 'Assigned',
            allowedActors: ['admin', 'system'],
            effects: [{ type: 'UNASSIGN_OPERATOR' }, { type: 'ASSIGN_OPERATOR' }],
          },
          {
            event: 'REASSIGN',
            target: 'Assigned',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [{ type: 'ASSIGN_OPERATOR' }],
          },
          {
            event: 'REASSIGN_FORCE_PARAM',
            target: 'Assigned',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [{ type: 'ASSIGN_OPERATOR', params: { allowReassign: true } }],
          },
          {
            event: 'REASSIGN_LOCKED',
            target: 'Assigned',
            allowedActors: ['operator', 'admin', 'system'],
            effects: [{ type: 'ASSIGN_OPERATOR', params: { allowReassign: false } }],
          },
          {
            event: 'COMPLETE',
            target: 'Done',
            allowedActors: ['operator', 'admin', 'system'],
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
      id: 'rs_ride',
      tenantId: TENANT,
      name: 'Ride Pricing',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'r_base',
          name: 'Base',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 1500 }],
        },
      ],
    }),
  );

  await storage.saveWorkflow(TENANT, makeAssignmentWorkflow());

  await storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'prod_ride',
      tenantId: TENANT,
      slug: 'ride',
      name: 'Ride',
      archetype: 'digital',
      baseCurrency: 'USD',
      defaultRuleSetId: 'rs_ride',
      defaultWorkflowId: 'wf_assignment',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: { deliveryMethod: 'download' },
    }),
  );

  const server = createKinetikServer({
    storage,
    payments,
    eventBus,
    now: () => '2026-12-25T12:00:00.000Z',
    auth: {
      verifyRequest: (request) => USERS[request.headers.get('x-test-user') ?? ''] ?? null,
    },
    ...configOverrides,
  });

  const req = async (
    user: keyof typeof USERS,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<TestReply> => {
    const res = await server.app.request(path, {
      method,
      headers: {
        'x-test-user': user,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return {
      status: res.status,
      body: (await res.json()) as TestReply['body'],
    };
  };

  return { server, storage, payments, eventBus, req };
}

describe('UNASSIGN_OPERATOR effect and back-office reassignment', () => {
  it('accepts UNASSIGN_OPERATOR in WorkflowEffectTypeSchema and null in PendingTransitionSchema.outcome.operatorId', () => {
    expect(WorkflowEffectTypeSchema.safeParse('UNASSIGN_OPERATOR').success).toBe(true);

    const basePending = {
      id: 'cs_1:1',
      kind: 'event' as const,
      event: 'RELEASE',
      payload: {},
      actor: { id: 'drv_A', role: 'operator' as const },
      startedAt: '2026-12-25T00:00:00.000Z',
      leaseExpiresAt: '2026-12-25T00:01:00.000Z',
      effects: [{ type: 'UNASSIGN_OPERATOR' as const }],
      nextEffectIndex: 1,
      attempt: 1,
      effectsExecuted: [{ type: 'UNASSIGN_OPERATOR' as const, status: 'executed' as const }],
      outcome: {
        currentState: 'Searching',
        status: 'active' as const,
        operatorId: null,
        context: {},
        history: [],
        processedIdempotencyKeys: [],
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
    };

    expect(PendingTransitionSchema.safeParse(basePending).success).toBe(true);
    expect(
      PendingTransitionSchema.safeParse({
        ...basePending,
        outcome: { ...basePending.outcome, operatorId: '' },
      }).success,
    ).toBe(false);
  });

  it('unassigns Driver A back to Searching, lets Driver B see and claim, lets admin reassign to Driver C, and blocks Driver A with 409', async () => {
    const h = await createHarness();
    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.session?.id as string;

    // (a) Driver A claims the ride
    const claimA = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'CLAIM',
    });
    expect(claimA.status).toBe(200);
    expect(claimA.body.data.session?.currentState).toBe('Assigned');
    expect(claimA.body.data.session?.operatorId).toBe('drv_A');
    expect(claimA.body.data.session?.context.operatorId).toBe('drv_A');

    // Driver B cannot see the ride while assigned to Driver A
    const listBWhileA = await h.req('drv_B', 'GET', '/v1/checkout/sessions');
    expect(listBWhileA.status).toBe(200);
    expect(listBWhileA.body.data.sessions?.map((s) => s.id)).not.toContain(sessionId);

    // Driver A releases the ride via UNASSIGN_OPERATOR -> back to Searching with both keys deleted
    const releaseA = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'RELEASE',
    });
    expect(releaseA.status).toBe(200);
    const releasedSession = releaseA.body.data.session as CheckoutSession;
    expect(releasedSession.currentState).toBe('Searching');
    expect(releasedSession.operatorId).toBeUndefined();
    expect(Object.hasOwn(releasedSession, 'operatorId')).toBe(false);
    expect(releasedSession.context.operatorId).toBeUndefined();
    expect(Object.hasOwn(releasedSession.context, 'operatorId')).toBe(false);
    expect(releaseA.body.data.effectsExecuted).toEqual([
      {
        type: 'UNASSIGN_OPERATOR',
        status: 'executed',
        details: { previousOperatorId: 'drv_A' },
      },
    ]);

    // Verify persisted session also deleted both keys
    const storedAfterRelease = await h.storage.getSessionById(TENANT, sessionId);
    expect(storedAfterRelease?.operatorId).toBeUndefined();
    expect(Object.hasOwn(storedAfterRelease as CheckoutSession, 'operatorId')).toBe(false);
    expect(storedAfterRelease?.context.operatorId).toBeUndefined();
    expect(Object.hasOwn(storedAfterRelease?.context ?? {}, 'operatorId')).toBe(false);

    // Driver A can no longer send telemetry once unassigned
    const telA = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/telemetry`, {
      coordinates: { lat: 37.77, lng: -122.41 },
    });
    expect(telA.status).toBe(404);

    // (b) Driver B can now see and claim the ride
    const listBAfterRelease = await h.req('drv_B', 'GET', '/v1/checkout/sessions');
    expect(listBAfterRelease.status).toBe(200);
    expect(listBAfterRelease.body.data.sessions?.map((s) => s.id)).toContain(sessionId);

    const claimB = await h.req('drv_B', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'CLAIM',
    });
    expect(claimB.status).toBe(200);
    expect(claimB.body.data.session?.operatorId).toBe('drv_B');
    expect(claimB.body.data.session?.context.operatorId).toBe('drv_B');

    // (c) Admin directly reassigns from Driver B to Driver C via ASSIGN_OPERATOR
    const adminReassign = await h.req(
      'admin',
      'POST',
      `/v1/checkout/sessions/${sessionId}/events`,
      {
        event: 'REASSIGN',
        payload: { operatorId: 'drv_C' },
      },
    );
    expect(adminReassign.status).toBe(200);
    expect(adminReassign.body.data.session?.operatorId).toBe('drv_C');
    expect(adminReassign.body.data.session?.context.operatorId).toBe('drv_C');
    expect(adminReassign.body.data.effectsExecuted).toEqual([
      {
        type: 'ASSIGN_OPERATOR',
        status: 'executed',
        details: { operatorId: 'drv_C', previousOperatorId: 'drv_B' },
      },
    ]);

    // Driver B loses access; Driver C gains access
    expect((await h.req('drv_B', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(404);
    expect((await h.req('drv_C', 'GET', `/v1/checkout/sessions/${sessionId}`)).status).toBe(200);

    // Under default assigned_only access, Driver A gets 404 for Driver C's ride
    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'REASSIGN',
        })
      ).status,
    ).toBe(404);

    // (d) Under tenant_wide access, Driver A attempting to claim Driver C's ride gets 409 OPERATOR_ALREADY_ASSIGNED
    const wideHarness = await createHarness({ operatorSessionAccess: 'tenant_wide' });
    const wideCreated = await wideHarness.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    const wideSessionId = wideCreated.body.data.session?.id as string;
    expect(
      (
        await wideHarness.req('drv_C', 'POST', `/v1/checkout/sessions/${wideSessionId}/events`, {
          event: 'CLAIM',
        })
      ).status,
    ).toBe(200);

    const drvAReassign = await wideHarness.req(
      'drv_A',
      'POST',
      `/v1/checkout/sessions/${wideSessionId}/events`,
      { event: 'REASSIGN' },
    );
    expect(drvAReassign.status).toBe(409);
    expect(drvAReassign.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');

    // Even when allowReassign: true is set on effect params, operators cannot overwrite another operator
    const drvAForceReassign = await wideHarness.req(
      'drv_A',
      'POST',
      `/v1/checkout/sessions/${wideSessionId}/events`,
      { event: 'REASSIGN_FORCE_PARAM' },
    );
    expect(drvAForceReassign.status).toBe(409);
    expect(drvAForceReassign.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');
  });

  it('rejects back-office reassignment when effect.params.allowReassign is false', async () => {
    const h = await createHarness();
    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    const sessionId = created.body.data.session?.id as string;

    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'CLAIM',
        })
      ).status,
    ).toBe(200);

    const adminLocked = await h.req('admin', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'REASSIGN_LOCKED',
      payload: { operatorId: 'drv_B' },
    });
    expect(adminLocked.status).toBe(409);
    expect(adminLocked.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');

    const systemLocked = await h.req(
      'system',
      'POST',
      `/v1/checkout/sessions/${sessionId}/events`,
      {
        event: 'REASSIGN_LOCKED',
        payload: { operatorId: 'drv_B' },
      },
    );
    expect(systemLocked.status).toBe(409);
    expect(systemLocked.body.error?.code).toBe('OPERATOR_ALREADY_ASSIGNED');

    // Assignment remains Driver A
    const stored = await h.storage.getSessionById(TENANT, sessionId);
    expect(stored?.operatorId).toBe('drv_A');
    expect(stored?.context.operatorId).toBe('drv_A');
  });

  it('rolls back cleanly when a subsequent effect fails after UNASSIGN_OPERATOR', async () => {
    const h = await createHarness({
      customEffectHandlers: {
        failAfterUnassign: async () => {
          throw new KinetikError('CUSTOM_FAILURE', 'downstream validation failed');
        },
      },
    });
    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    const sessionId = created.body.data.session?.id as string;

    expect(
      (
        await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
          event: 'CLAIM',
        })
      ).status,
    ).toBe(200);

    const failed = await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'RELEASE_AND_FAIL',
    });
    expect(failed.status).toBeGreaterThanOrEqual(400);

    // Since UNASSIGN_OPERATOR is not an external effect, pendingTransition is cleared and Driver A stays assigned
    const stored = await h.storage.getSessionById(TENANT, sessionId);
    expect(stored?.pendingTransition).toBeUndefined();
    expect(stored?.currentState).toBe('Assigned');
    expect(stored?.operatorId).toBe('drv_A');
    expect(stored?.context.operatorId).toBe('drv_A');
  });

  it('passes cleared session without operatorId to subsequent effects and supports UNASSIGN_OPERATOR before external effects and ASSIGN_OPERATOR', async () => {
    let observedOperatorId: string | undefined = 'sentinel';
    let observedHasOperatorKey = true;
    let observedContextHasOperatorKey = true;

    const h = await createHarness({
      customEffectHandlers: {
        inspectSession: async ({ session }) => {
          observedOperatorId = session.operatorId;
          observedHasOperatorKey = Object.hasOwn(session, 'operatorId');
          observedContextHasOperatorKey = Object.hasOwn(session.context, 'operatorId');
          return { inspected: true };
        },
      },
    });

    const created = await h.req('alice', 'POST', '/v1/checkout/sessions', {
      productId: 'prod_ride',
    });
    const sessionId = created.body.data.session?.id as string;

    // Idempotent no-op unassign when already unassigned
    const noop = await h.req('admin', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'UNASSIGN_NOOP',
    });
    expect(noop.status).toBe(200);
    expect(Object.hasOwn(noop.body.data.session as CheckoutSession, 'operatorId')).toBe(false);
    expect(Object.hasOwn(noop.body.data.session?.context ?? {}, 'operatorId')).toBe(false);

    // Claim as Driver A, then inspect session after UNASSIGN_OPERATOR
    await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, { event: 'CLAIM' });
    const inspected = await h.req('admin', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'RELEASE_AND_INSPECT',
    });
    expect(inspected.status).toBe(200);
    expect(observedOperatorId).toBeUndefined();
    expect(observedHasOperatorKey).toBe(false);
    expect(observedContextHasOperatorKey).toBe(false);
    expect(Object.hasOwn(inspected.body.data.session as CheckoutSession, 'operatorId')).toBe(false);
    expect(Object.hasOwn(inspected.body.data.session?.context ?? {}, 'operatorId')).toBe(false);

    // UNASSIGN_OPERATOR followed by ASSIGN_OPERATOR in the same transition
    await h.req('drv_A', 'POST', `/v1/checkout/sessions/${sessionId}/events`, { event: 'CLAIM' });
    const replaced = await h.req('system', 'POST', `/v1/checkout/sessions/${sessionId}/events`, {
      event: 'REPLACE',
      payload: { operatorId: 'drv_C' },
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.session?.operatorId).toBe('drv_C');
    expect(replaced.body.data.session?.context.operatorId).toBe('drv_C');

    // UNASSIGN_OPERATOR followed by an external effect checkpoints outcome.operatorId: null and commits cleanly
    const session = (await h.storage.getSessionById(TENANT, sessionId)) as CheckoutSession;
    const hold = await h.payments.createHold({
      tenantId: TENANT,
      sessionId,
      paymentMethodId: 'pm_test_card',
      amountMinor: 1500,
      currency: 'USD',
      idempotencyKey: 'hold_for_unassign',
    });
    await h.storage.saveSession(TENANT, {
      ...session,
      context: {
        ...session.context,
        quotedTotalMinor: 1500,
        paymentIntentId: hold.id,
        paymentStatus: hold.status,
        authorizedAmountMinor: hold.authorizedAmountMinor,
        capturedAmountMinor: hold.capturedAmountMinor,
        refundedAmountMinor: hold.refundedAmountMinor,
        currency: hold.currency,
        paymentIntents: [
          {
            paymentIntentId: hold.id,
            kind: 'hold',
            status: hold.status,
            currency: hold.currency,
            authorizedAmountMinor: hold.authorizedAmountMinor,
            capturedAmountMinor: hold.capturedAmountMinor,
            refundedAmountMinor: hold.refundedAmountMinor,
          },
        ],
      },
    });

    const checkpointedOperatorIds: Array<string | null | undefined> = [];
    const originalCompareAndSave = h.storage.compareAndSaveSession.bind(h.storage);
    h.storage.compareAndSaveSession = async (tenantId, nextSession, expectedRevision) => {
      if (nextSession.pendingTransition?.nextEffectIndex === 2) {
        checkpointedOperatorIds.push(nextSession.pendingTransition.outcome.operatorId);
        expect(PendingTransitionSchema.safeParse(nextSession.pendingTransition).success).toBe(true);
      }
      return originalCompareAndSave(tenantId, nextSession, expectedRevision);
    };

    const releaseWithCapture = await h.req(
      'admin',
      'POST',
      `/v1/checkout/sessions/${sessionId}/events`,
      { event: 'RELEASE_CAPTURE_AND_NOTIFY' },
    );
    expect(releaseWithCapture.status).toBe(200);
    expect(checkpointedOperatorIds).toEqual([null]);
    const finalSession = releaseWithCapture.body.data.session as CheckoutSession;
    expect(finalSession.currentState).toBe('Searching');
    expect(finalSession.operatorId).toBeUndefined();
    expect(Object.hasOwn(finalSession, 'operatorId')).toBe(false);
    expect(finalSession.context.operatorId).toBeUndefined();
    expect(Object.hasOwn(finalSession.context, 'operatorId')).toBe(false);
  });
});
