import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Alias } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));

/**
 * Resolves workspace `@maetek/kinetik-*` JS/TS entries directly to source during Vitest runs
 * so single-package `pnpm --filter <pkg> test` never executes stale `dist/` artifacts.
 * Subpaths like `@maetek/kinetik-tokens/tokens.css` are left untouched via exact regex matches.
 */
export const workspaceSourceAliases: Alias[] = [
  {
    find: /^@maetek\/kinetik-ui\/archetypes$/,
    replacement: resolve(rootDir, 'packages/ui/src/archetypes.ts'),
  },
  {
    find: /^@maetek\/kinetik-core$/,
    replacement: resolve(rootDir, 'packages/core/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-adapter-memory$/,
    replacement: resolve(rootDir, 'packages/adapter-memory/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-adapter-postgres$/,
    replacement: resolve(rootDir, 'packages/adapter-postgres/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-payment-stripe$/,
    replacement: resolve(rootDir, 'packages/payment-stripe/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-eventbus-redis$/,
    replacement: resolve(rootDir, 'packages/eventbus-redis/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-server$/,
    replacement: resolve(rootDir, 'packages/server/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-client$/,
    replacement: resolve(rootDir, 'packages/client/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-react$/,
    replacement: resolve(rootDir, 'packages/react/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-ui$/,
    replacement: resolve(rootDir, 'packages/ui/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-tokens$/,
    replacement: resolve(rootDir, 'packages/tokens/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-cli$/,
    replacement: resolve(rootDir, 'packages/cli/src/index.ts'),
  },
  {
    find: /^@maetek\/kinetik-example-rideshare$/,
    replacement: resolve(rootDir, 'examples/rideshare-reference/src/index.ts'),
  },
];
