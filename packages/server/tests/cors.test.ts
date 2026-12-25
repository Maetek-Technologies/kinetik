import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { describe, expect, it } from 'vitest';
import { createKinetikServer } from '../src';

describe('server CORS support', () => {
  it('handles OPTIONS preflight before auth when cors: true', async () => {
    const server = createKinetikServer({
      storage: new MemoryStorageAdapter(),
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      cors: true,
      auth: { verifyRequest: () => null },
    });

    const preflight = await server.fetch(
      new Request('http://localhost:4000/v1/admin/products', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://studio.kinetik.build',
          'Access-Control-Request-Method': 'POST',
        },
      }),
    );

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://studio.kinetik.build',
    );
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('X-Kinetik-Tenant');
  });

  it('enforces strict origin allowlists and rejects disallowed preflights with 403', async () => {
    const server = createKinetikServer({
      storage: new MemoryStorageAdapter(),
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      cors: { origins: ['https://studio.kinetik.build'] },
      auth: { verifyRequest: () => null },
    });

    const allowed = await server.fetch(
      new Request('http://localhost:4000/v1/health', {
        headers: { Origin: 'https://studio.kinetik.build' },
      }),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://studio.kinetik.build');
    expect(allowed.headers.get('Access-Control-Expose-Headers')).toContain('ETag');
    expect(allowed.headers.get('Access-Control-Expose-Headers')).toContain(
      'X-Idempotency-Replayed',
    );

    const unallowedGet = await server.fetch(
      new Request('http://localhost:4000/v1/health', {
        headers: { Origin: 'https://evil.example' },
      }),
    );
    expect(unallowedGet.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(unallowedGet.headers.get('Access-Control-Expose-Headers')).toBeNull();

    const denied = await server.fetch(
      new Request('http://localhost:4000/v1/admin/products', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('runs the $25 Quickstart checkout flow cleanly with cors: true', async () => {
    const server = createKinetikServer({
      storage: new MemoryStorageAdapter(),
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      cors: true,
      auth: {
        verifyRequest: (req) => {
          const token = req.headers.get('Authorization')?.replace('Bearer ', '');
          if (token === 'admin_token') {
            return { userId: 'usr_admin', role: 'admin', tenantId: 'tnt_demo' };
          }
          if (token === 'customer_token') {
            return { userId: 'usr_cust', role: 'customer', tenantId: 'tnt_demo' };
          }
          return null;
        },
      },
    });

    const call = async (method: string, path: string, token: string, body?: unknown) =>
      server.fetch(
        new Request(`http://localhost:4000${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Kinetik-Tenant': 'tnt_demo',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(method === 'POST' ? { 'Idempotency-Key': `idem_${path}_${method}` } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );

    expect(
      (
        await call('POST', '/v1/admin/products', 'admin_token', {
          id: 'prod_pass',
          tenantId: 'tnt_demo',
          slug: 'day-pass',
          name: 'Coworking Day Pass',
          archetype: 'digital',
          baseCurrency: 'USD',
          defaultRuleSetId: 'rs_pass',
          defaultWorkflowId: 'wf_retail',
          active: true,
          inputSchema: {
            type: 'object',
            required: ['email'],
            properties: { email: { type: 'string', format: 'email' } },
          },
          fulfillmentConfig: { deliveryMethod: 'email' },
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await call('POST', '/v1/admin/rulesets', 'admin_token', {
          id: 'rs_pass',
          tenantId: 'tnt_demo',
          name: 'Flat $25 Pass',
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
              actions: [{ type: 'add_fixed', code: 'BASE', label: 'Day Pass', amountMinor: 2500 }],
            },
          ],
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await call('POST', '/v1/admin/workflows', 'admin_token', {
          id: 'wf_retail',
          tenantId: 'tnt_demo',
          name: 'Linear Checkout',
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
                  event: 'SUBMIT_PAYMENT',
                  target: 'Receipt',
                  allowedActors: ['customer'],
                  effects: [{ type: 'CAPTURE_PAYMENT' }],
                },
              ],
            },
            Receipt: {
              id: 'Receipt',
              label: 'Receipt',
              terminal: true,
              uiStepSchema: { stepType: 'receipt' },
              transitions: [],
            },
          },
        })
      ).status,
    ).toBe(201);

    const quoteRes = await call('POST', '/v1/quotes', 'customer_token', {
      productSlug: 'day-pass',
      inputs: { email: 'dev@kinetik.build' },
    });
    expect(quoteRes.status).toBe(201);
    const quoteId = ((await quoteRes.json()) as { data: { quote: { id: string } } }).data.quote.id;

    const sessRes = await call('POST', '/v1/checkout/sessions', 'customer_token', { quoteId });
    expect(sessRes.status).toBe(201);
    const sessionId = ((await sessRes.json()) as { data: { session: { id: string } } }).data.session
      .id;

    const doneRes = await call(
      'POST',
      `/v1/checkout/sessions/${sessionId}/events`,
      'customer_token',
      { event: 'SUBMIT_PAYMENT', payload: { paymentMethodId: 'pm_card_visa' } },
    );
    expect(doneRes.status).toBe(200);
    const doneData = (
      (await doneRes.json()) as {
        data: { toState: string; session: { context: { capturedAmountMinor: number } } };
      }
    ).data;
    expect(doneData.toState).toBe('Receipt');
    expect(doneData.session.context.capturedAmountMinor).toBe(2500);
  });
});
