import { describe, expect, it } from 'vitest';
import {
  RESERVED_CONTEXT_KEYS,
  type WorkflowEffect,
  getBuiltInEffectParamKeys,
  planInstallment,
  validateWorkflowGraph,
} from '../src/index';
import { metrorideCheckoutWorkflow } from './fixtures/metroride';

const DEPOSIT = { installment: 'deposit', percent: 50 };
const BALANCE = { installment: 'balance', remainder: true };

function issuesFor(pay: WorkflowEffect[], cancel: WorkflowEffect[] = [], rules?: 'structural') {
  return validateWorkflowGraph(
    {
      initialState: 'Review',
      states: {
        Review: {
          id: 'Review',
          label: 'Review',
          terminal: false,
          uiStepSchema: { stepType: 'payment_authorization' },
          transitions: [
            { event: 'PAY', target: 'Done', allowedActors: ['customer'], effects: pay },
            { event: 'CANCEL', target: 'Done', allowedActors: ['customer'], effects: cancel },
          ],
        },
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [],
        },
      },
    },
    { rules },
  );
}

describe('planInstallment', () => {
  it('splits an odd total so that the parts add up', () => {
    expect(planInstallment({ quotedTotalMinor: 86421 }, DEPOSIT)).toEqual({
      id: 'deposit',
      amountMinor: 43211,
      balanceMinor: 43210,
    });
    expect(
      planInstallment({ quotedTotalMinor: 86421, capturedAmountMinor: 43211 }, BALANCE),
    ).toEqual({ id: 'balance', amountMinor: 43210, balanceMinor: 0 });
  });

  it('never plans more than what is outstanding when percentages exceed 100', () => {
    const context = { quotedTotalMinor: 1000, capturedAmountMinor: 700 };
    expect(planInstallment(context, { installment: 'second', percent: 70 })?.amountMinor).toBe(300);
  });

  it('does not bill a refunded amount again', () => {
    const context = {
      quotedTotalMinor: 1000,
      capturedAmountMinor: 500,
      refundedAmountMinor: 200,
    };
    expect(planInstallment(context, BALANCE)?.amountMinor).toBe(500);
  });

  it('plans nothing for a collected installment, a paid total or an amount below one unit', () => {
    const collected = {
      quotedTotalMinor: 1000,
      capturedAmountMinor: 500,
      paymentInstallments: [{ id: 'deposit', paymentIntentId: 'pi_1', amountMinor: 500 }],
    };
    expect(planInstallment(collected, DEPOSIT)).toEqual({
      id: 'deposit',
      amountMinor: 0,
      balanceMinor: 500,
      skipReason: 'already_collected',
    });
    expect(
      planInstallment({ quotedTotalMinor: 1000, capturedAmountMinor: 1000 }, BALANCE)?.skipReason,
    ).toBe('nothing_outstanding');
    expect(
      planInstallment({ quotedTotalMinor: 10 }, { installment: 'a', percent: 1 })?.skipReason,
    ).toBe('rounds_to_zero');
  });

  it('returns null without a quoted total or with ambiguous params', () => {
    expect(planInstallment({}, DEPOSIT)).toBeNull();
    for (const params of [
      undefined,
      { installment: 'a' },
      { percent: 50 },
      { installment: 'a', percent: 0 },
      { installment: 'a', percent: 101 },
      { installment: 'a', percent: 50, remainder: true },
    ]) {
      expect(planInstallment({ quotedTotalMinor: 1000 }, params)).toBeNull();
    }
  });
});

describe('COLLECT_INSTALLMENT validation', () => {
  it('accepts a percentage or the remainder', () => {
    expect(issuesFor([{ type: 'COLLECT_INSTALLMENT', params: DEPOSIT }])).toEqual([]);
    expect(issuesFor([{ type: 'COLLECT_INSTALLMENT', params: BALANCE }])).toEqual([]);
    expect(getBuiltInEffectParamKeys('COLLECT_INSTALLMENT')).toEqual([
      'installment',
      'percent',
      'remainder',
      'autoProvisionCustomer',
    ]);
  });

  it('rejects anything but exactly one of percent and remainder', () => {
    for (const params of [
      undefined,
      { installment: 'a' },
      { percent: 50 },
      { installment: 'a', percent: 50, remainder: true },
      { installment: 'a', remainder: false },
      { installment: 'a', percent: 101 },
      { installment: 'a', remainder: true, amountMinor: 5 },
    ]) {
      const issues = issuesFor([{ type: 'COLLECT_INSTALLMENT', params }]);
      expect(issues.map((issue) => issue.code)).toContain('INVALID_EFFECT_PARAMS');
    }
  });

  it.each([
    'CREATE_PAYMENT_HOLD',
    'CAPTURE_PAYMENT',
    'COLLECT_PAYMENT_SHORTFALL',
    'RELEASE_PAYMENT_HOLD',
    'RECALCULATE_FINAL_QUOTE',
    'APPLY_CANCELLATION_POLICY',
  ] as const)('rejects %s anywhere in an installment workflow', (type) => {
    const installment: WorkflowEffect[] = [{ type: 'COLLECT_INSTALLMENT', params: DEPOSIT }];
    for (const rules of [undefined, 'structural'] as const) {
      expect(issuesFor(installment, [{ type }], rules)).toMatchObject([
        { code: 'INSTALLMENT_MIXED_PAYMENT', path: 'states.Review.transitions[1].effects[0]' },
      ]);
    }
    expect(issuesFor([{ type }])).toEqual([]);
  });

  it('still allows refunds and inventory effects, and the ride workflow', () => {
    expect(
      issuesFor(
        [{ type: 'COLLECT_INSTALLMENT', params: DEPOSIT }, { type: 'COMMIT_INVENTORY' }],
        [{ type: 'REFUND_PAYMENT' }, { type: 'RELEASE_INVENTORY' }],
      ),
    ).toEqual([]);
    expect(validateWorkflowGraph(metrorideCheckoutWorkflow)).toEqual([]);
  });

  it('reserves the context keys that the server writes', () => {
    expect(RESERVED_CONTEXT_KEYS).toEqual(
      expect.arrayContaining(['paymentInstallments', 'installmentBalanceMinor']),
    );
  });
});
