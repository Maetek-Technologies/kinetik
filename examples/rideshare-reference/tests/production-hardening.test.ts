import { MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { describe, expect, it } from 'vitest';
import { DEMO_TOKENS, METRORIDE_TENANT_ID, createMetroRideApp } from '../src/index';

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
});
