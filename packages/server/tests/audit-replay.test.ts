import {
  type PricingAuditRecord,
  type SessionReplayResult,
  validateRuleSet,
  validateWorkflow,
  verifyPricingAuditRecord,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

describe('pricing audit and time-travel replay HTTP endpoints', () => {
  it('returns signed audit records, enforces ownership, and replays pinned vs candidate rulesets', async () => {
    const t = await setup({
      paymentOptions: { autoIncrementAuthorization: true },
      config: {
        allowClientPricingContext: true,
        auditSigningSecret: 'audit-hmac-secret',
        auditSigningKeyId: 'audit-key-1',
      },
    });

    await t.storage.saveWorkflow(
      TENANT,
      validateWorkflow({
        id: 'metered_audit_wf',
        tenantId: TENANT,
        name: 'Metered Audit Flow',
        version: 1,
        initialState: 'Quoted',
        states: {
          Quoted: {
            id: 'Quoted',
            label: 'Quoted',
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'AUTHORIZE',
                target: 'InTrip',
                allowedActors: ['customer'],
                effects: [{ type: 'CREATE_PAYMENT_HOLD', params: { holdBufferPercent: 50 } }],
              },
            ],
          },
          InTrip: {
            id: 'InTrip',
            label: 'InTrip',
            uiStepSchema: { stepType: 'live_fulfillment' },
            transitions: [
              {
                event: 'COMPLETE',
                target: 'Done',
                allowedActors: ['operator'],
                effects: [
                  { type: 'ASSIGN_OPERATOR' },
                  { type: 'RECALCULATE_FINAL_QUOTE' },
                  { type: 'CAPTURE_PAYMENT' },
                ],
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

    const q = await t.call('alice', 'POST', '/v1/quotes', {
      productId: 'metered',
      metrics: { km: 5 },
    });
    expect(q.status).toBe(201);

    const created = await t.create(
      { quoteId: q.body.data.quote.id, workflowId: 'metered_audit_wf' },
      'admin',
    );
    expect(created.status).toBe(201);
    const sessionId = created.body.data.session.id;

    expect(
      (await t.send(sessionId, 'AUTHORIZE', { paymentMethodId: 'pm_1' }, 'admin')).status,
    ).toBe(403);

    // Run as alice using a product whose defaultWorkflowId is metered_audit_wf
    const origMetered = await t.storage.getProductById(TENANT, 'metered');
    if (origMetered) {
      await t.storage.saveProduct(
        TENANT,
        {
          ...origMetered,
          defaultWorkflowId: 'metered_audit_wf',
        },
        { expectedVersion: origMetered.version },
      );
    }
    const q2 = await t.call('alice', 'POST', '/v1/quotes', {
      productId: 'metered',
      metrics: { km: 5 },
    });
    const s2 = (await t.create({ quoteId: q2.body.data.quote.id }, 'alice')).body.data.session.id;
    expect((await t.send(s2, 'AUTHORIZE', { paymentMethodId: 'pm_1' }, 'alice')).status).toBe(200);
    t.advance(600);
    expect(
      (await t.send(s2, 'COMPLETE', { actualMetrics: { km: 7 }, tipMinor: 150 }, 'driver')).status,
    ).toBe(200);

    // Bob cannot read Alice's audit record
    expect((await t.call('bob', 'GET', `/v1/checkout/sessions/${s2}/audit`)).status).toBe(404);

    // Alice can read & verify her signed audit record
    const auditRes = await t.call('alice', 'GET', `/v1/checkout/sessions/${s2}/audit`);
    expect(auditRes.status).toBe(200);
    const audit = (auditRes.body.data as unknown as { audit: PricingAuditRecord }).audit;
    expect(audit.quote.totalMinor).toBe(500);
    expect(audit.finalPricing?.totalMinor).toBe(700);
    expect(audit.finalPricing?.tipMinor).toBe(150);
    expect(audit.finalPricing?.finalChargeMinor).toBe(850);
    expect(audit.settlement.capturedAmountMinor).toBe(850);
    expect(audit.settlement.varianceFromFinalMinor).toBe(0);
    expect(audit.settlement.varianceFromQuoteMinor).toBe(350);
    expect(await verifyPricingAuditRecord(audit, 'audit-hmac-secret')).toEqual({
      digestValid: true,
      signatureValid: true,
    });

    // Customer cannot call admin replay endpoint
    expect((await t.call('alice', 'POST', `/v1/admin/sessions/${s2}/replay`, {})).status).toBe(403);

    // Admin replay with candidate ruleset (2x rate)
    const candidateRuleSet = validateRuleSet({
      id: 'metered',
      tenantId: TENANT,
      name: 'Double Rate',
      version: 2,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'km_double',
          name: 'Double KM',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [
            {
              type: 'add_per_unit',
              code: 'KM',
              label: 'Km',
              fact: 'metrics.km',
              rateMinor: 200,
            },
          ],
        },
      ],
    });

    const replayRes = await t.call('admin', 'POST', `/v1/admin/sessions/${s2}/replay`, {
      candidateRuleSet,
    });
    expect(replayRes.status).toBe(200);
    const replay = (replayRes.body.data as unknown as { replay: SessionReplayResult }).replay;
    expect(replay.initialQuote.deterministicMatch).toBe(true);
    expect(replay.finalMetered?.deterministicMatch).toBe(true);
    expect(replay.candidateComparison?.initialQuote.deltaMinor).toBe(500);
    expect(replay.candidateComparison?.finalMetered?.deltaMinor).toBe(700);
  });
});
