import type { RuleSet } from '../pricing/schema';
import type { CheckoutWorkflow } from '../workflow/schema';
import { canonicalJson } from './canonical-json';

/**
 * Decides what a storage adapter stores when a versioned definition is saved. Changed content
 * always gets a new version, even if the author did not raise it, so the versions that quotes and
 * running sessions use never change. Returns `latest` itself when there is nothing to store.
 */
function planVersion<T extends { version: number }>(latest: T | null, next: T): T {
  if (!latest) {
    return next;
  }
  const isSame = canonicalJson({ ...next, version: latest.version }) === canonicalJson(latest);
  if (isSame && next.version <= latest.version) {
    return latest;
  }
  return { ...next, version: Math.max(next.version, latest.version + 1) };
}

/** Decides what StorageAdapter.saveWorkflow stores. Returns `latest` if nothing changed. */
export function planWorkflowVersion(
  latest: CheckoutWorkflow | null,
  next: CheckoutWorkflow,
): CheckoutWorkflow {
  return planVersion(latest, next);
}

/** Decides what StorageAdapter.saveRuleSet stores. Returns `latest` if nothing changed. */
export function planRuleSetVersion(latest: RuleSet | null, next: RuleSet): RuleSet {
  return planVersion(latest, next);
}
