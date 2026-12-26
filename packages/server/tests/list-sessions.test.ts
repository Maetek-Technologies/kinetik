import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutSession,
  type StoredQuote,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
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

  it('supports reporting filters, stable sortBy=createdAt paging, and rejects invalid ISO date bounds with 400 VALIDATION_ERROR', async () => {
    const storage = new MemoryStorageAdapter();
    const adminAuth: KinetikAuthContext = { userId: 'usr_admin', role: 'admin', tenantId: TENANT };
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_1',
        productId: 'prod_ride',
        currentState: 'Completed',
        status: 'completed',
        revision: 0,
        createdAt: '2026-12-24T10:01:00.000Z',
        updatedAt: '2026-12-24T10:01:00.000Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_2',
        productId: 'prod_ride',
        currentState: 'Cancelled',
        status: 'completed',
        createdAt: '2026-12-24T10:02:00.000Z',
        updatedAt: '2026-12-24T10:02:00.000Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_3',
        productId: 'prod_delivery',
        currentState: 'Active',
        status: 'active',
        createdAt: '2026-12-24T10:03:00.000Z',
        updatedAt: '2026-12-24T10:03:00.000Z',
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: { verifyRequest: () => adminAuth },
    });

    // Invalid date bounds return 400 VALIDATION_ERROR
    for (const param of ['createdAfter', 'createdBefore', 'updatedAfter', 'updatedBefore']) {
      const badRes = await server.fetch(
        new Request(`http://local/v1/checkout/sessions?${param}=not-a-date`, {
          headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
        }),
      );
      expect(badRes.status).toBe(400);
      const badBody = (await badRes.json()) as { error: { code: string } };
      expect(badBody.error.code).toBe('VALIDATION_ERROR');
    }

    const badSortRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions?sortBy=invalid', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(badSortRes.status).toBe(400);

    // Filter by states + productId + createdAfter
    const filteredRes = await server.fetch(
      new Request(
        'http://local/v1/checkout/sessions?states=Completed,Cancelled&productId=prod_ride&createdAfter=2026-12-24T10:01:00.000Z&createdBefore=2026-12-24T10:02:00.000Z&sortBy=createdAt',
        { headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT } },
      ),
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as {
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(filteredJson.data.sessions.map((s) => s.id)).toEqual(['s_2', 's_1']);

    // Stable sortBy=createdAt paging unaffected when page-2 session is later updated
    const p1Res = await server.fetch(
      new Request('http://local/v1/checkout/sessions?sortBy=createdAt&limit=2', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    const p1 = (await p1Res.json()) as {
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(p1.data.sessions.map((s) => s.id)).toEqual(['s_3', 's_2']);
    expect(p1.data.nextCursor).not.toBeNull();

    await storage.compareAndSaveSession(
      TENANT,
      makeSession({
        id: 's_1',
        productId: 'prod_ride',
        currentState: 'Completed',
        status: 'completed',
        revision: 1,
        createdAt: '2026-12-24T10:01:00.000Z',
        updatedAt: '2026-12-24T18:00:00.000Z',
        context: { refundedAmountMinor: 500, paymentStatus: 'refunded' },
      }),
      0,
    );

    const p2Res = await server.fetch(
      new Request(
        `http://local/v1/checkout/sessions?sortBy=createdAt&limit=2&cursor=${encodeURIComponent(p1.data.nextCursor ?? '')}`,
        { headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT } },
      ),
    );
    const p2 = (await p2Res.json()) as {
      data: { sessions: CheckoutSession[]; nextCursor: string | null };
    };
    expect(p2.data.sessions.map((s) => s.id)).toEqual(['s_1']);
    expect(p2.data.nextCursor).toBeNull();
  });

  it('serves GET /v1/admin/reports/sessions with admin-only gating, exact per-currency totals, breakdowns, and groupBy', async () => {
    const storage = new MemoryStorageAdapter();
    const adminAuth: KinetikAuthContext = { userId: 'usr_admin', role: 'admin', tenantId: TENANT };
    const tokens: Record<string, KinetikAuthContext> = {
      ...authMap,
      admin: adminAuth,
    };

    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'r_usd_1',
        productId: 'prod_ride',
        operatorId: 'op_a',
        currentState: 'Completed',
        status: 'completed',
        createdAt: '2026-12-24T09:00:00.000Z',
        updatedAt: '2026-12-24T09:30:00.000Z',
        context: {
          currency: 'USD',
          quotedTotalMinor: 2000,
          finalTotalMinor: 2200,
          capturedAmountMinor: 2200,
          refundedAmountMinor: 200,
          tipMinor: 350,
          paymentStatus: 'captured',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'r_eur_1',
        productId: 'prod_ride',
        currentState: 'Completed',
        status: 'completed',
        createdAt: '2026-12-24T10:00:00.000Z',
        updatedAt: '2026-12-24T10:30:00.000Z',
        context: {
          currency: 'EUR',
          quotedTotalMinor: 1500,
          capturedAmountMinor: 1500,
          refundedAmountMinor: 0,
          paymentStatus: 'captured',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'r_jpy_old',
        productId: 'prod_delivery',
        operatorId: 'op_b',
        currentState: 'Cancelled',
        status: 'completed',
        createdAt: '2026-12-20T10:00:00.000Z',
        updatedAt: '2026-12-20T10:05:00.000Z',
        context: {
          currency: 'JPY',
          quotedTotalMinor: 3000,
          capturedAmountMinor: 0,
          refundedAmountMinor: 0,
          paymentStatus: 'released',
        },
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: {
        verifyRequest: (req) => {
          const tok = req.headers.get('Authorization')?.replace('Bearer ', '');
          return tok ? (tokens[tok] ?? null) : null;
        },
      },
    });

    // Non-admin callers rejected with 403 ADMIN_REQUIRED
    for (const tok of ['cust1', 'op1']) {
      const denied = await server.fetch(
        new Request('http://local/v1/admin/reports/sessions', {
          headers: { Authorization: `Bearer ${tok}`, 'X-Kinetik-Tenant': TENANT },
        }),
      );
      expect(denied.status).toBe(403);
      expect(((await denied.json()) as { error: { code: string } }).error.code).toBe(
        'ADMIN_REQUIRED',
      );
    }

    // Invalid date bound returns 400 VALIDATION_ERROR; invalid groupBy returns 400 INVALID_QUERY
    const badDate = await server.fetch(
      new Request('http://local/v1/admin/reports/sessions?createdAfter=2026-12-24', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(badDate.status).toBe(400);
    expect(((await badDate.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const badGroup = await server.fetch(
      new Request('http://local/v1/admin/reports/sessions?groupBy=currency', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(badGroup.status).toBe(400);

    // Full report grouped by operatorId keeps USD/EUR/JPY strictly separate
    const fullRes = await server.fetch(
      new Request('http://local/v1/admin/reports/sessions?groupBy=operatorId', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(fullRes.status).toBe(200);
    const fullJson = (await fullRes.json()) as {
      data: {
        report: {
          count: number;
          byStatus: Record<string, number>;
          byState: Record<string, number>;
          byPaymentStatus: Record<string, number>;
          byCurrency: Record<
            string,
            { capturedMinor: number; tipMinor: number; netCapturedMinor: number }
          >;
          groupBy?: string;
          groups?: Record<string, { count: number; byCurrency: Record<string, unknown> }>;
        };
      };
    };
    expect(fullJson.data.report.count).toBe(3);
    expect(fullJson.data.report.byStatus).toEqual({ completed: 3 });
    expect(fullJson.data.report.byState).toEqual({ Completed: 2, Cancelled: 1 });
    expect(fullJson.data.report.byPaymentStatus).toEqual({ captured: 2, released: 1 });
    expect(Object.keys(fullJson.data.report.byCurrency).sort()).toEqual(['EUR', 'JPY', 'USD']);
    expect(fullJson.data.report.byCurrency.USD?.netCapturedMinor).toBe(2000);
    expect(fullJson.data.report.byCurrency.USD?.tipMinor).toBe(350);
    expect(fullJson.data.report.byCurrency.EUR?.netCapturedMinor).toBe(1500);
    expect(fullJson.data.report.byCurrency.EUR?.tipMinor).toBe(0);
    expect(fullJson.data.report.byCurrency.JPY?.netCapturedMinor).toBe(0);
    expect(fullJson.data.report.byCurrency.JPY?.tipMinor).toBe(0);
    expect(fullJson.data.report.groupBy).toBe('operatorId');
    expect(fullJson.data.report.groups?.op_a?.count).toBe(1);
    expect(fullJson.data.report.groups?.unassigned?.count).toBe(1);
    expect(fullJson.data.report.groups?.op_b?.count).toBe(1);

    // Filtered report narrows to Dec 24 window
    const filteredRes = await server.fetch(
      new Request(
        'http://local/v1/admin/reports/sessions?createdAfter=2026-12-24T00:00:00.000Z&states=Completed&groupBy=productId',
        { headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT } },
      ),
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as {
      data: {
        report: {
          count: number;
          byCurrency: Record<string, unknown>;
          groups?: Record<string, { count: number }>;
        };
      };
    };
    expect(filteredJson.data.report.count).toBe(2);
    expect(Object.keys(filteredJson.data.report.byCurrency).sort()).toEqual(['EUR', 'USD']);
    expect(filteredJson.data.report.groups?.prod_ride?.count).toBe(2);
  });

  it('serves GET /v1/operator/reports/sessions with strict operator scoping, back-office override, and role gating', async () => {
    const storage = new MemoryStorageAdapter();
    const tokens: Record<string, KinetikAuthContext> = {
      ...authMap,
      opA: { userId: 'op_a', role: 'operator', tenantId: TENANT },
      opB: { userId: 'op_b', role: 'operator', tenantId: TENANT },
      auditor: { userId: 'usr_auditor', role: 'auditor', tenantId: TENANT },
      admin: { userId: 'usr_admin', role: 'admin', tenantId: TENANT },
      system: { userId: 'usr_system', role: 'system', tenantId: TENANT },
    };

    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'op_s1',
        productId: 'prod_ride',
        customerId: 'usr_cust_1',
        operatorId: 'op_a',
        currentState: 'Completed',
        status: 'completed',
        context: {
          currency: 'USD',
          quotedTotalMinor: 2000,
          finalTotalMinor: 2300,
          capturedAmountMinor: 2300,
          refundedAmountMinor: 0,
          tipMinor: 300,
          paymentStatus: 'captured',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'op_s2',
        productId: 'prod_delivery',
        customerId: 'usr_cust_2',
        operatorId: 'op_a',
        currentState: 'Completed',
        status: 'completed',
        context: {
          currency: 'USD',
          quotedTotalMinor: 1000,
          finalTotalMinor: 1000,
          capturedAmountMinor: 1000,
          refundedAmountMinor: 100,
          tipMinor: -50,
          paymentStatus: 'captured',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'op_s3_other',
        productId: 'prod_ride',
        customerId: 'usr_cust_1',
        operatorId: 'op_b',
        currentState: 'Completed',
        status: 'completed',
        context: {
          currency: 'USD',
          quotedTotalMinor: 5000,
          finalTotalMinor: 5500,
          capturedAmountMinor: 5500,
          refundedAmountMinor: 0,
          tipMinor: 500,
          paymentStatus: 'captured',
        },
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: {
        verifyRequest: (req) => {
          const tok = req.headers.get('Authorization')?.replace('Bearer ', '');
          return tok ? (tokens[tok] ?? null) : null;
        },
      },
    });

    const req = (tok: string, path: string) =>
      server.fetch(
        new Request(`http://local${path}`, {
          headers: { Authorization: `Bearer ${tok}`, 'X-Kinetik-Tenant': TENANT },
        }),
      );

    // Customer and auditor rejected with 403 OPERATOR_REQUIRED
    for (const tok of ['cust1', 'auditor']) {
      const denied = await req(tok, '/v1/operator/reports/sessions');
      expect(denied.status).toBe(403);
      expect(((await denied.json()) as { error: { code: string } }).error.code).toBe(
        'OPERATOR_REQUIRED',
      );
    }

    // Operator gets only their own sessions & tips (pinned to auth.userId)
    const opARes = await req('opA', '/v1/operator/reports/sessions?groupBy=productId');
    expect(opARes.status).toBe(200);
    const opAJson = (await opARes.json()) as {
      data: {
        report: {
          count: number;
          byCurrency: Record<string, { tipMinor: number; netCapturedMinor: number }>;
          groups?: Record<string, { count: number }>;
        };
      };
    };
    expect(opAJson.data.report.count).toBe(2);
    expect(opAJson.data.report.byCurrency.USD).toMatchObject({
      tipMinor: 300,
      netCapturedMinor: 3200,
    });
    expect(opAJson.data.report.groups?.prod_ride?.count).toBe(1);
    expect(opAJson.data.report.groups?.prod_delivery?.count).toBe(1);

    // Operator passing matching operatorId succeeds
    const opASelfParam = await req('opA', '/v1/operator/reports/sessions?operatorId=op_a');
    expect(opASelfParam.status).toBe(200);

    // Operator passing mismatched operatorId or any customerId gets 403 FORBIDDEN
    const opAMismatch = await req('opA', '/v1/operator/reports/sessions?operatorId=op_b');
    expect(opAMismatch.status).toBe(403);
    expect(((await opAMismatch.json()) as { error: { code: string } }).error.code).toBe(
      'FORBIDDEN',
    );

    const opACustomer = await req('opA', '/v1/operator/reports/sessions?customerId=usr_cust_1');
    expect(opACustomer.status).toBe(403);
    expect(((await opACustomer.json()) as { error: { code: string } }).error.code).toBe(
      'FORBIDDEN',
    );

    // Invalid groupBy returns 400 INVALID_QUERY
    const badGroup = await req('opA', '/v1/operator/reports/sessions?groupBy=currency');
    expect(badGroup.status).toBe(400);
    expect(((await badGroup.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_QUERY',
    );

    // Admin and system are allowed and can inspect tenant-wide or filter by operatorId/customerId
    const adminAll = await req('admin', '/v1/operator/reports/sessions');
    expect(adminAll.status).toBe(200);
    const adminAllJson = (await adminAll.json()) as {
      data: { report: { count: number; byCurrency: Record<string, { tipMinor: number }> } };
    };
    expect(adminAllJson.data.report.count).toBe(3);
    expect(adminAllJson.data.report.byCurrency.USD?.tipMinor).toBe(800);

    const sysFiltered = await req(
      'system',
      '/v1/operator/reports/sessions?operatorId=op_b&customerId=usr_cust_1',
    );
    expect(sysFiltered.status).toBe(200);
    const sysJson = (await sysFiltered.json()) as {
      data: { report: { count: number; byCurrency: Record<string, { tipMinor: number }> } };
    };
    expect(sysJson.data.report.count).toBe(1);
    expect(sysJson.data.report.byCurrency.USD?.tipMinor).toBe(500);
  });

  it('returns compact quoteSummary on GET /v1/checkout/sessions for both created and legacy batch-hydrated sessions', async () => {
    const storage = new MemoryStorageAdapter();
    const adminAuth: KinetikAuthContext = { userId: 'usr_admin', role: 'admin', tenantId: TENANT };

    await storage.saveRuleSet(
      TENANT,
      validateRuleSet({
        id: 'rs_qs',
        tenantId: TENANT,
        name: 'Pricing',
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
            actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 1500 }],
          },
        ],
      }),
    );
    await storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_qs',
        tenantId: TENANT,
        name: 'Flow',
        version: 1,
        initialState: 'Open',
        states: {
          Open: {
            id: 'Open',
            label: 'Open',
            terminal: true,
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [],
          },
        },
      }),
    );
    await storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_qs',
        tenantId: TENANT,
        slug: 'ride-qs',
        name: 'Ride QS',
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_qs',
        defaultWorkflowId: 'wf_qs',
        active: true,
        inputSchema: { type: 'object', properties: { pickupLabel: { type: 'string' } } },
        fulfillmentConfig: { deliveryMethod: 'api_entitlement' },
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      now: () => '2026-12-25T12:00:00.000Z',
      auth: { verifyRequest: () => adminAuth },
    });

    // 1. Newly created session persists compact quoteSummary
    const qNewRes = await server.fetch(
      new Request('http://local/v1/quotes', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ productSlug: 'ride-qs', inputs: { pickupLabel: 'Airport' } }),
      }),
    );
    const qNew = ((await qNewRes.json()) as { data: { quote: StoredQuote } }).data.quote;
    const sNewRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ quoteId: qNew.id }),
      }),
    );
    expect(sNewRes.status).toBe(201);
    const sNew = ((await sNewRes.json()) as { data: { session: CheckoutSession } }).data.session;
    expect(sNew.quoteSummary).toEqual({
      id: qNew.id,
      productSlug: 'ride-qs',
      inputs: { pickupLabel: 'Airport' },
      subtotalMinor: 1500,
      totalMinor: 1500,
      currency: 'USD',
    });
    expect('trace' in (sNew.quoteSummary ?? {})).toBe(false);

    // 2. Two legacy sessions lacking persisted quoteSummary get batch-hydrated via getQuotesByIds
    const qLeg1: StoredQuote = {
      ...qNew,
      id: 'qt_legacy_1',
      cartContext: { quantity: 1, inputs: { pickupLabel: 'Dock A' } },
    };
    const qLeg2: StoredQuote = {
      ...qNew,
      id: 'qt_legacy_2',
      cartContext: { quantity: 1, inputs: { pickupLabel: 'Dock B' } },
    };
    await storage.saveQuote(TENANT, qLeg1);
    await storage.saveQuote(TENANT, qLeg2);
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_legacy_1',
        quoteId: 'qt_legacy_1',
        updatedAt: '2026-12-25T11:00:00.000Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 's_legacy_2',
        quoteId: 'qt_legacy_2',
        updatedAt: '2026-12-25T10:00:00.000Z',
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({ id: 's_no_quote', updatedAt: '2026-12-25T09:00:00.000Z' }),
    );

    const batchSpy = vi.spyOn(storage, 'getQuotesByIds');
    const singleSpy = vi.spyOn(storage, 'getQuoteById');
    const listRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { data: { sessions: CheckoutSession[] } };
    const byId = new Map(listJson.data.sessions.map((s) => [s.id, s]));
    expect(byId.get(sNew.id)?.quoteSummary).toEqual(sNew.quoteSummary);
    expect(byId.get('s_legacy_1')?.quoteSummary?.inputs).toEqual({ pickupLabel: 'Dock A' });
    expect(byId.get('s_legacy_2')?.quoteSummary?.inputs).toEqual({ pickupLabel: 'Dock B' });
    expect(byId.get('s_no_quote')?.quoteSummary).toBeUndefined();
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy).toHaveBeenCalledWith(TENANT, ['qt_legacy_1', 'qt_legacy_2']);
    expect(singleSpy).not.toHaveBeenCalled();
    batchSpy.mockRestore();
    singleSpy.mockRestore();

    // 3. Fallback when adapter omits optional getQuotesByIds
    const fallbackStorage: typeof storage = Object.assign(
      Object.create(Object.getPrototypeOf(storage)),
      storage,
      { getQuotesByIds: undefined },
    );
    const fallbackServer = createKinetikServer({
      storage: fallbackStorage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: { verifyRequest: () => adminAuth },
    });
    const fallbackRes = await fallbackServer.fetch(
      new Request('http://local/v1/checkout/sessions', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackJson = (await fallbackRes.json()) as { data: { sessions: CheckoutSession[] } };
    const fbById = new Map(fallbackJson.data.sessions.map((s) => [s.id, s]));
    expect(fbById.get('s_legacy_1')?.quoteSummary?.inputs).toEqual({ pickupLabel: 'Dock A' });
    expect(fbById.get('s_legacy_2')?.quoteSummary?.inputs).toEqual({ pickupLabel: 'Dock B' });
  });

  it('includes quote metrics in quoteSummary on session creation and list hydration', async () => {
    const storage = new MemoryStorageAdapter();
    const adminAuth: KinetikAuthContext = { userId: 'usr_admin', role: 'admin', tenantId: TENANT };

    await storage.saveRuleSet(
      TENANT,
      validateRuleSet({
        id: 'rs_metrics',
        tenantId: TENANT,
        name: 'Pricing',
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
            actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 1500 }],
          },
        ],
      }),
    );
    await storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_metrics',
        tenantId: TENANT,
        name: 'Flow',
        version: 1,
        initialState: 'Open',
        states: {
          Open: {
            id: 'Open',
            label: 'Open',
            terminal: true,
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [],
          },
        },
      }),
    );
    await storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_metrics',
        tenantId: TENANT,
        slug: 'ride-metrics',
        name: 'Ride Metrics',
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultRuleSetId: 'rs_metrics',
        defaultWorkflowId: 'wf_metrics',
        active: true,
        inputSchema: { type: 'object', properties: { pickupLabel: { type: 'string' } } },
        fulfillmentConfig: { deliveryMethod: 'api_entitlement' },
      }),
    );

    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      now: () => '2026-12-25T12:00:00.000Z',
      auth: { verifyRequest: () => adminAuth },
    });

    const qRes = await server.fetch(
      new Request('http://local/v1/quotes', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productSlug: 'ride-metrics',
          inputs: { pickupLabel: 'Airport' },
          metrics: { distanceMiles: 8.4, durationMinutes: 19 },
        }),
      }),
    );
    expect(qRes.status).toBe(201);
    const quote = ((await qRes.json()) as { data: { quote: StoredQuote } }).data.quote;

    const sRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ quoteId: quote.id }),
      }),
    );
    expect(sRes.status).toBe(201);
    const created = (await sRes.json()) as {
      data: { session: CheckoutSession; quoteSummary: unknown };
    };
    const expectedSummary = {
      id: quote.id,
      productSlug: 'ride-metrics',
      inputs: { pickupLabel: 'Airport' },
      metrics: { distanceMiles: 8.4, durationMinutes: 19 },
      subtotalMinor: 1500,
      totalMinor: 1500,
      currency: 'USD',
    };
    expect(created.data.quoteSummary).toEqual(expectedSummary);
    expect(created.data.session.quoteSummary).toEqual(expectedSummary);

    // Legacy session without persisted quoteSummary also receives metrics via list hydration
    const { quoteSummary: _omitted, ...legacySession } = created.data.session;
    await storage.saveSession(TENANT, {
      ...legacySession,
      id: 'sess_legacy_metrics',
      updatedAt: '2026-12-25T11:00:00.000Z',
    });

    const listRes = await server.fetch(
      new Request('http://local/v1/checkout/sessions', {
        headers: { Authorization: 'Bearer admin', 'X-Kinetik-Tenant': TENANT },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { data: { sessions: CheckoutSession[] } };
    const byId = new Map(listJson.data.sessions.map((s) => [s.id, s]));
    expect(byId.get(created.data.session.id)?.quoteSummary).toEqual(expectedSummary);
    expect(byId.get('sess_legacy_metrics')?.quoteSummary).toEqual(expectedSummary);
  });

  it('restricts session metadata to back-office roles, validates keys, filters include/exclude, and groups reports by day/status/state', async () => {
    const storage = new MemoryStorageAdapter();
    const tokens: Record<string, KinetikAuthContext> = {
      ...authMap,
      admin: { userId: 'usr_admin', role: 'admin', tenantId: TENANT },
      system: { userId: 'usr_system', role: 'system', tenantId: TENANT },
      opA: { userId: 'op_a', role: 'operator', tenantId: TENANT },
    };

    await storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'wf_meta',
        tenantId: TENANT,
        name: 'Meta Flow',
        version: 1,
        initialState: 'Open',
        states: {
          Open: {
            id: 'Open',
            label: 'Open',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
            transitions: [],
          },
        },
      }),
    );
    await storage.saveProduct(
      TENANT,
      validateProduct({
        id: 'prod_meta',
        tenantId: TENANT,
        slug: 'ride-meta',
        name: 'Ride Meta',
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultWorkflowId: 'wf_meta',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: { deliveryMethod: 'api_entitlement' },
      }),
    );

    let nowValue = '2026-12-25T23:30:00-05:00'; // 2026-12-26T04:30:00Z
    const server = createKinetikServer({
      storage,
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      now: () => nowValue,
      auth: {
        verifyRequest: (req) => {
          const tok = req.headers.get('Authorization')?.replace('Bearer ', '');
          return tok ? (tokens[tok] ?? null) : null;
        },
      },
    });

    const postCreate = (tok: string, rawBody: string) =>
      server.fetch(
        new Request('http://local/v1/checkout/sessions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tok}`,
            'Content-Type': 'application/json',
            'X-Kinetik-Tenant': TENANT,
          },
          body: rawBody,
        }),
      );

    // Customer and operator cannot set metadata
    for (const tok of ['cust1', 'op1']) {
      const denied = await postCreate(
        tok,
        JSON.stringify({ productId: 'prod_meta', metadata: { synthetic: true } }),
      );
      expect(denied.status).toBe(403);
      expect(((await denied.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    }

    // Admin and system succeed and persist metadata
    const adminCreatedRes = await postCreate(
      'admin',
      JSON.stringify({
        productId: 'prod_meta',
        metadata: { synthetic: true, batch: 3, tag: 'seed' },
      }),
    );
    expect(adminCreatedRes.status).toBe(201);
    const adminCreated = ((await adminCreatedRes.json()) as { data: { session: CheckoutSession } })
      .data.session;
    expect(adminCreated.metadata).toEqual({ synthetic: true, batch: 3, tag: 'seed' });

    nowValue = '2026-12-25T18:00:00.000Z';
    const sysCreatedRes = await postCreate(
      'system',
      JSON.stringify({
        productId: 'prod_meta',
        metadata: { synthetic: false, batch: 3 },
      }),
    );
    expect(sysCreatedRes.status).toBe(201);
    const sysCreated = ((await sysCreatedRes.json()) as { data: { session: CheckoutSession } }).data
      .session;
    expect(sysCreated.metadata).toEqual({ synthetic: false, batch: 3 });

    // Invalid metadata keys & values on create -> 400 VALIDATION_ERROR
    const badCreateBodies = [
      '{"productId":"prod_meta","metadata":{"__proto__":true}}',
      '{"productId":"prod_meta","metadata":{"constructor":"x"}}',
      '{"productId":"prod_meta","metadata":{"prototype":true}}',
      '{"productId":"prod_meta","metadata":{"bad key":true}}',
      '{"productId":"prod_meta","metadata":{"nested":{"a":1}}}',
      '{"productId":"prod_meta","metadata":null}',
    ];
    for (const raw of badCreateBodies) {
      const bad = await postCreate('admin', raw);
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: { code: string } }).error.code).toBe(
        'VALIDATION_ERROR',
      );
    }

    // Seed two real rides (one with no metadata, one without synthetic key) with tips & currency
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'real_no_meta',
        productId: 'prod_meta',
        operatorId: 'op_a',
        currentState: 'Completed',
        status: 'completed',
        createdAt: '2026-12-25T23:30:00-05:00', // UTC 2026-12-26
        updatedAt: '2026-12-26T04:30:00.000Z',
        context: {
          currency: 'USD',
          capturedAmountMinor: 2000,
          tipMinor: 300,
          paymentStatus: 'captured',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'real_no_synth_key',
        productId: 'prod_meta',
        operatorId: 'op_a',
        currentState: 'Cancelled',
        status: 'completed',
        createdAt: '2026-12-25T15:00:00.000Z', // UTC 2026-12-25
        updatedAt: '2026-12-25T15:00:00.000Z',
        metadata: { channel: 'mobile' },
        context: {
          currency: 'USD',
          capturedAmountMinor: 500,
          refundedAmountMinor: 500,
          tipMinor: 0,
          paymentStatus: 'refunded',
        },
      }),
    );
    await storage.saveSession(
      TENANT,
      makeSession({
        id: 'synth_op_a',
        productId: 'prod_meta',
        operatorId: 'op_a',
        currentState: 'Completed',
        status: 'completed',
        createdAt: '2026-12-26T10:00:00.000Z',
        updatedAt: '2026-12-26T10:00:00.000Z',
        metadata: { synthetic: true, batch: 3 },
        context: {
          currency: 'USD',
          capturedAmountMinor: 8000,
          tipMinor: 900,
          paymentStatus: 'captured',
        },
      }),
    );

    const get = (tok: string, path: string) =>
      server.fetch(
        new Request(`http://local${path}`, {
          headers: { Authorization: `Bearer ${tok}`, 'X-Kinetik-Tenant': TENANT },
        }),
      );

    // Invalid filter keys & > 20 entries rejected with 400 INVALID_QUERY on list and report routes
    const badFilterQueries = [
      'metadata.__proto__=true',
      'excludeMetadata.constructor=x',
      'metadata.bad$key=1',
      'metadata.=true',
      Array.from({ length: 21 }, (_, i) => `metadata.k${i}=1`).join('&'),
    ];
    for (const qs of badFilterQueries) {
      for (const path of [
        '/v1/checkout/sessions',
        '/v1/admin/reports/sessions',
        '/v1/operator/reports/sessions',
      ]) {
        const res = await get('admin', `${path}?${qs}`);
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          'INVALID_QUERY',
        );
      }
    }

    // List sessions with metadata & excludeMetadata
    const listSynth = (await (
      await get('admin', '/v1/checkout/sessions?metadata.synthetic=true')
    ).json()) as { data: { sessions: CheckoutSession[] } };
    expect(listSynth.data.sessions.map((s) => s.id).sort()).toEqual(
      [adminCreated.id, 'synth_op_a'].sort(),
    );

    const listReal = (await (
      await get('admin', '/v1/checkout/sessions?excludeMetadata.synthetic=true')
    ).json()) as { data: { sessions: CheckoutSession[] } };
    expect(listReal.data.sessions.map((s) => s.id).sort()).toEqual(
      [sysCreated.id, 'real_no_meta', 'real_no_synth_key'].sort(),
    );

    // Admin report grouped by day excludes synthetic rides and rolls 23:30-05:00 into 2026-12-26 UTC
    const adminDayJson = (await (
      await get('admin', '/v1/admin/reports/sessions?excludeMetadata.synthetic=true&groupBy=day')
    ).json()) as {
      data: {
        report: {
          count: number;
          groupBy: string;
          groups: Record<
            string,
            {
              count: number;
              byCurrency: Record<string, { tipMinor: number; netCapturedMinor: number }>;
            }
          >;
        };
      };
    };
    expect(adminDayJson.data.report.count).toBe(3);
    expect(adminDayJson.data.report.groupBy).toBe('day');
    expect(Object.keys(adminDayJson.data.report.groups).sort()).toEqual([
      '2026-12-25',
      '2026-12-26',
    ]);
    expect(adminDayJson.data.report.groups['2026-12-25']?.count).toBe(2);
    expect(adminDayJson.data.report.groups['2026-12-26']?.count).toBe(1);
    expect(adminDayJson.data.report.groups['2026-12-26']?.byCurrency.USD).toMatchObject({
      tipMinor: 300,
      netCapturedMinor: 2000,
    });

    // Operator report supports status, state, day, and excludeMetadata while scoped to op_a
    const opStateJson = (await (
      await get('opA', '/v1/operator/reports/sessions?excludeMetadata.synthetic=true&groupBy=state')
    ).json()) as {
      data: {
        report: { count: number; groupBy: string; groups: Record<string, { count: number }> };
      };
    };
    expect(opStateJson.data.report.count).toBe(2);
    expect(opStateJson.data.report.groupBy).toBe('state');
    expect(opStateJson.data.report.groups.Completed?.count).toBe(1);
    expect(opStateJson.data.report.groups.Cancelled?.count).toBe(1);

    const opStatusJson = (await (
      await get('opA', '/v1/operator/reports/sessions?metadata.synthetic=true&groupBy=status')
    ).json()) as {
      data: {
        report: {
          count: number;
          groupBy: string;
          byCurrency: Record<string, { tipMinor: number }>;
          groups: Record<string, { count: number }>;
        };
      };
    };
    expect(opStatusJson.data.report.count).toBe(1);
    expect(opStatusJson.data.report.groupBy).toBe('status');
    expect(opStatusJson.data.report.byCurrency.USD?.tipMinor).toBe(900);
    expect(opStatusJson.data.report.groups.completed?.count).toBe(1);

    // Timezone-aware groupBy=day shifts 2026-12-26T04:30:00Z into 2026-12-25 in America/Los_Angeles
    const adminPstJson = (await (
      await get(
        'admin',
        '/v1/admin/reports/sessions?excludeMetadata.synthetic=true&groupBy=day&timeZone=America/Los_Angeles',
      )
    ).json()) as {
      data: {
        report: {
          count: number;
          groupBy: string;
          groups: Record<
            string,
            {
              count: number;
              byCurrency: Record<string, { tipMinor: number; netCapturedMinor: number }>;
            }
          >;
        };
      };
    };
    expect(adminPstJson.data.report.count).toBe(3);
    expect(adminPstJson.data.report.groupBy).toBe('day');
    expect(Object.keys(adminPstJson.data.report.groups)).toEqual(['2026-12-25']);
    expect(adminPstJson.data.report.groups['2026-12-25']?.count).toBe(3);
    expect(adminPstJson.data.report.groups['2026-12-25']?.byCurrency.USD).toMatchObject({
      tipMinor: 300,
      netCapturedMinor: 2000,
    });

    const opPstJson = (await (
      await get(
        'opA',
        '/v1/operator/reports/sessions?excludeMetadata.synthetic=true&groupBy=day&timeZone=America/Los_Angeles',
      )
    ).json()) as {
      data: {
        report: {
          count: number;
          groupBy: string;
          groups: Record<string, { count: number }>;
        };
      };
    };
    expect(opPstJson.data.report.count).toBe(2);
    expect(opPstJson.data.report.groupBy).toBe('day');
    expect(Object.keys(opPstJson.data.report.groups)).toEqual(['2026-12-25']);
    expect(opPstJson.data.report.groups['2026-12-25']?.count).toBe(2);

    // Invalid timeZone rejected with 400 INVALID_QUERY on both report routes
    for (const path of ['/v1/admin/reports/sessions', '/v1/operator/reports/sessions']) {
      const badTzRes = await get('admin', `${path}?groupBy=day&timeZone=Mars/Olympus`);
      expect(badTzRes.status).toBe(400);
      expect(((await badTzRes.json()) as { error: { code: string } }).error.code).toBe(
        'INVALID_QUERY',
      );
    }
  });
});
