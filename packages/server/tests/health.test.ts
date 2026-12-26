import type { StorageAdapter } from '@maetek/kinetik-core';
import { describe, expect, it, vi } from 'vitest';
import { setup } from './harness';

describe('/v1/health and server.checkHealth()', () => {
  it('returns 200 ok when storage.checkHealth() succeeds', async () => {
    const t = await setup();

    expect(await t.server.checkHealth()).toEqual({ ok: true });

    const res = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      data: {
        status: 'ok',
        timestamp: '2026-12-22T08:00:00.000Z',
      },
    });
  });

  it('returns 200 ok when storage adapter does not implement checkHealth()', async () => {
    const t = await setup();
    (t.storage as Partial<StorageAdapter>).checkHealth = undefined;

    expect(await t.server.checkHealth()).toEqual({ ok: true });

    const res = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { status: string } };
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe('ok');
  });

  it('returns 503 STORAGE_UNHEALTHY with missingTables and notifies onError, then recovers to 200 ok', async () => {
    const onError = vi.fn();
    let migrated = false;
    const t = await setup({ config: { onError } });

    t.storage.checkHealth = async () =>
      migrated
        ? { ok: true }
        : {
            ok: false,
            missingTables: ['kinetik_session_telemetry'],
            message:
              'Missing required Kinetik database tables: kinetik_session_telemetry. Run Kinetik migrations before starting this release.',
          };

    expect(await t.server.checkHealth()).toEqual({
      ok: false,
      missingTables: ['kinetik_session_telemetry'],
      message:
        'Missing required Kinetik database tables: kinetik_session_telemetry. Run Kinetik migrations before starting this release.',
    });

    const unhealthyRes = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(unhealthyRes.status).toBe(503);
    expect(await unhealthyRes.json()).toEqual({
      ok: false,
      error: {
        code: 'STORAGE_UNHEALTHY',
        message:
          'Missing required Kinetik database tables: kinetik_session_telemetry. Run Kinetik migrations before starting this release.',
        details: {
          missingTables: ['kinetik_session_telemetry'],
        },
      },
    });
    expect(onError).toHaveBeenCalledTimes(1);
    const [reportedError, reportedContext] = onError.mock.calls[0] as [
      Error,
      { method: string; path: string },
    ];
    expect(reportedError).toBeInstanceOf(Error);
    expect(reportedError.message).toContain('kinetik_session_telemetry');
    expect(reportedContext).toEqual({ method: 'GET', path: '/v1/health' });

    migrated = true;
    const healthyRes = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(healthyRes.status).toBe(200);
    expect(await healthyRes.json()).toEqual({
      ok: true,
      data: {
        status: 'ok',
        timestamp: '2026-12-22T08:00:00.000Z',
      },
    });
  });

  it('returns sanitized 503 STORAGE_UNHEALTHY on non-migration failures while forwarding raw cause to onError', async () => {
    const onError = vi.fn();
    const t = await setup({ config: { onError } });

    t.storage.checkHealth = async () => ({
      ok: false,
      message: 'DB unreachable',
    });

    const res = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: {
        code: 'STORAGE_UNHEALTHY',
        message: 'Storage health check failed',
      },
    });
    expect(onError).toHaveBeenCalledTimes(1);
    const [reportedConnErr] = onError.mock.calls[0] as [Error];
    expect(reportedConnErr).toBeInstanceOf(Error);
    expect(reportedConnErr.message).toBe('DB unreachable');

    // Adapter-returned result with non-enumerable cause forwards the original error object.
    const adapterCause = Object.assign(new Error('pg connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    });
    t.storage.checkHealth = async () => {
      const result = { ok: false as const, message: adapterCause.message };
      Object.defineProperty(result, 'cause', {
        value: adapterCause,
        enumerable: false,
        configurable: true,
      });
      return result;
    };
    const adapterHealth = await t.server.checkHealth();
    expect(adapterHealth).toEqual({ ok: false, message: 'pg connect ECONNREFUSED' });
    expect((adapterHealth as { cause?: unknown }).cause).toBe(adapterCause);
    const adapterRes = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(adapterRes.status).toBe(503);
    expect(await adapterRes.json()).toEqual({
      ok: false,
      error: {
        code: 'STORAGE_UNHEALTHY',
        message: 'Storage health check failed',
      },
    });
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[1]?.[0]).toBe(adapterCause);

    const dbErr = new Error('socket hang up');
    t.storage.checkHealth = async () => {
      throw dbErr;
    };
    const thrownHealth = await t.server.checkHealth();
    expect(thrownHealth).toEqual({ ok: false, message: 'socket hang up' });
    expect(Object.keys(thrownHealth)).not.toContain('cause');
    expect((thrownHealth as { cause?: unknown }).cause).toBe(dbErr);
    const thrownRes = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(thrownRes.status).toBe(503);
    expect(await thrownRes.json()).toEqual({
      ok: false,
      error: {
        code: 'STORAGE_UNHEALTHY',
        message: 'Storage health check failed',
      },
    });
    expect(onError).toHaveBeenCalledTimes(3);
    expect(onError.mock.calls[2]?.[0]).toBe(dbErr);
    expect((onError.mock.calls[2]?.[0] as Error).stack).toBe(dbErr.stack);
  });
});
