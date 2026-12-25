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

  it('forwards operational payment errors and upstream causes to onError while keeping HTTP JSON sanitized', async () => {
    const rawInvalidReq = new Error(
      'No such customer: cus_secret999 (sess_1:CREATE_PAYMENT_HOLD:0)',
    );
    const wrappedOperational = new KinetikError(
      'PAYMENT_FAILED',
      'Payment could not be processed',
      { operation: 'capture', stripeCode: 'idempotency_error', statusCode: 400 },
    );
    Object.defineProperty(wrappedOperational, 'cause', {
      value: rawInvalidReq,
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const configError = new KinetikError(
      'PAYMENT_CONFIGURATION_ERROR',
      'Payment provider authentication failed',
      { operation: 'capture', statusCode: 401 },
    );
    const rawAuthError = new Error('Invalid API key sk_live_secret');
    Object.defineProperty(configError, 'cause', {
      value: rawAuthError,
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const indeterminateError = new KinetikError(
      'PAYMENT_INDETERMINATE',
      'Payment provider request could not be confirmed; please retry',
      { operation: 'capture', statusCode: 500 },
    );

    const cardDecline = new KinetikError(
      'PAYMENT_FAILED',
      'Your card has insufficient funds. Please try another payment method.',
      { operation: 'capture', stripeCode: 'card_declined', declineCode: 'insufficient_funds' },
    );

    const cases: Array<{
      label: string;
      thrown: KinetikError;
      expectedStatus: number;
      expectedCode: string;
      expectOnError: boolean;
      expectedCause?: Error;
      forbiddenSubstrings: string[];
    }> = [
      {
        label: 'PAYMENT_FAILED with upstream cause',
        thrown: wrappedOperational,
        expectedStatus: 402,
        expectedCode: 'PAYMENT_FAILED',
        expectOnError: true,
        expectedCause: rawInvalidReq,
        forbiddenSubstrings: ['cus_secret999', 'CREATE_PAYMENT_HOLD', 'cause'],
      },
      {
        label: 'PAYMENT_CONFIGURATION_ERROR',
        thrown: configError,
        expectedStatus: 502,
        expectedCode: 'PAYMENT_CONFIGURATION_ERROR',
        expectOnError: true,
        expectedCause: rawAuthError,
        forbiddenSubstrings: ['sk_live_secret', 'cause'],
      },
      {
        label: 'PAYMENT_INDETERMINATE',
        thrown: indeterminateError,
        expectedStatus: 503,
        expectedCode: 'PAYMENT_INDETERMINATE',
        expectOnError: true,
        forbiddenSubstrings: ['cause'],
      },
      {
        label: 'routine PAYMENT_FAILED card decline without cause',
        thrown: cardDecline,
        expectedStatus: 402,
        expectedCode: 'PAYMENT_FAILED',
        expectOnError: false,
        forbiddenSubstrings: ['cause'],
      },
    ];

    for (const testCase of cases) {
      const onError = vi.fn();
      const t = await setup({
        config: { onError },
        fail: () => testCase.thrown,
      });
      const { id } = await t.session();
      const res = await t.send(id, 'PAY', { paymentMethodId: 'pm_1' });
      const serialized = JSON.stringify(res.body);

      expect(res.status, testCase.label).toBe(testCase.expectedStatus);
      expect(res.body.error.code, testCase.label).toBe(testCase.expectedCode);
      for (const forbidden of testCase.forbiddenSubstrings) {
        expect(serialized, testCase.label).not.toContain(forbidden);
      }

      if (testCase.expectOnError) {
        expect(onError, testCase.label).toHaveBeenCalledTimes(1);
        const [reportedErr, ctx] = onError.mock.calls[0] ?? [];
        expect(reportedErr, testCase.label).toBe(testCase.thrown);
        if (testCase.expectedCause) {
          expect((reportedErr as Error).cause, testCase.label).toBe(testCase.expectedCause);
        }
        expect(ctx, testCase.label).toEqual({
          method: 'POST',
          path: `/v1/checkout/sessions/${id}/events`,
          tenantId: TENANT,
        });
      } else {
        expect(onError, testCase.label).not.toHaveBeenCalled();
      }
    }
  });

  it('forwards WEBHOOK_SIGNATURE_INVALID with upstream cause to onError while keeping HTTP 400 sanitized', async () => {
    const rawWebhookErr = new Error('No signatures found matching header t=123,v1=deadbeef');
    const webhookErr = new KinetikError('WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature.');
    Object.defineProperty(webhookErr, 'cause', { value: rawWebhookErr, enumerable: false });
    const onError = vi.fn();

    const t = await setup({ config: { onError } });
    (t.payments as { parseWebhook?: () => never }).parseWebhook = () => {
      throw webhookErr;
    };

    const res = await t.call('alice', 'POST', '/v1/webhooks/payments', { fake: true });
    const body = res.body as unknown as {
      ok: boolean;
      error: { code: string; message: string };
    };
    const serialized = JSON.stringify(body);
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect(body.error.message).toBe('Invalid webhook signature.');
    expect(serialized).not.toContain('deadbeef');
    expect(serialized).not.toContain('cause');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe(webhookErr);
    expect((onError.mock.calls[0]?.[0] as Error).cause).toBe(rawWebhookErr);
  });
});
