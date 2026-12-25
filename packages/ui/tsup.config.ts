import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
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
  async onSuccess() {
    const outDir = fileURLToPath(new URL('./dist', import.meta.url));
    const srcCss = fileURLToPath(new URL('./src/styles.css', import.meta.url));
    const distCss = fileURLToPath(new URL('./dist/styles.css', import.meta.url));
    await mkdir(outDir, { recursive: true });
    await copyFile(srcCss, distCss);
  },
});
