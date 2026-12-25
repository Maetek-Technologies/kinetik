import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type CheckoutSession, validateWorkflow } from '@maetek/kinetik-core';
import { describe, expect, it, vi } from 'vitest';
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

    const opOtherSpy = vi.spyOn(storage, 'listSessionsPage');
    const opOtherLegacySpy = vi.spyOn(storage, 'listSessions');
    const opOtherRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?operatorId=drv_42', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    const opOtherJson = (await opOtherRes.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(opOtherJson.data).toEqual({ sessions: [], nextCursor: null });
    expect(opOtherSpy).not.toHaveBeenCalled();
    expect(opOtherLegacySpy).not.toHaveBeenCalled();
    opOtherSpy.mockRestore();
    opOtherLegacySpy.mockRestore();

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

  it('paginates 125 sessions without skipping or duplicating rows including tied updatedAt timestamps', async () => {
    const storage = new MemoryStorageAdapter();
    for (let i = 0; i < 125; i += 1) {
      const bucket = Math.floor(i / 5);
      const minute = String(bucket).padStart(2, '0');
      await storage.saveSession(
        TENANT,
        makeSession({
          id: `s_page_${String(i).padStart(3, '0')}`,
          customerId: 'usr_cust_1',
          updatedAt: `2026-12-24T15:${minute}:00.000Z`,
        }),
      );
    }
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_other_cust',
        customerId: 'usr_cust_2',
        updatedAt: '2026-12-24T15:24:00.000Z',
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

    const collected: CheckoutSession[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      pages += 1;
      expect(pages).toBeLessThanOrEqual(15);
      const qs = new URLSearchParams({ limit: '17' });
      if (cursor) {
        qs.set('cursor', cursor);
      }
      const res = await server.fetch(
        new Request(`http://local/v1/checkout/sessions?${qs.toString()}`, {
          headers: { Authorization: 'Bearer cust1', 'X-Kinetik-Tenant': TENANT },
        }),
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        ok: true;
        data: { sessions: CheckoutSession[]; nextCursor: string | null };
      };
      collected.push(...json.data.sessions);
      cursor = json.data.nextCursor;
    } while (cursor !== null);

    expect(collected).toHaveLength(125);
    expect(new Set(collected.map((s) => s.id)).size).toBe(125);
    for (let i = 1; i < collected.length; i += 1) {
      const prev = collected[i - 1];
      const curr = collected[i];
      if (!prev || !curr) {
        throw new Error('Expected collected sessions');
      }
      const prevMs = Date.parse(prev.updatedAt);
      const currMs = Date.parse(curr.updatedAt);
      expect(prevMs).toBeGreaterThanOrEqual(currMs);
      if (prevMs === currMs) {
        expect(prev.id > curr.id).toBe(true);
      }
    }
  });

  it('returns 400 INVALID_CURSOR for malformed base64url cursor', async () => {
    const storage = new MemoryStorageAdapter();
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

    const toBase64Url = (obj: unknown) =>
      btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

    const badCursors = [
      '%%%not-base64url%%%',
      'abcde',
      btoa('not-json').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''),
      toBase64Url({}),
      toBase64Url({ t: 'not-a-timestamp', i: 'sess_1' }),
      toBase64Url({ t: '2026-02-30T12:00:00.000Z', i: 'sess_1' }),
      toBase64Url({ t: '2026-12-24T12:00:00.000Z', i: '   ' }),
    ];

    for (const bad of badCursors) {
      const res = await server.fetch(
        new Request(`http://local/v1/checkout/sessions?cursor=${encodeURIComponent(bad)}`, {
          headers: { Authorization: 'Bearer cust1', 'X-Kinetik-Tenant': TENANT },
        }),
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: false; error: { code: string } };
      expect(body.error.code).toBe('INVALID_CURSOR');
    }

    // Even when operator passes another operatorId, malformed cursor is still rejected with 400 INVALID_CURSOR
    const opBadRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?operatorId=drv_42&cursor=%%%bad%%%', {
        headers: { Authorization: 'Bearer op1', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(opBadRes.status).toBe(400);
    const opBadBody = (await opBadRes.json()) as { ok: false; error: { code: string } };
    expect(opBadBody.error.code).toBe('INVALID_CURSOR');
  });

  it('over-fetches past unauthorized rows so nextCursor remains accurate when authorizeSession filters results', async () => {
    const storage = new MemoryStorageAdapter();
    const adminAuth: KinetikAuthContext = { userId: 'usr_admin', role: 'admin', tenantId: TENANT };

    // Seed 75 sessions descending:
    // - 74 down to 20 (55 newest): unauthorized (region: 'east'), exceeding one 50-row storage batch
    // - 19: authorized ('west')
    // - 18: unauthorized ('east')
    // - 17: authorized ('west')
    // - 16: unauthorized ('east')
    // - 15: authorized ('west')
    // - 14..0 (15 oldest): unauthorized ('east')
    const authorizedSet = new Set([19, 17, 15]);
    for (let i = 0; i < 75; i += 1) {
      const minute = String(Math.floor(i / 2)).padStart(2, '0');
      const sec = i % 2 === 0 ? '00' : '30';
      await storage.saveSession(
        TENANT,
        makeSession({
          id: `s_auth_${String(i).padStart(3, '0')}`,
          customerId: 'usr_cust_1',
          context: { region: authorizedSet.has(i) ? 'west' : 'east' },
          updatedAt: `2026-12-24T16:${minute}:${sec}.000Z`,
        }),
      );
    }

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      authorizeSession: ({ session }) => session.context.region === 'west',
      auth: {
        verifyRequest: () => adminAuth,
      },
    });

    const page1Res = await server.fetch(
      new Request('http://local/v1/checkout/sessions?limit=2', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(page1.data.sessions.map((s) => s.id)).toEqual(['s_auth_019', 's_auth_017']);
    expect(page1.data.nextCursor).not.toBeNull();
    const nextCursor = page1.data.nextCursor ?? '';

    const page2Res = await server.fetch(
      new Request(
        `http://local/v1/checkout/sessions?limit=2&cursor=${encodeURIComponent(nextCursor)}`,
        {
          headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
        },
      ),
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      ok: true;
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(page2.data.sessions.map((s) => s.id)).toEqual(['s_auth_015']);
    expect(page2.data.nextCursor).toBeNull();
  });
});
