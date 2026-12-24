import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type CheckoutSession, validateWorkflow } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { type KinetikAuthContext, createKinetikServer } from '../src';

const TENANT = 'tnt_list';

const authMap: Record<string, KinetikAuthContext> = {
  cust1: { userId: 'usr_cust_1', role: 'customer', tenantId: TENANT },
  cust2: { userId: 'usr_cust_2', role: 'customer', tenantId: TENANT },
  op1: { userId: 'usr_op_1', role: 'operator', tenantId: TENANT },
};

function makeSession(overrides: Partial<CheckoutSession> & { id: string }): CheckoutSession {
  return {
    tenantId: TENANT,
    workflowId: 'wf_1',
    workflowVersion: 1,
    productId: 'prod_1',
    currentState: 'PreAuthHold',
    status: 'active',
    context: {},
    history: [],
    processedIdempotencyKeys: [],
    createdAt: '2026-12-23T12:00:00Z',
    updatedAt: '2026-12-23T12:00:00Z',
    ...overrides,
  };
}

describe('GET /v1/checkout/sessions', () => {
  it('enforces customer isolation, supports operator dispatch queries, and rejects bad params', async () => {
    const storage = new MemoryStorageAdapter();
    await storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_1',
        tenantId: TENANT,
        name: 'Dispatch Queue',
        version: 1,
        initialState: 'PreAuthHold',
        states: {
          PreAuthHold: {
            id: 'PreAuthHold',
            label: 'PreAuthHold',
            uiStepSchema: { stepType: 'awaiting_assignment' },
            transitions: [
              {
                event: 'CLAIM',
                target: 'DispatchMatch',
                allowedActors: ['operator', 'system'],
                effects: [{ type: 'ASSIGN_OPERATOR' }],
              },
            ],
          },
          DispatchMatch: {
            id: 'DispatchMatch',
            label: 'DispatchMatch',
            terminal: true,
            uiStepSchema: { stepType: 'live_fulfillment' },
          },
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_c1_hold',
        customerId: 'usr_cust_1',
        currentState: 'PreAuthHold',
        updatedAt: '2026-12-23T12:01:00Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_c2_hold',
        customerId: 'usr_cust_2',
        currentState: 'PreAuthHold',
        updatedAt: '2026-12-23T12:02:00Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_c1_claimed',
        customerId: 'usr_cust_1',
        currentState: 'DispatchMatch',
        operatorId: 'usr_op_1',
        context: { operatorId: 'usr_op_1' },
        updatedAt: '2026-12-23T12:03:00Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_c2_other_op',
        customerId: 'usr_cust_2',
        currentState: 'DispatchMatch',
        operatorId: 'drv_42',
        context: { operatorId: 'drv_42' },
        updatedAt: '2026-12-23T12:04:00Z',
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: {
        verifyRequest: (req) => {
          const tok = req.headers.get('Authorization')?.replace('Bearer ', '');
          return tok ? (authMap[tok] ?? null) : null;
        },
      },
    });

    // Customer trying to query another customerId is pinned to their own userId
    const custRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?customerId=usr_cust_2', {
        headers: { Authorization: 'Bearer cust1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(custRes.status).toBe(200);
    const custJson = (await custRes.json()) as { ok: true; data: { sessions: CheckoutSession[] } };
    expect(custJson.data.sessions.map((s) => s.id)).toEqual(['s_c1_claimed', 's_c1_hold']);

    // Operator discovers open self-claim PreAuthHold offers across customers
    const opQueueRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?state=PreAuthHold&status=active', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(opQueueRes.status).toBe(200);
    const opQueueJson = (await opQueueRes.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[] };
    };
    expect(opQueueJson.data.sessions.map((s) => s.id)).toEqual(['s_c2_hold', 's_c1_hold']);

    // Operator filters by their own operatorId and cannot see another operator's assigned session
    const opMineRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?operatorId=usr_op_1', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    const opMineJson = (await opMineRes.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[] };
    };
    expect(opMineJson.data.sessions.map((s) => s.id)).toEqual(['s_c1_claimed']);

    const opOtherRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?operatorId=drv_42', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    const opOtherJson = (await opOtherRes.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[] };
    };
    expect(opOtherJson.data.sessions).toEqual([]);

    // Invalid status and limit return 400
    const badStatus = await server.fetch(
      new Request('http://local/v1/checkout/sessions?status=pending', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(badStatus.status).toBe(400);

    const badLimit = await server.fetch(
      new Request('http://local/v1/checkout/sessions?limit=0', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(badLimit.status).toBe(400);
  });
});
