import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  target: 'es2022',
  outDir: 'dist',
  async onSuccess() {
    const distEntry = new URL('./dist/index.js', import.meta.url).href;
    const mod = (await import(distEntry)) as {
      emitCssVariables: () => string;
      emitW3cTokensJson: () => string;
    };
    const outDir = resolve(process.cwd(), 'dist');
    await Promise.all([
      writeFile(resolve(outDir, 'tokens.css'), mod.emitCssVariables(), 'utf8'),
      writeFile(resolve(outDir, 'tokens.json'), mod.emitW3cTokensJson(), 'utf8'),
    ]);
  },
});
