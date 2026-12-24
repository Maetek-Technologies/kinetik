import { readFileSync } from 'node:fs';

declare const __KINETIK_CLI_VERSION__: string | undefined;

function readPackageVersion(): string {
  if (typeof __KINETIK_CLI_VERSION__ === 'string' && __KINETIK_CLI_VERSION__.length > 0) {
    return __KINETIK_CLI_VERSION__;
  }
  const pkgPath = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
  return pkg.version ?? '0.0.0';
}

export const CLI_VERSION = readPackageVersion();
