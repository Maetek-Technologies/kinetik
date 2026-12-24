import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/runner';

function makeReport(dryRun: boolean) {
  return {
    tenantId: 'tnt_1',
    generatedAt: '2026-12-24T12:00:00.000Z',
    dryRun,
    config: { maxAutoResumeAgeHours: 20, holdWarningHours: 120, limit: 200 },
    summary: {
      scannedPendingCount: 1,
      resumedCount: dryRun ? 0 : 1,
      awaitingCustomerActionCount: 0,
      skippedLeasedCount: 0,
      skippedDefinitiveCount: 0,
      manualInterventionCount: 0,
      resumeFailedCount: 0,
      expiringHoldCount: 1,
      shortfallCount: 0,
    },
    pendingTransitions: [],
    expiringHolds: [],
    shortfalls: [],
  };
}

describe('kinetik reconcile CLI command', () => {
  it('calls GET /v1/admin/reconciliation in --dry-run --json mode', async () => {
    const out: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe(
        'https://api.kinetik.test/v1/admin/reconciliation?maxAutoResumeAgeHours=18&holdWarningHours=96&limit=50',
      );
      expect(init?.method).toBe('GET');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok_admin');
      expect((init?.headers as Record<string, string>)['X-Kinetik-Tenant']).toBe('tnt_1');
      return new Response(JSON.stringify({ ok: true, data: { report: makeReport(true) } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const code = await runCli(
      [
        'reconcile',
        '--url',
        'https://api.kinetik.test/',
        '--token',
        'tok_admin',
        '--tenant',
        'tnt_1',
        '--dry-run',
        '--max-age-hours',
        '18',
        '--hold-warning-hours',
        '96',
        '--limit',
        '50',
        '--json',
      ],
      {
        stdout: (chunk) => out.push(chunk),
        fetch: mockFetch as typeof globalThis.fetch,
      },
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(out.join(''));
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('reconcile');
    expect(parsed.report.dryRun).toBe(true);
  });

  it('calls POST /v1/admin/reconciliation/run when not dry-run', async () => {
    const out: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.kinetik.test/v1/admin/reconciliation/run');
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ dryRun: false });
      return new Response(JSON.stringify({ ok: true, data: { report: makeReport(false) } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const code = await runCli(
      ['reconcile', '--url', 'https://api.kinetik.test', '--token', 'tok_admin', '--json'],
      {
        stdout: (chunk) => out.push(chunk),
        fetch: mockFetch as typeof globalThis.fetch,
      },
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(out.join(''));
    expect(parsed.ok).toBe(true);
    expect(parsed.report.summary.resumedCount).toBe(1);
  });
});
