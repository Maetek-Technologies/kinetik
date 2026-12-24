import { defineConfig } from 'vitest/config';
import { workspaceSourceAliases } from '../../vitest.aliases';

export default defineConfig({
  resolve: { alias: workspaceSourceAliases },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globals: false,
    // Each test starts PostgreSQL in-process (PGlite), which can take seconds on a busy CI runner.
    testTimeout: 30_000,
  },
});
