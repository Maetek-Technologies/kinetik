import { canonicalJson } from '../primitives/canonical-json';
import type { CheckoutWorkflow } from './schema';

/**
 * Decides what StorageAdapter.saveWorkflow stores. Changed content always gets a new version, even
 * if the author did not raise it, so the versions that running sessions use never change. Returns
 * `latest` itself when there is nothing to store.
 */
export function planWorkflowVersion(
  latest: CheckoutWorkflow | null,
  next: CheckoutWorkflow,
): CheckoutWorkflow {
  if (!latest) {
    return next;
  }
  const isSame = canonicalJson({ ...next, version: latest.version }) === canonicalJson(latest);
  if (isSame && next.version <= latest.version) {
    return latest;
  }
  return { ...next, version: Math.max(next.version, latest.version + 1) };
}
