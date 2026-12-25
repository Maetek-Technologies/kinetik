import { KinetikError } from '../errors';
import type { RuleSet } from '../pricing/schema';
import type { Product } from '../products/schema';
import type { CheckoutWorkflow } from '../workflow/schema';
import { canonicalJson } from './canonical-json';

export interface SaveDefinitionOptions {
  /**
   * Optimistic concurrency guard:
   * - `null` or `0`: requires no existing record (create-only).
   * - positive integer `N`: requires the latest stored version to equal `N`.
   */
  expectedVersion?: number | null;
  /**
   * When true, allows auto-incrementing to `latest.version + 1` if changed content is
   * submitted with `version <= latest.version`.
   */
  allowAutoIncrement?: boolean;
}

const AUDIT_METADATA_KEYS = ['createdAt', 'createdBy', 'updatedAt', 'updatedBy'] as const;

function stripAuditMetadata<T extends { version: number }>(value: T): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  for (const key of AUDIT_METADATA_KEYS) {
    delete copy[key];
  }
  return copy;
}

/**
 * Decides what a storage adapter stores when a versioned definition is saved. Changed content
 * always gets a new version so the versions that quotes and running sessions use never change.
 * Enforces `options.expectedVersion` and rejects stale writes (`next.version <= latest.version`
 * with changed content) unless `expectedVersion` matches `latest.version` or
 * `options.allowAutoIncrement === true`. Returns `latest` itself when there is nothing to store.
 */
function planVersion<T extends { version: number }>(
  latest: T | null,
  next: T,
  options?: SaveDefinitionOptions,
): T {
  const expectedVersion = options?.expectedVersion;
  if (expectedVersion !== undefined) {
    if (expectedVersion === null || expectedVersion === 0) {
      if (latest !== null) {
        throw new KinetikError(
          'VERSION_CONFLICT',
          `Version conflict: expected no existing record, but version ${latest.version} already exists`,
          { expectedVersion, currentVersion: latest.version },
        );
      }
    } else if (
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      latest === null ||
      latest.version !== expectedVersion
    ) {
      throw new KinetikError(
        'VERSION_CONFLICT',
        `Version conflict: expected version ${expectedVersion}, but current version is ${latest?.version ?? 'none'}`,
        { expectedVersion, currentVersion: latest?.version ?? null },
      );
    }
  }

  if (!latest) {
    return next;
  }

  const isSame =
    canonicalJson({ ...stripAuditMetadata(next), version: latest.version }) ===
    canonicalJson(stripAuditMetadata(latest));
  if (isSame && next.version <= latest.version) {
    return latest;
  }

  if (
    !isSame &&
    next.version <= latest.version &&
    options?.allowAutoIncrement !== true &&
    !(typeof expectedVersion === 'number' && expectedVersion === latest.version)
  ) {
    throw new KinetikError(
      'VERSION_CONFLICT',
      `Version conflict: submitted version ${next.version} is not greater than current version ${latest.version}`,
      { submittedVersion: next.version, currentVersion: latest.version },
    );
  }

  return { ...next, version: Math.max(next.version, latest.version + 1) };
}

/** Decides what StorageAdapter.saveWorkflow stores. Returns `latest` if nothing changed. */
export function planWorkflowVersion(
  latest: CheckoutWorkflow | null,
  next: CheckoutWorkflow,
  options?: SaveDefinitionOptions,
): CheckoutWorkflow {
  return planVersion(latest, next, options);
}

/** Decides what StorageAdapter.saveRuleSet stores. Returns `latest` if nothing changed. */
export function planRuleSetVersion(
  latest: RuleSet | null,
  next: RuleSet,
  options?: SaveDefinitionOptions,
): RuleSet {
  return planVersion(latest, next, options);
}

/**
 * Decides what StorageAdapter.saveProduct stores, treating legacy products missing `version` as 1.
 * Returns a product with unchanged version if nothing changed.
 */
export function planProductVersion(
  latest: Product | null,
  next: Product,
  options?: SaveDefinitionOptions,
): Product {
  const normalizedLatest =
    latest === null
      ? null
      : typeof (latest as { version?: number }).version === 'number'
        ? latest
        : ({ ...latest, version: 1 } as Product);
  const normalizedNext =
    typeof (next as { version?: number }).version === 'number'
      ? next
      : ({ ...next, version: 1 } as Product);
  return planVersion(normalizedLatest, normalizedNext, options);
}
