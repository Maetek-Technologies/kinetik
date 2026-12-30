import { roundMinorUnits } from '../primitives/money';
import type { WorkflowEffect, WorkflowGraphIssue, WorkflowStateNode } from './schema';

/** One collected part of a quoted total, as kept in `context.paymentInstallments`. */
export interface SessionInstallment {
  id: string;
  paymentIntentId: string;
  amountMinor: number;
}

export interface InstallmentPlan {
  /** The `installment` param of the effect. */
  id: string;
  /** What `COLLECT_INSTALLMENT` charges now. `0` means that it is skipped. */
  amountMinor: number;
  /** What is still to collect after this charge. */
  balanceMinor: number;
  /** Why nothing is due, when `amountMinor` is 0. */
  skipReason?: 'already_collected' | 'nothing_outstanding' | 'rounds_to_zero';
}

/**
 * Payment effects that assume one main payment or a metered total. Next to installments they would
 * charge, release or refund the wrong amount.
 */
const EFFECTS_NOT_MIXED_WITH_INSTALLMENTS: ReadonlySet<WorkflowEffect['type']> = new Set([
  'CREATE_PAYMENT_HOLD',
  'CAPTURE_PAYMENT',
  'COLLECT_PAYMENT_SHORTFALL',
  'RELEASE_PAYMENT_HOLD',
  'RECALCULATE_FINAL_QUOTE',
  'APPLY_CANCELLATION_POLICY',
]);

function asAmount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Reads `context.paymentInstallments`, leaving out malformed entries. */
export function readInstallments(context: Record<string, unknown>): SessionInstallment[] {
  const raw = context.paymentInstallments;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(
    (entry): entry is SessionInstallment =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof entry.id === 'string' &&
      typeof entry.paymentIntentId === 'string' &&
      asAmount(entry.amountMinor) !== undefined,
  );
}

/**
 * The amount that a `COLLECT_INSTALLMENT` effect charges for a session, from the server-written
 * context. The server charges it and the UI shows it, so the two cannot differ. Returns `null` when
 * the session has no quoted total or the params are invalid.
 *
 * Refunds do not reopen the balance: the outstanding amount is the quoted total minus everything
 * captured so far, refunded or not.
 */
export function planInstallment(
  context: Record<string, unknown>,
  params: Record<string, unknown> | undefined,
): InstallmentPlan | null {
  const id = params?.installment;
  const percent = params?.percent;
  const isRemainder = params?.remainder === true;
  const totalMinor = asAmount(context.quotedTotalMinor);
  if (typeof id !== 'string' || id.length === 0 || totalMinor === undefined) {
    return null;
  }
  const isPercent =
    typeof percent === 'number' && Number.isFinite(percent) && percent > 0 && percent <= 100;
  if (isRemainder ? percent !== undefined : !isPercent) {
    return null;
  }

  const outstandingMinor = Math.max(0, totalMinor - (asAmount(context.capturedAmountMinor) ?? 0));
  const skip = (skipReason: InstallmentPlan['skipReason']): InstallmentPlan => ({
    id,
    amountMinor: 0,
    balanceMinor: outstandingMinor,
    skipReason,
  });
  if (readInstallments(context).some((entry) => entry.id === id)) {
    return skip('already_collected');
  }
  if (outstandingMinor === 0) {
    return skip('nothing_outstanding');
  }
  const amountMinor = isPercent
    ? Math.min(roundMinorUnits((totalMinor * percent) / 100, 'half_up'), outstandingMinor)
    : outstandingMinor;
  return amountMinor === 0
    ? skip('rounds_to_zero')
    : { id, amountMinor, balanceMinor: outstandingMinor - amountMinor };
}

/** Reports payment effects that a workflow with `COLLECT_INSTALLMENT` may not also use. */
export function findInstallmentMixIssues(workflow: {
  states: Record<string, WorkflowStateNode>;
}): WorkflowGraphIssue[] {
  const mixed: WorkflowGraphIssue[] = [];
  let hasInstallment = false;
  const visit = (effects: WorkflowEffect[] | undefined, path: string) => {
    for (const [index, { type }] of (effects ?? []).entries()) {
      if (type === 'COLLECT_INSTALLMENT') {
        hasInstallment = true;
      } else if (EFFECTS_NOT_MIXED_WITH_INSTALLMENTS.has(type)) {
        mixed.push({
          path: `${path}[${index}]`,
          code: 'INSTALLMENT_MIXED_PAYMENT',
          message: `Effect "${type}" cannot be used in a workflow with COLLECT_INSTALLMENT, because it assumes a single payment or a metered total`,
        });
      }
    }
  };
  for (const [key, node] of Object.entries(workflow.states)) {
    visit(node.onEnterEffects, `states.${key}.onEnterEffects`);
    visit(node.onExitEffects, `states.${key}.onExitEffects`);
    for (const [index, transition] of node.transitions.entries()) {
      visit(transition.effects, `states.${key}.transitions[${index}].effects`);
    }
  }
  return hasInstallment ? mixed : [];
}
