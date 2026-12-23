import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { safeValidateScreenArchetype } from '@maetek/kinetik-ui/archetypes';
import { afterEach, describe, expect, it } from 'vitest';
import { runGenerateScreenCommand, runTokensBuildCommand } from '../src';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kinetik-cli-gen-'));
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

describe('tokens build & generate screen', () => {
  it('emits CSS, JSON, TS, SwiftUI, Compose, and SVG brand assets', () => {
    const dir = makeTempDir();
    const result = runTokensBuildCommand({ cwd: dir, outDir: 'out/tokens' });

    expect(result.ok).toBe(true);
    expect(result.files.map((item) => item.format)).toContain('css');
    expect(result.files.map((item) => item.format)).toContain('json');
    expect(result.files.map((item) => item.format)).toContain('ts');
    expect(result.files.map((item) => item.format)).toContain('swiftui');
    expect(result.files.map((item) => item.format)).toContain('compose');
    expect(result.files.filter((item) => item.format === 'svg')).toHaveLength(5);

    const css = readFileSync(path.join(dir, 'out/tokens/tokens.css'), 'utf8');
    expect(css).toContain('[data-kinetik-target="mobile"]');
    expect(css).toContain('[data-kinetik-theme="dark"]');

    const swift = readFileSync(path.join(dir, 'out/tokens/KinetikTokens.swift'), 'utf8');
    expect(swift).toContain('public enum KinetikTokens');

    const kt = readFileSync(path.join(dir, 'out/tokens/KinetikTokens.kt'), 'utf8');
    expect(kt).toContain('object KinetikTokens');

    expect(existsSync(path.join(dir, 'out/tokens/brand/kinetik-agent.svg'))).toBe(true);
  });

  it('scaffolds shared logic, React components, and valid layout archetypes for all targets', () => {
    const dir = makeTempDir();
    const result = runGenerateScreenCommand({
      cwd: dir,
      name: 'trip_history',
      targets: ['web', 'desktop', 'mobile'],
      outDir: 'src/generated',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.screenId).toBe('trip-history');
    expect(result.componentName).toBe('TripHistory');
    expect(result.files).toHaveLength(7); // 1 shared + 3 components + 3 archetypes

    for (const file of result.files.filter((item) => item.kind === 'archetype')) {
      const json = JSON.parse(readFileSync(file.path, 'utf8')) as unknown;
      const check = safeValidateScreenArchetype(json);
      expect(check.valid, `${file.path} should satisfy archetype`).toBe(true);
    }

    const mobileTsx = readFileSync(
      path.join(dir, 'src/generated/mobile/TripHistoryScreen.tsx'),
      'utf8',
    );
    expect(mobileTsx).toContain('Kinetik.TargetProvider target="mobile"');
    expect(mobileTsx).toContain('swipeActions=');

    const refused = runGenerateScreenCommand({
      cwd: dir,
      name: 'trip_history',
      targets: ['web'],
      outDir: 'src/generated',
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('FILE_EXISTS');
    }
  });
});
