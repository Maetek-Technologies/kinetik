import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const KINETIK_CONFIG_FILENAME = 'kinetik.config.json';
export const KINETIK_CONFIG_SCHEMA_URL = 'https://kinetik.build/schemas/kinetik.config.v1.json';

export const KinetikConfigSchema = z.object({
  $schema: z.string().url().optional(),
  name: z.string().min(1),
  namespace: z.string().min(1).default('@maetek/kinetik'),
  targets: z
    .object({
      web: z.string().min(1).optional(),
      desktop: z.string().min(1).optional(),
      mobile: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    })
    .default({}),
  shared: z
    .object({
      core: z.string().min(1).optional(),
      tokens: z.string().min(1).optional(),
      ui: z.string().min(1).optional(),
    })
    .default({}),
  domain: z
    .object({
      productsDir: z.string().min(1).default('config/products'),
      ruleSetsDir: z.string().min(1).default('config/rulesets'),
      workflowsDir: z.string().min(1).default('config/workflows'),
      screensDir: z.string().min(1).default('config/screens'),
    })
    .default({
      productsDir: 'config/products',
      ruleSetsDir: 'config/rulesets',
      workflowsDir: 'config/workflows',
      screensDir: 'config/screens',
    }),
});

export type KinetikConfig = z.infer<typeof KinetikConfigSchema>;

/** Infers a workspace namespace from `package.json` (scope or package name), falling back to `@<name>`. */
export function detectPackageNamespace(cwd: string, resolvedName: string): string {
  const pkgPath = path.join(path.resolve(cwd), 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: unknown };
      if (typeof parsed.name === 'string') {
        const pkgName = parsed.name.trim();
        if (pkgName.startsWith('@')) {
          const slashIdx = pkgName.indexOf('/');
          if (slashIdx > 1) {
            return pkgName.slice(0, slashIdx);
          }
          if (slashIdx === -1 && pkgName.length > 1) {
            return pkgName;
          }
        } else if (pkgName.length > 0) {
          return `@${pkgName}`;
        }
      }
    } catch {
      // Malformed or unreadable package.json falls back to resolved workspace name.
    }
  }
  return resolvedName.startsWith('@') ? resolvedName : `@${resolvedName}`;
}

/** Inspects a workspace directory and builds a default `kinetik.config.json` manifest. */
export function detectWorkspaceConfig(cwd: string, name?: string): KinetikConfig {
  const resolvedName = name?.trim() || path.basename(path.resolve(cwd)) || 'kinetik-app';

  const targets: KinetikConfig['targets'] = {};
  if (existsSync(path.join(cwd, 'apps/web'))) {
    targets.web = 'apps/web';
  }
  if (existsSync(path.join(cwd, 'apps/studio-app'))) {
    targets.desktop = 'apps/studio-app';
  }
  const mobileDirs: string[] = [];
  if (existsSync(path.join(cwd, 'apps/customer-app'))) {
    mobileDirs.push('apps/customer-app');
  }
  if (existsSync(path.join(cwd, 'apps/operator-app'))) {
    mobileDirs.push('apps/operator-app');
  }
  if (mobileDirs.length === 1 && mobileDirs[0]) {
    targets.mobile = mobileDirs[0];
  } else if (mobileDirs.length > 1) {
    targets.mobile = mobileDirs;
  }

  const shared: KinetikConfig['shared'] = {};
  if (existsSync(path.join(cwd, 'packages/core'))) {
    shared.core = 'packages/core';
  }
  if (existsSync(path.join(cwd, 'packages/tokens'))) {
    shared.tokens = 'packages/tokens';
  }
  if (existsSync(path.join(cwd, 'packages/ui'))) {
    shared.ui = 'packages/ui';
  }

  return {
    $schema: KINETIK_CONFIG_SCHEMA_URL,
    name: resolvedName,
    namespace: detectPackageNamespace(cwd, resolvedName),
    targets,
    shared,
    domain: {
      productsDir: 'config/products',
      ruleSetsDir: 'config/rulesets',
      workflowsDir: 'config/workflows',
      screensDir: 'config/screens',
    },
  };
}

export interface LoadConfigResult {
  configPath: string;
  config: KinetikConfig;
}

/** Reads and validates `kinetik.config.json` from the given workspace directory. */
export function loadKinetikConfig(cwd: string, configPath?: string): LoadConfigResult {
  const resolvedPath = configPath
    ? path.resolve(cwd, configPath)
    : path.join(path.resolve(cwd), KINETIK_CONFIG_FILENAME);

  const rawText = readFileSync(resolvedPath, 'utf8');
  const parsedJson = JSON.parse(rawText) as unknown;
  const config = KinetikConfigSchema.parse(parsedJson);
  return { configPath: resolvedPath, config };
}

/** Returns the Draft-07 JSON Schema for `kinetik.config.json`. */
export function getKinetikConfigJsonSchema(): Record<string, unknown> {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: KINETIK_CONFIG_SCHEMA_URL,
    title: 'Kinetik Workspace Configuration',
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      $schema: { type: 'string', format: 'uri' },
      name: { type: 'string', minLength: 1 },
      namespace: { type: 'string', minLength: 1, default: '@maetek/kinetik' },
      targets: {
        type: 'object',
        additionalProperties: false,
        properties: {
          web: { type: 'string', minLength: 1 },
          desktop: { type: 'string', minLength: 1 },
          mobile: {
            oneOf: [
              { type: 'string', minLength: 1 },
              { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
            ],
          },
        },
      },
      shared: {
        type: 'object',
        additionalProperties: false,
        properties: {
          core: { type: 'string', minLength: 1 },
          tokens: { type: 'string', minLength: 1 },
          ui: { type: 'string', minLength: 1 },
        },
      },
      domain: {
        type: 'object',
        additionalProperties: false,
        properties: {
          productsDir: { type: 'string', minLength: 1, default: 'config/products' },
          ruleSetsDir: { type: 'string', minLength: 1, default: 'config/rulesets' },
          workflowsDir: { type: 'string', minLength: 1, default: 'config/workflows' },
          screensDir: { type: 'string', minLength: 1, default: 'config/screens' },
        },
      },
    },
  };
}
