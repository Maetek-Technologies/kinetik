import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KINETIK_CONFIG_FILENAME,
  KinetikConfigSchema,
  getKinetikConfigJsonSchema,
  loadKinetikConfig,
  runInitCommand,
} from '../src';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kinetik-cli-init-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('kinetik.config.json & init', () => {
  it('initializes kinetik.config.json, refuses overwrite without force, and allows force', () => {
    const dir = makeTempDir();

    const first = runInitCommand({ cwd: dir, name: 'acme-mobility' });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.overwritten).toBe(false);
      expect(first.config.name).toBe('acme-mobility');
      expect(first.configPath).toBe(path.join(dir, KINETIK_CONFIG_FILENAME));
    }

    const second = runInitCommand({ cwd: dir, name: 'other-name' });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.code).toBe('CONFIG_EXISTS');
    }

    const third = runInitCommand({ cwd: dir, name: 'other-name', force: true });
    expect(third.ok).toBe(true);
    if (third.ok) {
      expect(third.overwritten).toBe(true);
      expect(third.config.name).toBe('other-name');
    }

    const loaded = loadKinetikConfig(dir);
    expect(loaded.config.name).toBe('other-name');
    expect(KinetikConfigSchema.safeParse(loaded.config).success).toBe(true);

    const disk = JSON.parse(readFileSync(loaded.configPath, 'utf8')) as { namespace: string };
    expect(disk.namespace).toBe('@other-name');
  });

  it('infers namespace from package.json scope/name and falls back to @<name> without package.json', () => {
    const scopedDir = makeTempDir();
    writeFileSync(
      path.join(scopedDir, 'package.json'),
      JSON.stringify({ name: '@metroride/monorepo', private: true }),
    );
    const scopedInit = runInitCommand({ cwd: scopedDir, name: 'metroride-app' });
    expect(scopedInit.ok).toBe(true);
    if (scopedInit.ok) {
      expect(scopedInit.config.namespace).toBe('@metroride');
    }

    const unscopedDir = makeTempDir();
    writeFileSync(
      path.join(unscopedDir, 'package.json'),
      JSON.stringify({ name: 'cityhopper', private: true }),
    );
    const unscopedInit = runInitCommand({ cwd: unscopedDir, name: 'other-app' });
    expect(unscopedInit.ok).toBe(true);
    if (unscopedInit.ok) {
      expect(unscopedInit.config.namespace).toBe('@cityhopper');
    }

    const noPkgDir = makeTempDir();
    const noPkgInit = runInitCommand({ cwd: noPkgDir, name: 'acme-rides' });
    expect(noPkgInit.ok).toBe(true);
    if (noPkgInit.ok) {
      expect(noPkgInit.config.namespace).toBe('@acme-rides');
    }

    const malformedPkgDir = makeTempDir();
    writeFileSync(path.join(malformedPkgDir, 'package.json'), '{not-valid-json');
    const malformedInit = runInitCommand({ cwd: malformedPkgDir, name: 'fallback-app' });
    expect(malformedInit.ok).toBe(true);
    if (malformedInit.ok) {
      expect(malformedInit.config.namespace).toBe('@fallback-app');
    }
  });

  it('loads and validates the monorepo root kinetik.config.json', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const loaded = loadKinetikConfig(repoRoot);
    expect(loaded.config.name).toBe('kinetik');
    expect(loaded.config.targets.web).toBe('apps/web');
    expect(loaded.config.targets.desktop).toBe('apps/studio-app');
    expect(loaded.config.targets.mobile).toEqual(['apps/customer-app', 'apps/operator-app']);
    expect(loaded.config.shared.tokens).toBe('packages/tokens');

    const jsonSchema = getKinetikConfigJsonSchema();
    expect(jsonSchema.$schema).toBe('http://json-schema.org/draft-07/schema#');

    const publishedSchemaPath = path.join(
      repoRoot,
      'apps/web/public/schemas/kinetik.config.v1.json',
    );
    const publishedSchema = JSON.parse(readFileSync(publishedSchemaPath, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(publishedSchema).toEqual(jsonSchema);
  });
});
