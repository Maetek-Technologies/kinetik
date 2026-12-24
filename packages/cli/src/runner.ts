import { type KinetikUiTarget, renderAnsiBadge } from '@maetek/kinetik-tokens';
import { runGenerateScreenCommand } from './commands/generate';
import { runInitCommand } from './commands/init';
import { runReconcileCommand } from './commands/reconcile';
import { runSimulateCommand } from './commands/simulate';
import {
  DEFAULT_TOKEN_TARGETS,
  type TokenEmitTarget,
  runTokensBuildCommand,
} from './commands/tokens';
import { type ValidationKind, runValidateCommand } from './commands/validate';
import { MCP_SERVER_VERSION, startMcpStdioServer } from './mcp';

export interface CliIo {
  cwd?: string;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  fetch?: typeof globalThis.fetch;
  startMcp?: () => Promise<void>;
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  'name',
  'out',
  'targets',
  'config',
  'file',
  'kind',
  'input',
  'url',
  'token',
  'tenant',
  'max-age-hours',
  'hold-warning-hours',
  'limit',
]);

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }

    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-v') {
      flags.version = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIndex = arg.indexOf('=');
      if (eqIndex !== -1) {
        const key = arg.slice(2, eqIndex);
        const value = arg.slice(eqIndex + 1);
        flags[key] = value;
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (VALUE_FLAGS.has(key) && next && !next.startsWith('-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

function parseUiTargets(raw: string | undefined): KinetikUiTarget[] | undefined {
  if (!raw) {
    return undefined;
  }
  const items = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const valid: KinetikUiTarget[] = [];
  for (const item of items) {
    if (item === 'web' || item === 'desktop' || item === 'mobile') {
      valid.push(item);
    } else {
      throw new Error(`Invalid UI target "${item}". Expected web, desktop, or mobile.`);
    }
  }
  return valid;
}

function parseTokenTargets(raw: string | undefined): TokenEmitTarget[] | undefined {
  if (!raw) {
    return undefined;
  }
  const allowed = new Set<string>(DEFAULT_TOKEN_TARGETS);
  const items = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const item of items) {
    if (!allowed.has(item)) {
      throw new Error(
        `Invalid token target "${item}". Expected one of: ${DEFAULT_TOKEN_TARGETS.join(', ')}.`,
      );
    }
  }
  return items as TokenEmitTarget[];
}

function formatHelp(): string {
  return [
    `${renderAnsiBadge('agent', 'Kinetik CLI')} v${MCP_SERVER_VERSION}`,
    '',
    'Usage:',
    '  kinetik init [--name <name>] [--force] [--json]',
    '  kinetik tokens build [--out <dir>] [--targets css,json,ts,swiftui,compose,svg] [--json]',
    '  kinetik generate screen <name> [--targets web,desktop,mobile] [--out <dir>] [--force] [--json]',
    '  kinetik validate [--config <path>] [--file <path> --kind config|product|ruleset|workflow|screen] [--json]',
    '  kinetik simulate --input <path> [--json]',
    '  kinetik reconcile --url <api> --token <admin> [--tenant <id>] [--dry-run] [--max-age-hours <n>] [--hold-warning-hours <n>] [--limit <n>] [--json]',
    '  kinetik mcp',
    '',
    'Global flags:',
    '  --json       Emit machine-readable JSON only to stdout',
    '  -h, --help   Show help',
    '  -v, --version Show version',
    '',
  ].join('\n');
}

function writeJson(stdout: (chunk: string) => void, payload: unknown): void {
  stdout(`${JSON.stringify(payload, null, 2)}\n`);
}

/** Executes the Kinetik CLI against injectable stdio and working directory handles. */
export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const stdout = io.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = io.stderr ?? ((chunk: string) => process.stderr.write(chunk));

  const { positionals, flags } = parseArgs(argv);
  const jsonMode = flags.json === true;

  if (flags.help || positionals.length === 0) {
    if (flags.version && !flags.help) {
      if (jsonMode) {
        writeJson(stdout, { name: '@maetek/kinetik-cli', version: MCP_SERVER_VERSION });
      } else {
        stdout(`${MCP_SERVER_VERSION}\n`);
      }
      return 0;
    }
    stdout(formatHelp());
    return 0;
  }

  if (flags.version) {
    if (jsonMode) {
      writeJson(stdout, { name: '@maetek/kinetik-cli', version: MCP_SERVER_VERSION });
    } else {
      stdout(`${MCP_SERVER_VERSION}\n`);
    }
    return 0;
  }

  const [command, subcommand, third] = positionals;

  try {
    if (command === 'init') {
      const result = runInitCommand({
        cwd,
        name: getStringFlag(flags, 'name'),
        force: flags.force === true,
      });
      if (jsonMode) {
        writeJson(stdout, result);
      } else if (result.ok) {
        stdout(`${renderAnsiBadge('agent', 'Initialized')} ${result.configPath}\n`);
      } else {
        stderr(`${result.error.message}\n`);
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'tokens' && subcommand === 'build') {
      const result = runTokensBuildCommand({
        cwd,
        outDir: getStringFlag(flags, 'out'),
        targets: parseTokenTargets(getStringFlag(flags, 'targets')),
      });
      if (jsonMode) {
        writeJson(stdout, result);
      } else {
        stdout(
          `${renderAnsiBadge('agent', 'Tokens built')}: ${result.files.length} files in ${result.outDir}\n`,
        );
      }
      return 0;
    }

    if (command === 'generate' && subcommand === 'screen') {
      const screenName = third ?? getStringFlag(flags, 'name');
      if (!screenName) {
        throw new Error('Missing screen name. Usage: kinetik generate screen <name>');
      }
      const result = runGenerateScreenCommand({
        cwd,
        name: screenName,
        targets: parseUiTargets(getStringFlag(flags, 'targets')),
        outDir: getStringFlag(flags, 'out'),
        force: flags.force === true,
      });
      if (jsonMode) {
        writeJson(stdout, result);
      } else if (result.ok) {
        stdout(
          `${renderAnsiBadge('agent', 'Generated screen')} ${result.screenId}: ${result.files.length} files\n`,
        );
      } else {
        stderr(`${result.error.message}\n`);
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'validate') {
      const file = getStringFlag(flags, 'file');
      const kindRaw = getStringFlag(flags, 'kind');
      if ((file && !kindRaw) || (!file && kindRaw)) {
        throw new Error('Flags --file and --kind must be provided together.');
      }
      const kind =
        kindRaw === 'config' ||
        kindRaw === 'product' ||
        kindRaw === 'ruleset' ||
        kindRaw === 'workflow' ||
        kindRaw === 'screen'
          ? (kindRaw as ValidationKind)
          : undefined;
      if (kindRaw && !kind) {
        throw new Error(
          `Invalid --kind "${kindRaw}". Expected config, product, ruleset, workflow, or screen.`,
        );
      }
      const result = runValidateCommand({
        cwd,
        configPath: getStringFlag(flags, 'config'),
        file,
        kind,
      });
      if (jsonMode) {
        writeJson(stdout, result);
      } else {
        stdout(
          `${renderAnsiBadge('agent', result.ok ? 'Valid' : 'Invalid')}: ${result.validCount}/${result.checkedFiles} passed\n`,
        );
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'simulate') {
      const inputPath = getStringFlag(flags, 'input') ?? subcommand;
      if (!inputPath) {
        throw new Error('Missing simulation input file. Usage: kinetik simulate --input <path>');
      }
      const result = runSimulateCommand({ cwd, inputPath });
      if (jsonMode) {
        writeJson(stdout, result);
      } else if (result.ok && result.quote) {
        stdout(
          `${renderAnsiBadge('agent', 'Simulated')} eligible=${result.quote.eligible} totalMinor=${result.quote.totalMinor}\n`,
        );
      } else {
        stderr(
          `${result.error?.message ?? result.workflowRun?.error?.message ?? 'Simulation failed'}\n`,
        );
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'reconcile') {
      const url = getStringFlag(flags, 'url');
      const token = getStringFlag(flags, 'token');
      if (!url || !token) {
        throw new Error(
          'Missing required flags. Usage: kinetik reconcile --url <api> --token <admin> [--dry-run] [--json]',
        );
      }
      const parsePosFlag = (key: string): number | undefined => {
        const raw = getStringFlag(flags, key);
        if (raw === undefined) {
          return undefined;
        }
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`Flag --${key} must be a positive finite number.`);
        }
        return n;
      };
      const result = await runReconcileCommand({
        url,
        token,
        tenantId: getStringFlag(flags, 'tenant'),
        dryRun: flags['dry-run'] === true,
        maxAutoResumeAgeHours: parsePosFlag('max-age-hours'),
        holdWarningHours: parsePosFlag('hold-warning-hours'),
        limit: parsePosFlag('limit'),
        fetch: io.fetch,
      });
      if (jsonMode) {
        writeJson(stdout, result);
      } else if (result.ok && result.report) {
        const s = result.report.summary;
        stdout(
          `${renderAnsiBadge('agent', result.report.dryRun ? 'Reconcile (dry-run)' : 'Reconcile')} pending=${s.scannedPendingCount} resumed=${s.resumedCount} manual=${s.manualInterventionCount} expiringHolds=${s.expiringHoldCount} shortfalls=${s.shortfallCount}\n`,
        );
      } else {
        stderr(`${result.error?.message ?? 'Reconciliation failed'}\n`);
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'mcp') {
      if (io.startMcp) {
        await io.startMcp();
      } else {
        await startMcpStdioServer();
      }
      return 0;
    }

    throw new Error(`Unknown command "${positionals.join(' ')}". Run "kinetik --help" for usage.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (jsonMode) {
      writeJson(stdout, { ok: false, error: { message } });
    } else {
      stderr(`${message}\n`);
    }
    return 1;
  }
}
