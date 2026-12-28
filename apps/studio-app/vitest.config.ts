import { defineConfig } from 'vitest/config';
import { workspaceSourceAliases } from '../../vitest.aliases';

export default defineConfig({
  resolve: { alias: workspaceSourceAliases },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 20_000,
  },
});
