import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/archetypes.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  target: 'es2022',
  outDir: 'dist',
});
