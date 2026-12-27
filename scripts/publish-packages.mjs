/**
 * Publishes every package whose version is not on npm yet, dependencies first, and waits until npm
 * serves a version before publishing what depends on it. `changeset publish` publishes in no
 * particular order, so a dependent could be installable minutes before its dependency.
 *
 * Tags each published version and prints `New tag:  <name>@<version>`: `changesets/action` reads
 * these lines to push the tags and create the GitHub releases, also when a later package fails.
 *
 * `--dry-run` prints the order and publishes nothing.
 */
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { publishLevels } from './lib/release-order.mjs';
import { ROOT, publicPackages } from './lib/workspace-packages.mjs';

const REGISTRY = 'https://registry.npmjs.org';
const WAIT_MS = 5 * 60_000;
const POLL_MS = 5_000;
const ALREADY_PUBLISHED = /cannot publish over|previously published|EPUBLISHCONFLICT/i;
const dryRun = process.argv.includes('--dry-run');

/** The version's metadata, or null when npm does not list it. Throws when npm cannot be asked. */
async function readVersion(name, version) {
  const response = await fetch(`${REGISTRY}/${name.replace('/', '%2f')}`, {
    headers: {
      accept: 'application/vnd.npm.install-v1+json',
      'cache-control': 'no-cache',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`npm answered ${response.status} for ${name}`);
  }
  return (await response.json()).versions?.[version] ?? null;
}

/** The tarball is only requested once it is listed, so that a 404 for it is not cached. */
async function isInstallable(name, version) {
  try {
    const listed = await readVersion(name, version);
    if (!listed) {
      return false;
    }
    const tarball = await fetch(listed.dist.tarball, {
      method: 'HEAD',
      signal: AbortSignal.timeout(20_000),
    });
    return tarball.ok;
  } catch {
    return false;
  }
}

async function waitUntilInstallable(name, version) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (await isInstallable(name, version)) {
      console.log(`${name}@${version} is installable`);
      return;
    }
    await sleep(POLL_MS);
  }
  // Stopping here would leave a half-published release, which is worse than a short gap.
  console.warn(`::warning::npm does not serve ${name}@${version} yet; publishing the rest anyway`);
}

const packages = publicPackages();
const byName = new Map(packages.map((entry) => [entry.manifest.name, entry]));
const levels = publishLevels(packages.map((entry) => entry.manifest));

const pending = new Set();
await Promise.all(
  packages.map(async ({ manifest }) => {
    if ((await readVersion(manifest.name, manifest.version)) === null) {
      pending.add(manifest.name);
    }
  }),
);

for (const level of levels) {
  const published = [];
  for (const name of level.filter((candidate) => pending.has(candidate))) {
    const { dir, manifest } = byName.get(name);
    const id = `${name}@${manifest.version}`;
    if (dryRun) {
      console.log(`Would publish ${id}`);
      continue;
    }
    console.log(`Publishing ${id}`);
    const publish = spawnSync('pnpm', ['publish', '--access', 'public', '--no-git-checks'], {
      cwd: dir,
      encoding: 'utf8',
    });
    const output = `${publish.stdout ?? ''}${publish.stderr ?? ''}`;
    console.log(output);
    // npm's listing can lag behind, for example when a failed release is run again.
    if (publish.status !== 0 && ALREADY_PUBLISHED.test(output)) {
      console.log(`${id} was already published`);
      continue;
    }
    if (publish.status !== 0) {
      console.error(`::error::Publishing ${id} failed; its dependents were not published`);
      process.exit(1);
    }
    const tag = spawnSync('git', ['tag', id, '-m', id], { cwd: ROOT, stdio: 'inherit' });
    if (tag.status !== 0) {
      console.warn(`::warning::Could not create the git tag ${id}`);
    }
    console.log(`New tag:  ${id}`);
    published.push([name, manifest.version]);
  }
  await Promise.all(published.map(([name, version]) => waitUntilInstallable(name, version)));
}
if (pending.size === 0) {
  console.log('Every package version is already on npm.');
}
