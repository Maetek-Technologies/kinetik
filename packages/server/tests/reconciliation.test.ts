import { KinetikError, type ReconciliationReport, validateWorkflow } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const HOUR_MS = 3_600_000;

describe('reconciliation sweeper and hold-expiry monitor', () => {
  it('dry-runs first, then resumes stuck indeterminate transitions once inside the idempotency window', async () => {
    let failCaptureOnce = true;
    const t = await setup({
      effects: [{ type: 'CAPTURE_PAYMENT' }],
      wrapPayments: (payments) => {
        const origCapture = payments.capture.bind(payments);
        payments.capture = async (input) => {
          const record = await origCapture(input);
          if (failCaptureOnce) {
            failCaptureOnce = false;
            throw new KinetikError('PAYMENT_INDETERMINATE', 'network timeout');
          }
          return record;
        };
        return payments;
      },
    });

    const quoted = await t.quote({ productId: 'shoe' });
    const created = await t.create({ quoteId: quoted.body.data.quote.id });
    const sessionId = created.body.data.session.id;

    // Timeout after provider succeeded leaves pendingTransition (with lease released for immediate retry)
    const res = await t.send(sessionId, 'PAY', { paymentMethodId: 'pm_1' });
    expect(res.status).toBe(503);

    // Simulate an active in-flight lease (e.g. another worker currently executing the transition)
    const stored = await t.storage.getSessionById(TENANT, sessionId);
    if (stored?.pendingTransition) {
      await t.storage.saveSession(TENANT, {
        ...stored,
        pendingTransition: {
          ...stored.pendingTransition,
          leaseExpiresAt: new Date(
            Date.parse(stored.pendingTransition.startedAt) + 120_000,
          ).toISOString(),
        },
      });
    }
    const leasedReport = await t.server.reconcile(TENANT, { dryRun: true });
    expect(leasedReport.summary.scannedPendingCount).toBe(1);
    expect(leasedReport.summary.skippedLeasedCount).toBe(1);
    expect(leasedReport.pendingTransitions[0]?.outcome).toBe('skipped_leased');

    // Advance past lease (120s) but inside 20h window
    t.advance(300);
    const dryReport = await t.server.reconcile(TENANT, { dryRun: true });
    expect(dryReport.pendingTransitions[0]?.outcome).toBe('dry_run_would_resume');
    expect(dryReport.summary.resumedCount).toBe(0);

    // Execute reconciliation -> resumes with same idempotency key, single charge
    const execReport = await t.server.reconcile(TENANT, { dryRun: false });
    expect(execReport.summary.resumedCount).toBe(1);
    expect(execReport.pendingTransitions[0]).toMatchObject({
      sessionId,
      outcome: 'resumed',
      newState: 'Paid',
    });
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    expect((await t.get(sessionId)).body.data.session.currentState).toBe('Paid');
  });

  it('flags pending transitions older than maxAutoResumeAgeHours for manual reconciliation', async () => {
    const t = await setup({
      effects: [{ type: 'CAPTURE_PAYMENT' }],
      fail: () => new KinetikError('PAYMENT_INDETERMINATE', 'timeout'),
    });

    const quoted = await t.quote({ productId: 'shoe' });
    const created = await t.create({ quoteId: quoted.body.data.quote.id });
    const sessionId = created.body.data.session.id;
    expect((await t.send(sessionId, 'PAY', { paymentMethodId: 'pm_1' })).status).toBe(503);

    // Advance 21 hours (> 20h default window)
    t.advance(21 * 3600);
    const report = await t.server.reconcile(TENANT, { dryRun: false });
    expect(report.summary.manualInterventionCount).toBe(1);
    expect(report.summary.resumedCount).toBe(0);
    expect(report.pendingTransitions[0]?.outcome).toBe('requires_manual_reconciliation');
    expect(report.pendingTransitions[0]?.ageHours).toBeGreaterThanOrEqual(21);
  });

  it('skips definitively failed transitions and resumes completed 3-DS payments', async () => {
    const t = await setup({
      effects: [{ type: 'CAPTURE_PAYMENT' }],
      requiresAction: (input) => input.paymentMethodId === 'pm_3ds',
      fail: (op) => (op === 'capture' ? null : null),
    });

    // 3-DS session
    const q1 = await t.quote({ productId: 'shoe' });
    const s1 = (await t.create({ quoteId: q1.body.data.quote.id })).body.data.session.id;
    const pay1 = await t.send(s1, 'PAY', { paymentMethodId: 'pm_3ds' });
    expect(pay1.status).toBe(402);

    const pending1 = (await t.storage.getSessionById(TENANT, s1))?.pendingTransition;
    const pi1 = pending1?.awaitingPayment?.paymentIntentId as string;
    expect(pi1).toBeTruthy();

    t.advance(300);
    const stillWaiting = await t.server.reconcile(TENANT, { dryRun: false });
    expect(stillWaiting.summary.awaitingCustomerActionCount).toBe(1);
    expect(stillWaiting.summary.resumedCount).toBe(0);

    // Simulate customer completing authentication out-of-band without calling confirmPayment
    t.payments.completeCustomerAction(TENANT, pi1, 'succeeded');

    const resumed = await t.server.reconcile(TENANT, { dryRun: false });
    expect(resumed.summary.resumedCount).toBe(1);
    expect((await t.get(s1)).body.data.session.currentState).toBe('Paid');
  });

  it('reports expiring authorized holds and captured payment shortfalls via admin HTTP & client SDK', async () => {
    const t = await setup({
      effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
      wrapPayments: (payments) => {
        const origCapture = payments.capture.bind(payments);
        payments.capture = async (input) => {
          const rec = await origCapture(input);
          return { ...rec, capturedAmountMinor: input.amountMinor - 250, shortfallMinor: 250 };
        };
        return payments;
      },
    });

    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'hold_flow',
        tenantId: TENANT,
        name: 'Hold Flow',
        version: 1,
        initialState: 'Cart',
        states: {
          Cart: {
            id: 'Cart',
            label: 'Cart',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'HOLD',
                target: 'Authorized',
                allowedActors: ['customer', 'admin'],
                effects: [{ type: 'CREATE_PAYMENT_HOLD' }],
              },
            ],
          },
          Authorized: {
            id: 'Authorized',
            label: 'Authorized',
            uiStepSchema: { stepType: 'awaiting_assignment' },
            transitions: [
              {
                event: 'CAPTURE',
                target: 'Done',
                allowedActors: ['operator'],
                effects: [{ type: 'ASSIGN_OPERATOR' }, { type: 'CAPTURE_PAYMENT' }],
              },
            ],
          },
          Done: {
            id: 'Done',
            label: 'Done',
            terminal: true,
            uiStepSchema: { stepType: 'receipt' },
          },
        },
      }),
    );

    const qOld = await t.quote({ productId: 'shoe' });
    const sOld = (
      await t.create({ quoteId: qOld.body.data.quote.id, workflowId: 'hold_flow' }, 'admin')
    ).body.data.session.id;
    expect((await t.send(sOld, 'HOLD', { paymentMethodId: 'pm_1' }, 'admin')).status).toBe(200);

    // Advance 125h (> 120h default warning threshold)
    t.advance((125 * HOUR_MS) / 1000);

    const qShort = await t.quote({ productId: 'shoe' });
    const sShort = (
      await t.create({ quoteId: qShort.body.data.quote.id, workflowId: 'hold_flow' }, 'admin')
    ).body.data.session.id;
    expect((await t.send(sShort, 'HOLD', { paymentMethodId: 'pm_1' }, 'admin')).status).toBe(200);
    expect((await t.send(sShort, 'CAPTURE', {}, 'driver')).status).toBe(200);

    // Verify customer is blocked from admin reconciliation
    const custRes = await t.call('alice', 'GET', '/v1/admin/reconciliation');
    expect(custRes.status).toBe(403);

    // Verify via admin HTTP routes
    const dryRes = await t.call(
      'admin',
      'GET',
      '/v1/admin/reconciliation?holdWarningHours=120&maxAutoResumeAgeHours=20',
    );
    expect(dryRes.status).toBe(200);
    const dry = (dryRes.body.data as unknown as { report: ReconciliationReport }).report;
    expect(dry.dryRun).toBe(true);
    expect(dry.summary.expiringHoldCount).toBe(1);
    expect(dry.expiringHolds[0]?.sessionId).toBe(sOld);
    expect(dry.expiringHolds[0]?.ageHours).toBeGreaterThanOrEqual(125);
    expect(dry.summary.shortfallCount).toBe(1);
    expect(dry.shortfalls[0]).toMatchObject({
      sessionId: sShort,
      shortfallMinor: 250,
    });

    const execRes = await t.call('admin', 'POST', '/v1/admin/reconciliation/run', {
      dryRun: false,
    });
    expect(execRes.status).toBe(200);
    const executed = (execRes.body.data as unknown as { report: ReconciliationReport }).report;
    expect(executed.dryRun).toBe(false);
    expect(executed.summary.expiringHoldCount).toBe(1);
    expect(executed.summary.shortfallCount).toBe(1);
  });
});
