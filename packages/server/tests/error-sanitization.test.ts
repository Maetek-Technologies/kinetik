import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { KinetikError } from '@maetek/kinetik-core';
import { describe, expect, it, vi } from 'vitest';
import { createKinetikServer, mapErrorToHttp } from '../src';
import { TENANT, setup } from './harness';

describe('500 error sanitization', () => {
  it('hides internal error messages from 500 responses and invokes onError hook', async () => {
    const rawError = new Error('ECONNREFUSED postgres://admin:secret@10.0.0.5:5432/prod');
    const onError = vi.fn();
    const t = await setup({ config: { onError } });

    t.storage.getSessionById = async () => {
      throw rawError;
    };

    const res = await t.call('alice', 'GET', '/v1/checkout/sessions/sess_missing');
    const body = res.body as unknown as {
      ok: boolean;
      error: { code: string; message: string };
    };

    expect(res.status).toBe(500);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('An unexpected internal error occurred');
    expect(body.error.message).not.toContain('postgres://');
    expect(body.error.message).not.toContain('10.0.0.5');

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(rawError, {
      method: 'GET',
      path: '/v1/checkout/sessions/sess_missing',
      tenantId: TENANT,
    });
  });

  it('invokes onError safely without tenantId when an unexpected error occurs before auth', async () => {
    const rawError = new Error('JWT JWKS endpoint unreachable at https://internal.idp:8443');
    const onError = vi.fn();
    const server = createKinetikServer({
      storage: new MemoryStorageAdapter(),
      payments: new MemoryPaymentAdapter(),
      eventBus: new MemoryEventBusAdapter(),
      auth: {
        verifyRequest: () => {
          throw rawError;
        },
      },
      onError,
    });

    const response = await server.fetch(new Request('http://localhost:4000/v1/checkout/sessions'));
    const body = (await response.json()) as {
      ok: boolean;
      error: { code: string; message: string };
    };

    expect(response.status).toBe(500);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('An unexpected internal error occurred');
    expect(body.error.message).not.toContain('internal.idp');

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(rawError, {
      method: 'GET',
      path: '/v1/checkout/sessions',
      tenantId: undefined,
    });
  });

  it('maps KinetikError PAYMENT_CONFIGURATION_ERROR to HTTP 502', () => {
    const mapped = mapErrorToHttp(
      new KinetikError(
        'PAYMENT_CONFIGURATION_ERROR',
        'This account is not eligible for the requested card features',
      ),
    );
    expect(mapped.status).toBe(502);
    expect(mapped.body.ok).toBe(false);
    expect(mapped.body.error.code).toBe('PAYMENT_CONFIGURATION_ERROR');
  });

  it('returns sanitized 500 JSON envelope without unhandled rejection when onError throws or rejects', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      // 1) Synchronously throwing onError
      const syncThrowHook = vi.fn(() => {
        throw new Error('sentry transport crashed synchronously');
      });
      const tSync = await setup({ config: { onError: syncThrowHook } });
      tSync.storage.getSessionById = async () => {
        throw new Error('DB secret password=supersecret');
      };

      const resSync = await tSync.call('alice', 'GET', '/v1/checkout/sessions/sess_boom_sync');
      const bodySync = resSync.body as unknown as {
        ok: boolean;
        error: { code: string; message: string };
      };
      expect(resSync.status).toBe(500);
      expect(bodySync).toEqual({
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected internal error occurred',
        },
      });
      expect(syncThrowHook).toHaveBeenCalledTimes(1);

      // 2) Async-rejecting onError
      const asyncRejectHook = vi.fn(async () => {
        await Promise.resolve();
        throw new Error('async telemetry sink rejected');
      });
      const tAsync = await setup({ config: { onError: asyncRejectHook } });
      tAsync.storage.getSessionById = async () => {
        throw new Error('DB secret password=supersecret2');
      };

      const resAsync = await tAsync.call('alice', 'GET', '/v1/checkout/sessions/sess_boom_async');
      const bodyAsync = resAsync.body as unknown as {
        ok: boolean;
        error: { code: string; message: string };
      };
      expect(resAsync.status).toBe(500);
      expect(bodyAsync).toEqual({
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected internal error occurred',
        },
      });
      expect(asyncRejectHook).toHaveBeenCalledTimes(1);

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
