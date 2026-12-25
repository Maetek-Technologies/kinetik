import { describe, expect, it } from 'vitest';
import {
  type CheckoutWorkflow,
  KinetikError,
  type Product,
  type RuleSet,
  planProductVersion,
  planRuleSetVersion,
  planWorkflowVersion,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '../src';

const base: CheckoutWorkflow = {
  id: 'wf',
  tenantId: 'tnt',
  name: 'Checkout',
  version: 2,
  initialState: 'Done',
  states: {
    Done: {
      id: 'Done',
      label: 'Done',
      terminal: true,
      uiStepSchema: { stepType: 'receipt' },
      transitions: [],
    },
  },
};

const baseRuleSet: RuleSet = {
  id: 'rs',
  tenantId: 'tnt',
  name: 'Standard',
  version: 2,
  currency: 'USD',
  roundingMode: 'half_even',
  rules: [
    {
      id: 'r1',
      name: 'Base',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: {},
      actions: [{ type: 'add_fixed', code: 'BASE', label: 'Base', amountMinor: 500 }],
    },
  ],
};

const baseProduct: Product = {
  id: 'prod',
  tenantId: 'tnt',
  slug: 'city-ride',
  name: 'City Ride',
  version: 2,
  archetype: 'digital',
  baseCurrency: 'USD',
  active: true,
  inputSchema: { type: 'object', properties: {} },
  fulfillmentConfig: { deliveryMethod: 'api_entitlement' },
};

describe('planWorkflowVersion', () => {
  it('stays idempotent when identical content is submitted at latest.version', () => {
    expect(planWorkflowVersion(base, structuredClone(base))).toBe(base);
    expect(planWorkflowVersion(base, { ...base, version: 1 })).toBe(base);
    const reordered = Object.fromEntries(Object.entries(base).reverse()) as CheckoutWorkflow;
    expect(planWorkflowVersion(base, { ...reordered, metadata: undefined })).toBe(base);
    expect(planWorkflowVersion(base, structuredClone(base), { expectedVersion: 2 })).toBe(base);

    expect(planRuleSetVersion(baseRuleSet, structuredClone(baseRuleSet))).toBe(baseRuleSet);
    expect(planProductVersion(baseProduct, structuredClone(baseProduct))).toEqual(baseProduct);
  });

  it('throws VERSION_CONFLICT when expectedVersion does not match latest version', () => {
    const changed = { ...base, name: 'Changed', version: 3 };
    expect(() => planWorkflowVersion(base, changed, { expectedVersion: 1 })).toThrowError(
      KinetikError,
    );
    try {
      planWorkflowVersion(base, changed, { expectedVersion: 1 });
    } catch (err) {
      expect(err).toMatchObject({ code: 'VERSION_CONFLICT' });
    }

    expect(() => planWorkflowVersion(base, changed, { expectedVersion: null })).toThrowError(
      expect.objectContaining({ code: 'VERSION_CONFLICT' }),
    );
    expect(() => planWorkflowVersion(base, changed, { expectedVersion: 0 })).toThrowError(
      expect.objectContaining({ code: 'VERSION_CONFLICT' }),
    );
    expect(() => planWorkflowVersion(null, base, { expectedVersion: 1 })).toThrowError(
      expect.objectContaining({ code: 'VERSION_CONFLICT' }),
    );
    expect(() =>
      planWorkflowVersion(base, structuredClone(base), { expectedVersion: 1 }),
    ).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));

    // Matching expectedVersion succeeds (including create-only with null/0)
    expect(planWorkflowVersion(null, base, { expectedVersion: null })).toBe(base);
    expect(planWorkflowVersion(null, base, { expectedVersion: 0 })).toBe(base);
    expect(planWorkflowVersion(base, changed, { expectedVersion: 2 }).version).toBe(3);
    expect(
      planWorkflowVersion(base, { ...base, name: 'Changed', version: 2 }, { expectedVersion: 2 })
        .version,
    ).toBe(3);
  });

  it('throws VERSION_CONFLICT when changed content is submitted with version <= latest.version unless allowAutoIncrement is true', () => {
    const changed = { ...base, name: 'Changed' };
    expect(planWorkflowVersion(null, changed)).toBe(changed);

    expect(() => planWorkflowVersion(base, changed)).toThrowError(
      expect.objectContaining({ code: 'VERSION_CONFLICT' }),
    );
    expect(() => planWorkflowVersion(base, { ...changed, version: 1 })).toThrowError(
      expect.objectContaining({ code: 'VERSION_CONFLICT' }),
    );
    expect(() =>
      planRuleSetVersion(baseRuleSet, { ...baseRuleSet, name: 'Changed', version: 2 }),
    ).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));
    expect(() =>
      planProductVersion(baseProduct, { ...baseProduct, name: 'Changed', version: 2 }),
    ).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));

    // Explicitly opting into allowAutoIncrement or supplying a higher version succeeds
    expect(planWorkflowVersion(base, changed, { allowAutoIncrement: true }).version).toBe(3);
    expect(
      planWorkflowVersion(base, { ...changed, version: 1 }, { allowAutoIncrement: true }).version,
    ).toBe(3);
    expect(planWorkflowVersion(base, { ...changed, version: 9 }).version).toBe(9);
    expect(planWorkflowVersion(base, { ...base, version: 9 }).version).toBe(9);
    expect(
      planRuleSetVersion(
        baseRuleSet,
        { ...baseRuleSet, name: 'Changed', version: 1 },
        { allowAutoIncrement: true },
      ).version,
    ).toBe(3);
    expect(
      planProductVersion(
        baseProduct,
        { ...baseProduct, name: 'Changed', version: 1 },
        { allowAutoIncrement: true },
      ).version,
    ).toBe(3);
  });

  it('treats legacy stored products without version as version 1', () => {
    const { version: _v, ...legacy } = baseProduct;

    const same = planProductVersion(legacy as Product, { ...baseProduct, version: 1 });
    expect(same.version).toBe(1);

    const updated = planProductVersion(
      legacy as Product,
      { ...baseProduct, name: 'Updated', version: 1 },
      { expectedVersion: 1 },
    );
    expect(updated.version).toBe(2);

    expect(() =>
      planProductVersion(
        legacy as Product,
        { ...baseProduct, name: 'Updated', version: 1 },
        { expectedVersion: 2 },
      ),
    ).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));
  });

  it('ignores top-level audit metadata keys when comparing versions for equality', () => {
    const stampedRs = validateRuleSet({
      ...baseRuleSet,
      createdAt: '2026-12-22T08:00:00.000Z',
      createdBy: 'admin_a',
    });
    const reSavedRs = validateRuleSet({
      ...baseRuleSet,
      createdAt: '2026-12-23T09:30:00.000Z',
      createdBy: 'admin_b',
    });
    const sameRs = planRuleSetVersion(stampedRs, reSavedRs);
    expect(sameRs).toBe(stampedRs);
    expect(sameRs.version).toBe(2);
    expect(sameRs.createdAt).toBe('2026-12-22T08:00:00.000Z');
    expect(sameRs.createdBy).toBe('admin_a');

    // Legacy record without audit metadata matches newly stamped identical content
    expect(planRuleSetVersion(baseRuleSet, reSavedRs)).toBe(baseRuleSet);
    // Re-saving at a lower version also stays idempotent instead of throwing VERSION_CONFLICT
    expect(planRuleSetVersion(stampedRs, { ...reSavedRs, version: 1 })).toBe(stampedRs);

    // Same for workflows
    const stampedWf = validateWorkflow({
      ...base,
      createdAt: '2026-12-22T08:00:00.000Z',
      createdBy: 'admin_a',
    });
    const reSavedWf = validateWorkflow({
      ...base,
      createdAt: '2026-12-23T09:30:00.000Z',
      createdBy: 'admin_b',
    });
    expect(planWorkflowVersion(stampedWf, reSavedWf)).toBe(stampedWf);

    // Same for products (updatedAt / updatedBy)
    const stampedProd = validateProduct({
      ...baseProduct,
      updatedAt: '2026-12-22T08:00:00.000Z',
      updatedBy: 'admin_a',
    });
    const reSavedProd = validateProduct({
      ...baseProduct,
      updatedAt: '2026-12-23T09:30:00.000Z',
      updatedBy: 'admin_b',
    });
    const sameProd = planProductVersion(stampedProd, reSavedProd);
    expect(sameProd).toBe(stampedProd);
    expect(sameProd.updatedAt).toBe('2026-12-22T08:00:00.000Z');
    expect(sameProd.updatedBy).toBe('admin_a');

    // Changing content keeps the new audit metadata on the new version
    const updatedRs = planRuleSetVersion(
      stampedRs,
      { ...reSavedRs, name: 'Renamed' },
      { expectedVersion: 2 },
    );
    expect(updatedRs.version).toBe(3);
    expect(updatedRs.createdAt).toBe('2026-12-23T09:30:00.000Z');
    expect(updatedRs.createdBy).toBe('admin_b');

    // Nested keys inside metadata are NOT stripped
    expect(() =>
      planRuleSetVersion(stampedRs, { ...reSavedRs, metadata: { createdBy: 'admin_b' } }),
    ).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));
  });
});
