import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { KINETIK_CONFIG_FILENAME, type KinetikConfig, detectWorkspaceConfig } from '../config';

export interface InitCommandOptions {
  cwd: string;
  name?: string;
  force?: boolean;
}

export interface InitCommandResult {
  ok: true;
  command: 'init';
  configPath: string;
  overwritten: boolean;
  config: KinetikConfig;
}

export interface InitCommandFailure {
  ok: false;
  command: 'init';
  error: {
    code: 'CONFIG_EXISTS';
    message: string;
    configPath: string;
  };
}

/** Writes a `kinetik.config.json` manifest detected from the target workspace directory. */
export function runInitCommand(
  options: InitCommandOptions,
): InitCommandResult | InitCommandFailure {
  const cwd = path.resolve(options.cwd);
  const configPath = path.join(cwd, KINETIK_CONFIG_FILENAME);
  const alreadyExists = existsSync(configPath);

  if (alreadyExists && !options.force) {
    return {
      ok: false,
      command: 'init',
      error: {
        code: 'CONFIG_EXISTS',
        message: `${KINETIK_CONFIG_FILENAME} already exists. Re-run with --force to overwrite.`,
        configPath,
      },
    };
  }

  const config = detectWorkspaceConfig(cwd, options.name);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  return {
    ok: true,
    command: 'init',
    configPath,
    overwritten: alreadyExists,
    config,
  };
}
