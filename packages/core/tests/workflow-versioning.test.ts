import { describe, expect, it } from 'vitest';
import { type CheckoutWorkflow, planWorkflowVersion } from '../src';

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

describe('planWorkflowVersion', () => {
  it('stores nothing new for the same content, however it is written', () => {
    expect(planWorkflowVersion(base, structuredClone(base))).toBe(base);
    expect(planWorkflowVersion(base, { ...base, version: 1 })).toBe(base);
    const reordered = Object.fromEntries(Object.entries(base).reverse()) as CheckoutWorkflow;
    expect(planWorkflowVersion(base, { ...reordered, metadata: undefined })).toBe(base);
  });

  it('gives changed content a new version, and respects a higher one', () => {
    const changed = { ...base, name: 'Changed' };
    expect(planWorkflowVersion(null, changed)).toBe(changed);
    expect(planWorkflowVersion(base, changed).version).toBe(3);
    expect(planWorkflowVersion(base, { ...changed, version: 1 }).version).toBe(3);
    expect(planWorkflowVersion(base, { ...changed, version: 9 }).version).toBe(9);
    expect(planWorkflowVersion(base, { ...base, version: 9 }).version).toBe(9);
  });
});
