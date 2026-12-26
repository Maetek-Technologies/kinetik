import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';

export type PublishArtifactKind = 'product' | 'ruleSet' | 'workflow';

export interface PublishConflictItem {
  kind: PublishArtifactKind;
  id: string;
  label: string;
  localVersion: number;
  remoteVersion: number;
  local: Product | RuleSet | CheckoutWorkflow;
  remote: Product | RuleSet | CheckoutWorkflow;
  diffLines: string[];
}

export interface StudioBaseSnapshot {
  products: Product[];
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
}

export type RebaseArtifactResolution =
  | 'auto_take_remote' // local unchanged vs base, remote changed -> silently adopt remote
  | 'auto_keep_local' // local changed vs base, remote unchanged -> keep local (no conflict)
  | 'manual_required'; // both changed vs base, OR base unavailable -> user must pick 'local' | 'remote'

export interface RebaseArtifactPlan {
  kind: PublishArtifactKind;
  id: string;
  label: string;
  resolution: RebaseArtifactResolution;
  local: Product | RuleSet | CheckoutWorkflow;
  remote: Product | RuleSet | CheckoutWorkflow;
  diffLines: string[];
}

export function stripAuditAndVersion<T extends Product | RuleSet | CheckoutWorkflow>(
  artifact: T,
): Omit<T, 'version' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'> {
  const {
    version: _version,
    createdAt: _createdAt,
    createdBy: _createdBy,
    updatedAt: _updatedAt,
    updatedBy: _updatedBy,
    ...rest
  } = artifact as T & {
    createdAt?: unknown;
    createdBy?: unknown;
    updatedAt?: unknown;
    updatedBy?: unknown;
  };
  return rest as Omit<T, 'version' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'>;
}

export function classifyRebaseArtifact(
  local: Product | RuleSet | CheckoutWorkflow,
  remote: Product | RuleSet | CheckoutWorkflow,
  baseItem: Product | RuleSet | CheckoutWorkflow | undefined | null,
): RebaseArtifactResolution {
  if (!baseItem) {
    return 'manual_required';
  }
  const baseCanonical = stableStringify(stripAuditAndVersion(baseItem));
  const localChanged = stableStringify(stripAuditAndVersion(local)) !== baseCanonical;
  const remoteChanged = stableStringify(stripAuditAndVersion(remote)) !== baseCanonical;

  if (!localChanged && remoteChanged) {
    return 'auto_take_remote';
  }
  if (localChanged && !remoteChanged) {
    return 'auto_keep_local';
  }
  return 'manual_required';
}

export function buildRebasePlan(
  localWorkspace: StudioBaseSnapshot,
  remoteWorkspace: {
    products: Product[];
    ruleSets: RuleSet[];
    workflows: CheckoutWorkflow[];
  },
  baseWorkspace: StudioBaseSnapshot | null,
  conflicts: PublishConflictItem[],
): RebaseArtifactPlan[] {
  return conflicts.map((conflict) => {
    let local: Product | RuleSet | CheckoutWorkflow = conflict.local;
    let remote: Product | RuleSet | CheckoutWorkflow = conflict.remote;
    let baseItem: Product | RuleSet | CheckoutWorkflow | undefined;

    if (conflict.kind === 'product') {
      local = localWorkspace.products.find((item) => item.id === conflict.id) ?? conflict.local;
      remote = remoteWorkspace.products.find((item) => item.id === conflict.id) ?? conflict.remote;
      baseItem = baseWorkspace?.products.find((item) => item.id === conflict.id);
    } else if (conflict.kind === 'ruleSet') {
      local = localWorkspace.ruleSet.id === conflict.id ? localWorkspace.ruleSet : conflict.local;
      remote = remoteWorkspace.ruleSets.find((item) => item.id === conflict.id) ?? conflict.remote;
      baseItem =
        baseWorkspace && baseWorkspace.ruleSet.id === conflict.id
          ? baseWorkspace.ruleSet
          : undefined;
    } else {
      local = localWorkspace.workflow.id === conflict.id ? localWorkspace.workflow : conflict.local;
      remote = remoteWorkspace.workflows.find((item) => item.id === conflict.id) ?? conflict.remote;
      baseItem =
        baseWorkspace && baseWorkspace.workflow.id === conflict.id
          ? baseWorkspace.workflow
          : undefined;
    }

    return {
      kind: conflict.kind,
      id: conflict.id,
      label: conflict.label,
      resolution: classifyRebaseArtifact(local, remote, baseItem),
      local,
      remote,
      diffLines: conflict.diffLines,
    };
  });
}

function normalizeForStableJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : normalizeForStableJson(item)));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = normalizeForStableJson(entry);
    }
  }
  return sorted;
}

export function stableStringify(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  return JSON.stringify(normalizeForStableJson(value));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatScalar(value: unknown): string {
  if (value === undefined) {
    return '(unset)';
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  return String(value);
}

function getChangedObjectKeys(localVal: unknown, remoteVal: unknown): string[] {
  if (!isPlainObject(localVal) || !isPlainObject(remoteVal)) {
    return [];
  }
  const keys = new Set([...Object.keys(localVal), ...Object.keys(remoteVal)]);
  return [...keys]
    .sort()
    .filter((key) => stableStringify(localVal[key]) !== stableStringify(remoteVal[key]));
}

function formatFieldDiff(field: string, localVal: unknown, remoteVal: unknown): string {
  if (isPlainObject(localVal) || isPlainObject(remoteVal)) {
    const changedKeys = getChangedObjectKeys(localVal, remoteVal);
    if (changedKeys.length > 0) {
      return `${field}: modified (${changedKeys.join(', ')})`;
    }
    return `${field}: modified`;
  }
  if (Array.isArray(localVal) || Array.isArray(remoteVal)) {
    return `${field}: modified`;
  }
  return `${field}: local ${formatScalar(localVal)} vs remote ${formatScalar(remoteVal)}`;
}

export function diffProduct(local: Product, remote: Product): string[] {
  const lines: string[] = [];
  if (local.version !== remote.version) {
    lines.push(`version: local v${local.version} vs remote v${remote.version}`);
  }

  const fields: Array<keyof Product> = [
    'name',
    'slug',
    'description',
    'active',
    'baseCurrency',
    'archetype',
    'defaultWorkflowId',
    'defaultRuleSetId',
    'fulfillmentConfig',
    'metadata',
    'inputSchema',
  ];
  for (const field of fields) {
    if (stableStringify(local[field]) !== stableStringify(remote[field])) {
      lines.push(formatFieldDiff(field, local[field], remote[field]));
    }
  }

  return lines;
}

export function diffRuleSet(local: RuleSet, remote: RuleSet): string[] {
  const lines: string[] = [];
  if (local.version !== remote.version) {
    lines.push(`version: local v${local.version} vs remote v${remote.version}`);
  }

  const localRecord = local as unknown as Record<string, unknown>;
  const remoteRecord = remote as unknown as Record<string, unknown>;
  const headerFields = ['name', 'description', 'currency', 'roundingMode', 'metadata'];
  for (const field of headerFields) {
    if (stableStringify(localRecord[field]) !== stableStringify(remoteRecord[field])) {
      lines.push(formatFieldDiff(field, localRecord[field], remoteRecord[field]));
    }
  }

  const localRules = new Map(local.rules.map((rule) => [rule.id, rule]));
  const remoteRules = new Map(remote.rules.map((rule) => [rule.id, rule]));
  const allRuleIds = [...new Set([...localRules.keys(), ...remoteRules.keys()])].sort();

  for (const ruleId of allRuleIds) {
    const localRule = localRules.get(ruleId);
    const remoteRule = remoteRules.get(ruleId);
    if (localRule && !remoteRule) {
      lines.push(`rule ${ruleId}: added locally (not on server)`);
    } else if (!localRule && remoteRule) {
      lines.push(`rule ${ruleId}: removed locally / only on server`);
    } else if (
      localRule &&
      remoteRule &&
      stableStringify(localRule) !== stableStringify(remoteRule)
    ) {
      const changedFields = getChangedObjectKeys(localRule, remoteRule);
      const detail = changedFields.length > 0 ? ` (${changedFields.join(', ')})` : '';
      lines.push(`rule ${ruleId}: modified${detail}`);
    }
  }

  return lines;
}

export function diffWorkflow(local: CheckoutWorkflow, remote: CheckoutWorkflow): string[] {
  const lines: string[] = [];
  if (local.version !== remote.version) {
    lines.push(`version: local v${local.version} vs remote v${remote.version}`);
  }

  const headerFields: Array<keyof CheckoutWorkflow> = [
    'name',
    'initialState',
    'initialContextSchema',
    'metadata',
  ];
  for (const field of headerFields) {
    if (stableStringify(local[field]) !== stableStringify(remote[field])) {
      lines.push(formatFieldDiff(field, local[field], remote[field]));
    }
  }

  const allStateIds = [
    ...new Set([...Object.keys(local.states), ...Object.keys(remote.states)]),
  ].sort();

  for (const stateId of allStateIds) {
    const localState = Object.hasOwn(local.states, stateId) ? local.states[stateId] : undefined;
    const remoteState = Object.hasOwn(remote.states, stateId) ? remote.states[stateId] : undefined;
    if (localState && !remoteState) {
      lines.push(`state ${stateId}: added locally (not on server)`);
    } else if (!localState && remoteState) {
      lines.push(`state ${stateId}: removed locally / only on server`);
    } else if (
      localState &&
      remoteState &&
      stableStringify(localState) !== stableStringify(remoteState)
    ) {
      const changedFields = getChangedObjectKeys(localState, remoteState);
      const detail = changedFields.length > 0 ? ` (${changedFields.join(', ')})` : '';
      lines.push(`state ${stateId}: modified${detail}`);
    }
  }

  return lines;
}

export function detectPublishConflicts(
  localProducts: Product[],
  localRuleSet: RuleSet,
  localWorkflow: CheckoutWorkflow,
  remoteProducts: Product[],
  remoteRuleSets: RuleSet[],
  remoteWorkflows: CheckoutWorkflow[],
): PublishConflictItem[] {
  const conflicts: PublishConflictItem[] = [];

  for (const localProduct of localProducts) {
    const remoteProduct =
      remoteProducts.find((item) => item.id === localProduct.id) ??
      remoteProducts.find((item) => item.slug === localProduct.slug);
    if (remoteProduct && remoteProduct.version !== localProduct.version) {
      conflicts.push({
        kind: 'product',
        id: localProduct.id,
        label: localProducts.length === 1 ? 'Product' : `Product (${localProduct.slug})`,
        localVersion: localProduct.version,
        remoteVersion: remoteProduct.version,
        local: localProduct,
        remote: remoteProduct,
        diffLines: diffProduct(localProduct, remoteProduct),
      });
    }
  }

  const remoteRuleSet = remoteRuleSets.find((item) => item.id === localRuleSet.id);
  if (remoteRuleSet && remoteRuleSet.version !== localRuleSet.version) {
    conflicts.push({
      kind: 'ruleSet',
      id: localRuleSet.id,
      label: 'RuleSet',
      localVersion: localRuleSet.version,
      remoteVersion: remoteRuleSet.version,
      local: localRuleSet,
      remote: remoteRuleSet,
      diffLines: diffRuleSet(localRuleSet, remoteRuleSet),
    });
  }

  const remoteWorkflow = remoteWorkflows.find((item) => item.id === localWorkflow.id);
  if (remoteWorkflow && remoteWorkflow.version !== localWorkflow.version) {
    conflicts.push({
      kind: 'workflow',
      id: localWorkflow.id,
      label: 'Workflow',
      localVersion: localWorkflow.version,
      remoteVersion: remoteWorkflow.version,
      local: localWorkflow,
      remote: remoteWorkflow,
      diffLines: diffWorkflow(localWorkflow, remoteWorkflow),
    });
  }

  return conflicts;
}
