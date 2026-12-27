/**
 * Installs the current version of every public package from npm into an empty project and imports
 * the core package. Retries for a few minutes, because npm can take that long to serve a release.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { publicPackages } from './lib/workspace-packages.mjs';

const ATTEMPTS = 20;
const PAUSE_MS = 30_000;

const dependencies = Object.fromEntries(
  publicPackages().map(({ manifest }) => [manifest.name, manifest.version]),
);
const dir = mkdtempSync(join(tmpdir(), 'kinetik-release-'));
let ok = false;
try {
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'release-check', private: true, type: 'module', dependencies }),
  );
  for (let attempt = 1; attempt <= ATTEMPTS && !ok; attempt += 1) {
    const install = spawnSync(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-online'],
      { cwd: dir, encoding: 'utf8' },
    );
    ok = install.status === 0;
    if (!ok) {
      const lines = (install.stderr ?? '').split('\n').filter((line) => line.includes('npm error'));
      console.log(`Attempt ${attempt} of ${ATTEMPTS} failed:\n${lines.slice(0, 4).join('\n')}`);
      if (attempt < ATTEMPTS) {
        await sleep(PAUSE_MS);
      }
    }
  }
  if (ok) {
    const load = spawnSync('node', ['-e', "import('@maetek/kinetik-core')"], {
      cwd: dir,
      stdio: 'inherit',
    });
    ok = load.status === 0;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (!ok) {
  console.error('::error::The published packages cannot be installed together from npm');
  process.exit(1);
}
console.log(`Installed ${Object.keys(dependencies).length} packages from npm`);
