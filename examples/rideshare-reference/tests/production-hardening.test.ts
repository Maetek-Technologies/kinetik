import { MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { type FetchLike, createKinetikClient } from '@maetek/kinetik-client';
import { describe, expect, it } from 'vitest';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '../src/index';

describe('MetroRide production hardening', () => {
  it('locks out hardcoded demo tokens when explicit tokens are provided', async () => {
    const customAdmin = 'prod_admin_token_1234567890';
    const { fetch } = await createMetroRideApp({
      tokens: { admin: customAdmin },
    });

    const demoAttempt = await fetch(
      new Request('http://api.local/v1/catalog/products/metroride-standard', {
        headers: {
          Authorization: `Bearer ${DEMO_TOKENS.rider}`,
          'X-Kinetik-Tenant': METRORIDE_TENANT_ID,
        },
      }),
    );
    expect(demoAttempt.status).toBe(401);

    const adminAttempt = await fetch(
      new Request('http://api.local/v1/catalog/products/metroride-standard', {
        headers: {
          Authorization: `Bearer ${customAdmin}`,
          'X-Kinetik-Tenant': METRORIDE_TENANT_ID,
        },
      }),
    );
    expect(adminAttempt.status).toBe(200);
  });

  it('handles CORS preflight and allowlists origins strictly', async () => {
    const { fetch } = await createMetroRideApp({
      corsOrigins: ['https://kinetik.build', 'https://studio.kinetik.build'],
    });

    const allowedPreflight = await fetch(
      new Request('http://api.local/v1/quotes', {
        method: 'OPTIONS',
        headers: { Origin: 'https://studio.kinetik.build' },
      }),
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://studio.kinetik.build',
    );
    expect(allowedPreflight.headers.get('Access-Control-Allow-Headers')).toContain(
      'X-Kinetik-Tenant',
    );

    const deniedPreflight = await fetch(
      new Request('http://api.local/v1/quotes', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
    );
    expect(deniedPreflight.status).toBe(403);
    expect(deniedPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const allowedHealth = await fetch(
      new Request('http://api.local/v1/health', {
        headers: { Origin: 'https://kinetik.build' },
      }),
    );
    expect(allowedHealth.status).toBe(200);
    expect(allowedHealth.headers.get('Access-Control-Allow-Origin')).toBe('https://kinetik.build');

    const deniedHealth = await fetch(
      new Request('http://api.local/v1/health', {
        headers: { Origin: 'https://evil.example' },
      }),
    );
    expect(deniedHealth.status).toBe(200);
    expect(deniedHealth.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('seeds idempotently across repeated startups against persistent storage', async () => {
    const sharedStorage = new MemoryStorageAdapter();
    await createMetroRideApp({ storage: sharedStorage });
    await createMetroRideApp({ storage: sharedStorage });

    const products = await sharedStorage.listProducts(METRORIDE_TENANT_ID);
    expect(products).toHaveLength(2);
  });

  it('enforces MetroRide 120s free window / $5 cancellation fee and supports listSessions dispatch', async () => {
    let now = '2026-12-23T18:00:00Z';
    const { fetch, payments } = await createMetroRideApp({ now: () => now });
    const inProcessFetch: FetchLike = async (input, init) => fetch(new Request(input, init));

    const rider = createKinetikClient({
      baseUrl: 'http://api.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.rider,
      fetch: inProcessFetch,
    });
    const driver = createKinetikClient({
      baseUrl: 'http://api.local',
      tenantId: METRORIDE_TENANT_ID,
      getAuthToken: () => DEMO_TOKENS.driver,
      fetch: inProcessFetch,
    });

    const bookAndMatch = async () => {
      const { quote } = await rider.createQuote({
        productSlug: 'metroride-standard',
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 1,
        },
      });
      const { session } = await rider.createSession({ quoteId: quote.id });
      await rider.dispatchEvent(session.id, {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: 'pm_cancel_card' },
      });
      const queue = await driver.listSessions({ state: 'PreAuthHold', status: 'active' });
      expect(queue.sessions.some((s) => s.id === session.id)).toBe(true);
      await driver.dispatchEvent(session.id, {
        event: 'OPERATOR_ASSIGNED',
      });
      return session.id;
    };

    // 1. Free customer cancellation within 120s (at +60s)
    const freeSessionId = await bookAndMatch();
    now = '2026-12-23T18:01:00Z';
    const freeCancel = await rider.dispatchEvent(freeSessionId, { event: 'CANCEL' });
    expect(freeCancel.session.context.cancellationFeeMinor).toBe(0);
    const freeIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(freeCancel.session.context.paymentIntentId),
    );
    expect(freeIntent?.status).toBe('released');

    // 2. Late customer cancellation (> 120s, at +180s) captures $5.00 fee
    now = '2026-12-23T18:10:00Z';
    const lateSessionId = await bookAndMatch();
    now = '2026-12-23T18:13:00Z';
    const lateCancel = await rider.dispatchEvent(lateSessionId, { event: 'CANCEL' });
    expect(lateCancel.session.context.cancellationFeeMinor).toBe(500);
    const lateIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(lateCancel.session.context.paymentIntentId),
    );
    expect(lateIntent?.status).toBe('captured');
    expect(lateIntent?.capturedAmountMinor).toBe(500);

    // 3. Late operator cancellation (> 120s) never charges rider
    now = '2026-12-23T18:20:00Z';
    const opCancelSessionId = await bookAndMatch();
    now = '2026-12-23T18:25:00Z';
    const opCancel = await driver.dispatchEvent(opCancelSessionId, { event: 'CANCEL' });
    expect(opCancel.session.context.cancellationFeeMinor).toBe(0);
    const opIntent = await payments.getPaymentIntent(
      METRORIDE_TENANT_ID,
      String(opCancel.session.context.paymentIntentId),
    );
    expect(opIntent?.status).toBe('released');

    // Rider trip history shows all 3 sessions
    const riderHistory = await rider.listSessions();
    expect(riderHistory.sessions).toHaveLength(3);

    // Demo auditor token can read sessions and reconciliation, but gets 403 on mutations
    const auditorHeaders = {
      Authorization: `Bearer ${DEMO_TOKENS.auditor}`,
      'X-Kinetik-Tenant': METRORIDE_TENANT_ID,
    };
    const auditorList = await fetch(
      new Request('http://api.local/v1/checkout/sessions', { headers: auditorHeaders }),
    );
    expect(auditorList.status).toBe(200);
    const auditorReconcile = await fetch(
      new Request('http://api.local/v1/admin/reconciliation', { headers: auditorHeaders }),
    );
    expect(auditorReconcile.status).toBe(200);
    const auditorWrite = await fetch(
      new Request('http://api.local/v1/admin/sweep', {
        method: 'POST',
        headers: { ...auditorHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      }),
    );
    expect(auditorWrite.status).toBe(403);
  });

  it('supports explicit auditor token while locking out demo auditor token', async () => {
    const customAuditor = 'prod_auditor_token_1234567890';
    const { fetch } = await createMetroRideApp({
      tokens: { admin: 'prod_admin_token_1234567890', auditor: customAuditor },
    });

    const demoAuditorAttempt = await fetch(
      new Request('http://api.local/v1/admin/reconciliation', {
        headers: {
          Authorization: `Bearer ${DEMO_TOKENS.auditor}`,
          'X-Kinetik-Tenant': METRORIDE_TENANT_ID,
        },
      }),
    );
    expect(demoAuditorAttempt.status).toBe(401);

    const customAuditorRead = await fetch(
      new Request('http://api.local/v1/admin/reconciliation', {
        headers: {
          Authorization: `Bearer ${customAuditor}`,
          'X-Kinetik-Tenant': METRORIDE_TENANT_ID,
        },
      }),
    );
    expect(customAuditorRead.status).toBe(200);
  });
});
