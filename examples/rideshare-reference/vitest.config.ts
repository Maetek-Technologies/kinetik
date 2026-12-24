import { defineConfig } from 'vitest/config';
import { workspaceSourceAliases } from '../../vitest.aliases';

export default defineConfig({
  resolve: { alias: workspaceSourceAliases },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globals: false,
  },
});
