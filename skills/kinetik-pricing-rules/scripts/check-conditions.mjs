#!/usr/bin/env node
// Finds rule conditions and workflow guards that Kinetik would silently read as "always true".
// `kinetik validate --strict` does not report these. No dependencies.
//
//   node check-conditions.mjs config/rulesets config/workflows
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const OPERATORS = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'between',
  'exists',
  'within_polygon',
  'within_radius_km',
]);
const GROUP_KEYS = ['all', 'any', 'not'];

const problems = [];
let checked = 0;

function checkLeaf(node, where) {
  if (typeof node.fact !== 'string' || node.fact === '') {
    problems.push(`${where}: "fact" is missing`);
  }
  if (!OPERATORS.has(node.operator)) {
    problems.push(`${where}: unknown operator ${JSON.stringify(node.operator)}`);
  } else if (node.operator !== 'exists' && !('value' in node) && !('valueFromFact' in node)) {
    problems.push(`${where}: "value" or "valueFromFact" is missing`);
  }
}

function checkNode(node, where, isTopLevel) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    problems.push(`${where}: expected an object`);
    return;
  }
  const keys = Object.keys(node);
  if (isTopLevel && keys.length === 0) {
    return; // {} is the documented way to say "always"
  }
  const isGroup = keys.some((key) => GROUP_KEYS.includes(key));
  if (!isGroup && !isTopLevel) {
    checkLeaf(node, where);
    return;
  }
  if (!isGroup) {
    problems.push(
      `${where}: must be wrapped in "all", "any" or "not"; as written it always matches`,
    );
    return;
  }
  for (const key of keys) {
    if (!GROUP_KEYS.includes(key)) {
      problems.push(`${where}: "${key}" next to all/any/not is ignored`);
    }
  }
  for (const key of ['all', 'any']) {
    if (!(key in node)) continue;
    if (!Array.isArray(node[key]) || node[key].length === 0) {
      problems.push(`${where}.${key}: must be a non-empty list`);
      continue;
    }
    node[key].forEach((child, index) => checkNode(child, `${where}.${key}[${index}]`, false));
  }
  if ('not' in node) checkNode(node.not, `${where}.not`, false);
}

function checkDocument(file) {
  const document = JSON.parse(readFileSync(file, 'utf8'));
  for (const rule of Array.isArray(document.rules) ? document.rules : []) {
    checked += 1;
    checkNode(rule.conditions, `${file}: rule "${rule.id}" conditions`, true);
  }
  for (const [state, node] of Object.entries(document.states ?? {})) {
    for (const transition of node.transitions ?? []) {
      if (transition.guard === undefined) continue;
      checked += 1;
      checkNode(transition.guard, `${file}: ${state} -> ${transition.event} guard`, true);
    }
  }
}

function collect(target) {
  if (!statSync(target).isDirectory()) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() || entry.name.endsWith('.json')
      ? collect(path.join(target, entry.name))
      : [],
  );
}

const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error('Usage: check-conditions.mjs <file or folder> [...]');
  process.exit(1);
}
for (const file of targets.flatMap(collect)) checkDocument(file);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`OK: ${checked} conditions and guards checked`);
