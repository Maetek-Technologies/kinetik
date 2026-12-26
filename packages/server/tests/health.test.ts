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

  it('returns 503 STORAGE_UNHEALTHY without details when storage.checkHealth reports a connection failure or throws', async () => {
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
        message: 'DB unreachable',
      },
    });
    expect(onError).toHaveBeenCalledTimes(1);

    t.storage.checkHealth = async () => {
      throw new Error('socket hang up');
    };
    const thrownHealth = await t.server.checkHealth();
    expect(thrownHealth).toEqual({ ok: false, message: 'socket hang up' });
    const thrownRes = await t.server.fetch(new Request('http://localhost:4000/v1/health'));
    expect(thrownRes.status).toBe(503);
    expect(await thrownRes.json()).toEqual({
      ok: false,
      error: {
        code: 'STORAGE_UNHEALTHY',
        message: 'socket hang up',
      },
    });
    expect(onError).toHaveBeenCalledTimes(2);
  });
});
