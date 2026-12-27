import {
  type CheckoutWorkflow,
  KinetikValidationError,
  type Product,
  type RuleSet,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';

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
  | 'merge_parts' // both changed vs base -> merge by rule, state or field; ask only per conflicting part
  | 'manual_required'; // base unavailable or the parts cannot be merged -> user must pick 'local' | 'remote'

export type RebaseSide = 'local' | 'remote';
export type MergeChoices = Readonly<Record<string, RebaseSide | undefined>>;
type ArtifactValue = Product | RuleSet | CheckoutWorkflow;
type CommerceRuleItem = RuleSet['rules'][number];

export type MergeConflictReason =
  | 'both_modified' // same rule, state or field changed differently on both sides
  | 'both_added' // same rule or state id added on both sides with different content
  | 'local_modified_remote_deleted'
  | 'local_deleted_remote_modified'
  | 'both_reordered'; // both sides reordered the existing rules differently

export interface MergeConflict {
  /** Stable key for storing the user's choice: `rule:<id>`, `state:<id>`, `field:<path>` or `order`. */
  key: string;
  kind: 'rule' | 'state' | 'field' | 'order';
  /** Rule id, state id, field path, or `rules` for the order conflict. */
  id: string;
  reason: MergeConflictReason;
  /** `undefined` means "deleted / unset" on that side. */
  local: unknown;
  remote: unknown;
  base: unknown;
}

export interface ArtifactMergeResult<T = ArtifactValue> {
  /**
   * Merged artifact carrying the remote `version` (and remote audit fields), so publishing it uses
   * the server's current version for optimistic concurrency. Conflicts without a choice keep the
   * remote side here; do not publish while `unresolved` is non-empty.
   */
  merged: T;
  conflicts: MergeConflict[];
  /** Keys of conflicts that have no entry in `choices`. */
  unresolved: string[];
  /** Human-readable lines for everything that merged without a prompt. */
  autoMerged: string[];
}

export interface RebaseArtifactPlan {
  kind: PublishArtifactKind;
  id: string;
  label: string;
  resolution: RebaseArtifactResolution;
  local: Product | RuleSet | CheckoutWorkflow;
  remote: Product | RuleSet | CheckoutWorkflow;
  diffLines: string[];
  /** Present when `resolution === 'merge_parts'`: the merge with no choices applied. */
  merge?: ArtifactMergeResult;
  /** Version both sides started from. Present with `merge`. */
  base?: ArtifactValue;
  /** Why a merge that was possible is not offered: the combined result is not valid. */
  mergeProblem?: string;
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
  /** Artifacts (`<kind>:<id>`) whose merge turned out invalid, with the reason: choose a whole side. */
  mergeProblems: Readonly<Record<string, string | undefined>> = {},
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

    const resolution = classifyRebaseArtifact(local, remote, baseItem);
    const mergeProblem = mergeProblems[`${conflict.kind}:${conflict.id}`];
    if (resolution === 'manual_required' && baseItem && mergeProblem === undefined) {
      const merge = mergeArtifact(conflict.kind, baseItem, local, remote);
      if (merge) {
        return {
          kind: conflict.kind,
          id: conflict.id,
          label: conflict.label,
          resolution: 'merge_parts' as const,
          local,
          remote,
          diffLines: conflict.diffLines,
          merge,
          base: baseItem,
        };
      }
    }

    return {
      kind: conflict.kind,
      id: conflict.id,
      label: conflict.label,
      resolution,
      local,
      remote,
      diffLines: conflict.diffLines,
      ...(mergeProblem !== undefined ? { mergeProblem } : {}),
    };
  });
}

/** Merges two edits of one artifact. Returns `null` when only a whole side can be chosen. */
export function mergeArtifact(
  kind: PublishArtifactKind,
  base: ArtifactValue,
  local: ArtifactValue,
  remote: ArtifactValue,
  choices: MergeChoices = {},
): ArtifactMergeResult | null {
  if (kind === 'ruleSet') {
    return mergeRuleSet(base as RuleSet, local as RuleSet, remote as RuleSet, choices);
  }
  if (kind === 'workflow') {
    return mergeWorkflow(
      base as CheckoutWorkflow,
      local as CheckoutWorkflow,
      remote as CheckoutWorkflow,
      choices,
    );
  }
  return mergeProduct(base as Product, local as Product, remote as Product, choices);
}

/**
 * Two edits that are fine alone can be invalid together, e.g. one deletes a workflow state and the
 * other adds a transition to it. Returns the first problems, or `null` when the artifact is valid.
 */
export function findArtifactProblem(
  kind: PublishArtifactKind,
  artifact: ArtifactValue,
): string | null {
  try {
    if (kind === 'product') {
      const { inputSchema } = validateProduct(artifact);
      // One side deleted the field while the other made it required: nobody could order it.
      const missing = inputSchema.required?.find(
        (name) => !Object.hasOwn(inputSchema.properties, name),
      );
      if (missing !== undefined) {
        return `Input field "${missing}" is required but no longer exists`;
      }
    } else if (kind === 'ruleSet') {
      validateRuleSet(artifact);
    } else {
      validateWorkflow(artifact);
    }
    return null;
  } catch (error) {
    if (error instanceof KinetikValidationError && error.issues.length > 0) {
      return error.issues
        .slice(0, 3)
        .map((issue) => issue.message)
        .join('; ');
    }
    return error instanceof Error ? error.message : String(error);
  }
}

type UnknownRecord = Record<string, unknown>;

/** Collects the outcome of a three-way merge, one part at a time. */
class PartMerger {
  readonly conflicts: MergeConflict[] = [];
  readonly unresolved: string[] = [];
  readonly autoMerged: string[] = [];

  constructor(private readonly choices: MergeChoices) {}

  /** Records a conflict and returns the chosen side; the server's until the user has chosen. */
  resolve(conflict: MergeConflict): RebaseSide {
    this.conflicts.push(conflict);
    const choice = this.choices[conflict.key];
    if (choice === 'local' || choice === 'remote') {
      return choice;
    }
    this.unresolved.push(conflict.key);
    return 'remote';
  }

  /** Picks the value of one part. `undefined` means that the part does not exist on that side. */
  pick<T>(kind: 'rule' | 'state' | 'field', id: string, base: T, local: T, remote: T): T {
    const label = kind === 'field' ? id : `${kind} ${id}`;
    const baseJson = stableStringify(base);
    const localJson = stableStringify(local);
    const remoteJson = stableStringify(remote);
    const localChanged = localJson !== baseJson;
    const remoteChanged = remoteJson !== baseJson;
    const isEntry = kind !== 'field';

    if (!localChanged && !remoteChanged) {
      return remote;
    }
    if (localJson === remoteJson) {
      this.autoMerged.push(`${label}: same change on both sides`);
      return remote;
    }
    if (!localChanged) {
      this.autoMerged.push(
        `${label}: ${isEntry && base === undefined ? 'added on server' : isEntry && remote === undefined ? 'deleted on server' : 'took server change'}`,
      );
      return remote;
    }
    if (!remoteChanged) {
      this.autoMerged.push(
        `${label}: ${isEntry && base === undefined ? 'added locally' : isEntry && local === undefined ? 'deleted locally' : 'kept local change'}`,
      );
      return local;
    }
    const reason: MergeConflictReason = !isEntry
      ? 'both_modified'
      : base === undefined
        ? 'both_added'
        : remote === undefined
          ? 'local_modified_remote_deleted'
          : local === undefined
            ? 'local_deleted_remote_modified'
            : 'both_modified';
    const side = this.resolve({ key: `${kind}:${id}`, kind, id, reason, local, remote, base });
    return side === 'local' ? local : remote;
  }

  /**
   * Merges the fields of an object one by one. `nested` names fields that are merged themselves
   * instead of being compared whole.
   */
  fields(
    base: UnknownRecord,
    local: UnknownRecord,
    remote: UnknownRecord,
    options: {
      prefix?: string;
      skip?: ReadonlySet<string>;
      nested?: Readonly<
        Record<string, (path: string, base: unknown, local: unknown, remote: unknown) => unknown>
      >;
    } = {},
  ): UnknownRecord {
    const merged = new Map<string, unknown>(Object.entries(remote));
    const keys = [
      ...new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]),
    ].sort();
    for (const key of keys) {
      if (options.skip?.has(key)) {
        continue;
      }
      const path = `${options.prefix ?? ''}${key}`;
      const values = [own(base, key), own(local, key), own(remote, key)] as const;
      const mergeNested =
        options.nested && Object.hasOwn(options.nested, key) ? options.nested[key] : undefined;
      const value = mergeNested
        ? mergeNested(path, ...values)
        : this.pick('field', path, ...values);
      if (value === undefined) {
        merged.delete(key);
      } else {
        merged.set(key, value);
      }
    }
    return Object.fromEntries(merged);
  }

  /** Merges an object field by field, or compares it whole when it is not an object everywhere. */
  object(path: string, base: unknown, local: unknown, remote: unknown): unknown {
    if (!isPlainObject(base) || !isPlainObject(local) || !isPlainObject(remote)) {
      return this.pick('field', path, base, local, remote);
    }
    return this.fields(base, local, remote, { prefix: `${path}.` });
  }

  /** Merges a list of names whose order has no meaning, such as `required`. Never conflicts. */
  nameSet(path: string, base: unknown, local: unknown, remote: unknown): unknown {
    const lists = [base ?? [], local ?? [], remote ?? []];
    if (!lists.every((list) => Array.isArray(list) && list.every((x) => typeof x === 'string'))) {
      return this.pick('field', path, base, local, remote);
    }
    const [baseNames, localNames, remoteNames] = lists as [string[], string[], string[]];
    const kept = remoteNames.filter(
      (name) => localNames.includes(name) || !baseNames.includes(name),
    );
    const added = localNames.filter(
      (name) => !baseNames.includes(name) && !remoteNames.includes(name),
    );
    const merged = [...kept, ...added];
    if (merged.length === 0 && (local === undefined || remote === undefined)) {
      return undefined;
    }
    return merged;
  }

  result<T>(merged: T): ArtifactMergeResult<T> {
    return {
      merged,
      conflicts: this.conflicts,
      unresolved: this.unresolved,
      autoMerged: this.autoMerged,
    };
  }
}

function own(record: UnknownRecord, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

const IDENTITY_AND_AUDIT_KEYS = [
  'id',
  'tenantId',
  'version',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
] as const;
const PRODUCT_SKIPPED_KEYS: ReadonlySet<string> = new Set(IDENTITY_AND_AUDIT_KEYS);
const WORKFLOW_SKIPPED_KEYS: ReadonlySet<string> = new Set([...IDENTITY_AND_AUDIT_KEYS, 'states']);

/**
 * Three-way merge of a workflow by state.
 *
 * A state is never merged inside: its effects and transitions decide when money moves, and halves
 * of two edits could, for example, capture twice. A state changed on both sides is a conflict.
 * Other fields (`name`, `initialState`, `metadata`, …) merge one at a time.
 */
export function mergeWorkflow(
  base: CheckoutWorkflow,
  local: CheckoutWorkflow,
  remote: CheckoutWorkflow,
  choices: MergeChoices = {},
): ArtifactMergeResult<CheckoutWorkflow> | null {
  if (local.id !== remote.id) {
    return null;
  }
  const merger = new PartMerger(choices);
  const fields = merger.fields(
    base as unknown as UnknownRecord,
    local as unknown as UnknownRecord,
    remote as unknown as UnknownRecord,
    {
      skip: WORKFLOW_SKIPPED_KEYS,
      nested: { metadata: (path, b, l, r) => merger.object(path, b, l, r) },
    },
  );
  // The server's order, then states that only exist locally.
  const stateIds = [
    ...new Set([
      ...Object.keys(remote.states),
      ...Object.keys(local.states),
      ...Object.keys(base.states),
    ]),
  ];
  const states = new Map<string, unknown>();
  for (const stateId of stateIds) {
    const state = merger.pick(
      'state',
      stateId,
      own(base.states, stateId),
      own(local.states, stateId),
      own(remote.states, stateId),
    );
    if (state !== undefined) {
      states.set(stateId, state);
    }
  }
  return merger.result({
    ...fields,
    states: Object.fromEntries(states),
  } as unknown as CheckoutWorkflow);
}

/**
 * Three-way merge of a product by field. `fulfillmentConfig` and `metadata` merge by their own
 * fields, `inputSchema` by input field (`inputSchema.properties.<name>`), and its `required` list
 * as a set of names.
 */
export function mergeProduct(
  base: Product,
  local: Product,
  remote: Product,
  choices: MergeChoices = {},
): ArtifactMergeResult<Product> | null {
  // Studio also matches products by slug; those are two different products.
  if (local.id !== remote.id) {
    return null;
  }
  const merger = new PartMerger(choices);
  const mergeObject = (path: string, b: unknown, l: unknown, r: unknown) =>
    merger.object(path, b, l, r);
  const merged = merger.fields(
    base as unknown as UnknownRecord,
    local as unknown as UnknownRecord,
    remote as unknown as UnknownRecord,
    {
      skip: PRODUCT_SKIPPED_KEYS,
      nested: {
        fulfillmentConfig: mergeObject,
        metadata: mergeObject,
        inputSchema: (path, b, l, r) =>
          isPlainObject(b) && isPlainObject(l) && isPlainObject(r)
            ? merger.fields(b, l, r, {
                prefix: `${path}.`,
                nested: {
                  properties: mergeObject,
                  required: (requiredPath, rb, rl, rr) => merger.nameSet(requiredPath, rb, rl, rr),
                },
              })
            : merger.pick('field', path, b, l, r),
      },
    },
  );
  return merger.result(merged as unknown as Product);
}

const RULESET_SKIPPED_KEYS: ReadonlySet<string> = new Set([...IDENTITY_AND_AUDIT_KEYS, 'rules']);

function hasUniqueRuleIds(rules: readonly CommerceRuleItem[]): boolean {
  return new Set(rules.map((rule) => rule.id)).size === rules.length;
}

/** Relative order of the ids that exist on both lists, taken from `order`. */
function commonOrder(order: readonly string[], other: ReadonlySet<string>): string {
  return order.filter((id) => other.has(id)).join('\u0000');
}

/**
 * Three-way merge of a RuleSet by rule id.
 *
 * - A rule changed, added or deleted on one side only is taken from that side.
 * - The same change on both sides is taken once.
 * - A rule changed differently on both sides, changed on one side and deleted on the other, or
 *   added on both sides with different content is a conflict that needs a per-rule choice.
 * - Ruleset-level fields (`name`, `currency`, `roundingMode`, `metadata`, …) merge the same way,
 *   one field at a time.
 * - Order follows the server; rules that exist only locally are placed after the rule they follow
 *   locally. When only the local side reordered existing rules, the local order is used instead.
 *
 * `choices` maps a conflict `key` to the side to keep. Returns `null` when the rulesets cannot be
 * merged by rule id (duplicate rule ids), in which case callers fall back to a whole-ruleset choice.
 */
export function mergeRuleSet(
  base: RuleSet,
  local: RuleSet,
  remote: RuleSet,
  choices: MergeChoices = {},
): ArtifactMergeResult<RuleSet> | null {
  if (
    !hasUniqueRuleIds(base.rules) ||
    !hasUniqueRuleIds(local.rules) ||
    !hasUniqueRuleIds(remote.rules)
  ) {
    return null;
  }

  const merger = new PartMerger(choices);
  const mergedRecord = merger.fields(
    base as unknown as UnknownRecord,
    local as unknown as UnknownRecord,
    remote as unknown as UnknownRecord,
    { skip: RULESET_SKIPPED_KEYS },
  );

  // Rules, by id
  const baseRules = new Map(base.rules.map((rule) => [rule.id, rule]));
  const localRules = new Map(local.rules.map((rule) => [rule.id, rule]));
  const remoteRules = new Map(remote.rules.map((rule) => [rule.id, rule]));
  const mergedRules = new Map<string, CommerceRuleItem>();
  for (const ruleId of new Set([
    ...remoteRules.keys(),
    ...localRules.keys(),
    ...baseRules.keys(),
  ])) {
    const rule = merger.pick(
      'rule',
      ruleId,
      baseRules.get(ruleId),
      localRules.get(ruleId),
      remoteRules.get(ruleId),
    );
    if (rule) {
      mergedRules.set(ruleId, rule);
    }
  }

  // Order: one side is the backbone, rules only on the other side go after their predecessor.
  const baseIds = base.rules.map((rule) => rule.id);
  const localIds = local.rules.map((rule) => rule.id);
  const remoteIds = remote.rules.map((rule) => rule.id);
  const baseIdSet = new Set(baseIds);
  const localReordered =
    commonOrder(localIds, baseIdSet) !== commonOrder(baseIds, new Set(localIds));
  const remoteReordered =
    commonOrder(remoteIds, baseIdSet) !== commonOrder(baseIds, new Set(remoteIds));
  let backbone: RebaseSide = 'remote';
  if (localReordered && !remoteReordered) {
    backbone = 'local';
    merger.autoMerged.push('rule order: kept local order');
  } else if (
    localReordered &&
    remoteReordered &&
    commonOrder(localIds, new Set(remoteIds)) !== commonOrder(remoteIds, new Set(localIds))
  ) {
    backbone = merger.resolve({
      key: 'order',
      kind: 'order',
      id: 'rules',
      reason: 'both_reordered',
      local: localIds,
      remote: remoteIds,
      base: baseIds,
    });
  }
  const backboneIds = backbone === 'local' ? localIds : remoteIds;
  const otherIds = backbone === 'local' ? remoteIds : localIds;
  const orderedIds = backboneIds.filter((id) => mergedRules.has(id));
  const placed = new Set(orderedIds);
  otherIds.forEach((id, index) => {
    if (!mergedRules.has(id) || placed.has(id)) {
      return;
    }
    let insertAt = 0;
    for (let prev = index - 1; prev >= 0; prev -= 1) {
      const at = orderedIds.indexOf(otherIds[prev] as string);
      if (at >= 0) {
        insertAt = at + 1;
        break;
      }
    }
    orderedIds.splice(insertAt, 0, id);
    placed.add(id);
  });

  const merged = {
    ...mergedRecord,
    id: remote.id,
    version: remote.version,
    rules: orderedIds.map((id) => mergedRules.get(id) as CommerceRuleItem),
  } as unknown as RuleSet;

  return merger.result(merged);
}

const MERGE_CONFLICT_REASON_TEXT: Record<MergeConflictReason, string> = {
  both_modified: 'changed differently locally and on the server',
  both_added: 'added both locally and on the server with different content',
  local_modified_remote_deleted: 'changed locally, deleted on the server',
  local_deleted_remote_modified: 'deleted locally, changed on the server',
  both_reordered: 'rules reordered differently locally and on the server',
};

export function describeMergeConflict(conflict: MergeConflict): string {
  const subject =
    conflict.kind === 'rule' || conflict.kind === 'state'
      ? `${conflict.kind === 'rule' ? 'Rule' : 'State'} ${conflict.id}`
      : conflict.kind === 'field'
        ? `Field ${conflict.id}`
        : 'Rule order';
  return `${subject}: ${MERGE_CONFLICT_REASON_TEXT[conflict.reason]}`;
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
