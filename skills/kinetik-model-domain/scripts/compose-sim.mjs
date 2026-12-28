#!/usr/bin/env node
// Joins separate product / ruleset / workflow files with a run or scenarios file into the single
// JSON document that `kinetik simulate --input` expects. No dependencies.
//
//   node compose-sim.mjs --product p.json --ruleset r.json [--workflow w.json] --with run.json --out sim.json
//   node compose-sim.mjs --dir path/to/starter --with run.json --out sim.json
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    product: { type: 'string' },
    ruleset: { type: 'string' },
    workflow: { type: 'string' },
    with: { type: 'string' },
    out: { type: 'string' },
  },
});

const fromDir = (name) => (values.dir ? path.join(values.dir, name) : undefined);
const productPath = values.product ?? fromDir('product.json');
const ruleSetPath = values.ruleset ?? fromDir('ruleset.json');
const workflowPath = values.workflow ?? fromDir('workflow.json');
const withPath = values.with && values.dir ? path.join(values.dir, values.with) : values.with;

if (!productPath || !ruleSetPath || !withPath) {
  console.error(
    'Usage: compose-sim.mjs (--dir <dir> | --product <f> --ruleset <f> [--workflow <f>])',
  );
  console.error('                       --with <run.json|scenarios.json> [--out <file>]');
  process.exit(1);
}

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const document = {
  product: read(productPath),
  ruleSet: read(ruleSetPath),
  ...(workflowPath ? { workflow: read(workflowPath) } : {}),
  ...read(withPath),
};
const json = `${JSON.stringify(document, null, 2)}\n`;

if (values.out) {
  writeFileSync(values.out, json);
} else {
  process.stdout.write(json);
}
