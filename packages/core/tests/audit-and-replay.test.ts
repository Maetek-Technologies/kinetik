import { describe, expect, it } from 'vitest';
import {
  type CheckoutSession,
  type StoredQuote,
  buildPricingAuditRecord,
  evaluatePricing,
  replaySessionPricing,
  validateProduct,
  validateRuleSet,
  verifyPricingAuditRecord,
} from '../src';

const product = validateProduct({
  id: 'ride_std',
  tenantId: 'tnt_audit',
  slug: 'ride-standard',
  name: 'Standard Ride',
  archetype: 'on_demand_service',
  baseCurrency: 'USD',
  active: true,
  inputSchema: { type: 'object', properties: {} },
  fulfillmentConfig: {
    requiresOperatorMatch: true,
    requiresOriginDestination: false,
    supportsLiveMetering: true,
  },
});

const pinnedRuleSet = validateRuleSet({
  id: 'rs_ride',
  tenantId: 'tnt_audit',
  name: 'Ride Pricing v1',
  version: 1,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'base',
      name: 'Base Fare',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: {},
      actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base fare', amountMinor: 300 }],
    },
    {
      id: 'dist',
      name: 'Per Mile',
      phase: 'base_rate',
      priority: 2,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_per_unit',
          code: 'DIST',
          label: 'Distance',
          fact: 'metrics.distanceMiles',
          rateMinor: 200,
        },
      ],
    },
  ],
});

const candidateRuleSet = validateRuleSet({
  ...pinnedRuleSet,
  version: 2,
  name: 'Ride Pricing v2 (surge)',
  rules: [
    ...pinnedRuleSet.rules,
    {
      id: 'peak_surge',
      name: 'Peak Surge 1.5x',
      phase: 'modifiers',
      priority: 1,
      enabled: true,
      conditions: { all: [{ fact: 'env.hourOfDay', operator: 'gte', value: 17 }] },
      actions: [{ type: 'multiply_subtotal', code: 'SURGE', label: 'Peak surge', factor: 1.5 }],
    },
  ],
});

describe('pricing audit record and time-travel replay', () => {
  it('builds a canonical tamper-evident audit record with SHA-256 digest and HMAC signature', async () => {
    const cart = { quantity: 1, inputs: {}, metrics: { distanceMiles: 5 } };
    const env = { timestamp: '2026-12-24T18:00:00.000Z', hourOfDay: 18 };
    const quoteResult = evaluatePricing(product, cart, env, pinnedRuleSet);
    const quote: StoredQuote = {
      id: 'qt_1',
      tenantId: 'tnt_audit',
      productId: product.id,
      productSlug: product.slug,
      ruleSetId: pinnedRuleSet.id,
      ruleSetVersion: 1,
      cartContext: cart,
      environmentContext: env,
      result: quoteResult,
      createdAt: env.timestamp,
      expiresAt: '2026-12-24T18:15:00.000Z',
    };

    const finalMetrics = { distanceMiles: 7 };
    const finalQuote = evaluatePricing(
      product,
      { ...cart, metrics: finalMetrics },
      { ...env, timestamp: '2026-12-24T18:20:00.000Z' },
      pinnedRuleSet,
    );

    const session: CheckoutSession = {
      id: 'sess_1',
      tenantId: 'tnt_audit',
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: product.id,
      quoteId: quote.id,
      currentState: 'Completed',
      status: 'completed',
      context: {
        currency: 'USD',
        quotedTotalMinor: quoteResult.totalMinor,
        finalQuote,
        finalMetrics,
        finalRecalculatedAt: '2026-12-24T18:20:00.000Z',
        tipMinor: 200,
        finalChargeMinor: finalQuote.totalMinor + 200,
        paymentIntentId: 'pi_1',
        paymentStatus: 'captured',
        authorizedAmountMinor: 1560,
        capturedAmountMinor: finalQuote.totalMinor + 200,
      },
      history: [],
      processedIdempotencyKeys: [],
      createdAt: env.timestamp,
      updatedAt: '2026-12-24T18:20:00.000Z',
    };

    const audit = await buildPricingAuditRecord({
      session,
      quote,
      signingSecret: 'super-secret-key',
      signingKeyId: 'k_2026',
      generatedAt: '2026-12-24T18:25:00.000Z',
    });

    expect(audit.quote.totalMinor).toBe(1300);
    expect(audit.finalPricing?.finalChargeMinor).toBe(1900);
    expect(audit.settlement.varianceFromQuoteMinor).toBe(600);
    expect(audit.settlement.varianceFromFinalMinor).toBe(0);
    expect(audit.integrity.signature?.keyId).toBe('k_2026');

    expect(await verifyPricingAuditRecord(audit, 'super-secret-key')).toEqual({
      digestValid: true,
      signatureValid: true,
    });
    expect(await verifyPricingAuditRecord(audit, 'wrong-key')).toEqual({
      digestValid: true,
      signatureValid: false,
    });

    // Tampering with totalMinor invalidates digest
    const tampered = {
      ...audit,
      quote: { ...audit.quote, totalMinor: 999 },
    };
    expect((await verifyPricingAuditRecord(tampered, 'super-secret-key')).digestValid).toBe(false);
  });

  it('replays pinned version with zero drift and diffs candidate ruleset', () => {
    const cart = { quantity: 1, inputs: {}, metrics: { distanceMiles: 5 } };
    const env = { timestamp: '2026-12-24T18:00:00.000Z', hourOfDay: 18 };
    const quoteResult = evaluatePricing(product, cart, env, pinnedRuleSet);
    const quote: StoredQuote = {
      id: 'qt_1',
      tenantId: 'tnt_audit',
      productId: product.id,
      productSlug: product.slug,
      ruleSetId: pinnedRuleSet.id,
      ruleSetVersion: 1,
      cartContext: cart,
      environmentContext: env,
      result: quoteResult,
      createdAt: env.timestamp,
      expiresAt: '2026-12-24T18:15:00.000Z',
    };

    const finalMetrics = { distanceMiles: 7 };
    const finalQuote = evaluatePricing(
      product,
      { ...cart, metrics: finalMetrics },
      { ...env, timestamp: '2026-12-24T18:20:00.000Z' },
      pinnedRuleSet,
    );

    const session: CheckoutSession = {
      id: 'sess_1',
      tenantId: 'tnt_audit',
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: product.id,
      quoteId: quote.id,
      currentState: 'Completed',
      status: 'completed',
      context: {
        finalQuote,
        finalMetrics,
        finalRecalculatedAt: '2026-12-24T18:20:00.000Z',
      },
      history: [],
      processedIdempotencyKeys: [],
      createdAt: env.timestamp,
      updatedAt: '2026-12-24T18:20:00.000Z',
    };

    const replay = replaySessionPricing({
      session,
      quote,
      product,
      pinnedRuleSet,
      candidateRuleSet,
    });

    expect(replay.initialQuote.deterministicMatch).toBe(true);
    expect(replay.initialQuote.deltaMinor).toBe(0);
    expect(replay.finalMetered?.deterministicMatch).toBe(true);
    expect(replay.finalMetered?.deltaMinor).toBe(0);

    // Candidate v2 adds 1.5x peak surge: 1300 -> 1950 (+650), final 1700 -> 2550 (+850)
    expect(replay.candidateComparison?.initialQuote.deterministicMatch).toBe(false);
    expect(replay.candidateComparison?.initialQuote.deltaMinor).toBe(650);
    expect(replay.candidateComparison?.initialQuote.traceChangedRuleIds).toContain('peak_surge');
    expect(replay.candidateComparison?.finalMetered?.deltaMinor).toBe(850);
    expect(replay.candidateComparison?.initialQuote.lineItemDiffs).toEqual([
      {
        code: 'SURGE',
        label: 'Peak surge',
        baselineAmountMinor: 0,
        replayedAmountMinor: 650,
        deltaMinor: 650,
      },
    ]);
  });
});
