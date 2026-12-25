import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface ExtractedDocSnippet {
  index: number;
  lang: 'ts' | 'tsx';
  startLine: number;
  code: string;
}

function extractTypeScriptSnippets(markdown: string): ExtractedDocSnippet[] {
  const lines = markdown.split(/\r?\n/);
  const snippets: ExtractedDocSnippet[] = [];
  let inFence = false;
  let fenceLang = '';
  let startLine = 0;
  let buffer: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!inFence) {
      const openMatch = /^\s*```(\S*)\s*$/.exec(line);
      if (openMatch) {
        inFence = true;
        fenceLang = (openMatch[1] ?? '').trim().toLowerCase();
        startLine = i + 2;
        buffer = [];
      }
      continue;
    }

    if (/^\s*```\s*$/.test(line)) {
      if (fenceLang === 'ts' || fenceLang === 'tsx' || fenceLang === 'typescript') {
        snippets.push({
          index: snippets.length + 1,
          lang: fenceLang === 'tsx' ? 'tsx' : 'ts',
          startLine,
          code: buffer.join('\n'),
        });
      }
      inFence = false;
      fenceLang = '';
      buffer = [];
      continue;
    }

    buffer.push(line);
  }

  return snippets;
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kinetik-docs-snippets-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function formatSnippetModule(snippet: ExtractedDocSnippet): { body: string; lineOffset: number } {
  const trimmed = snippet.code.trim();
  // A bare `{ ... }` object literal at statement position parses as a block unless parenthesized.
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return {
      body: `(\n${snippet.code}\n);\nexport {};\n`,
      lineOffset: 1,
    };
  }
  return {
    body: `${snippet.code}\nexport {};\n`,
    lineOffset: 0,
  };
}

function buildExternalModuleDeclarations(): string {
  return `
declare module 'ioredis' {
  export default class Redis {
    constructor(url: string);
    publish(channel: string, message: string): Promise<number>;
    subscribe(channel: string): Promise<unknown>;
    unsubscribe(channel: string): Promise<unknown>;
    on(event: 'message', listener: (channel: string, message: string) => void): this;
    duplicate(): Redis;
  }
}

declare module '@stripe/stripe-js' {
  export interface StripeNextActionError {
    message: string;
  }
  export interface StripeInstance {
    handleNextAction(params: {
      clientSecret: string;
    }): Promise<{ error?: StripeNextActionError }>;
  }
  export function loadStripe(publishableKey: string): Promise<StripeInstance | null>;
}
`;
}

function buildAmbientDeclarations(): string {
  return `
import type { ComponentType, Dispatch, SetStateAction } from 'react';
import type {
  GeoPoint,
  Product,
} from '@maetek/kinetik-core';
import type {
  KinetikAuthConfig,
  createKinetikServer as CreateKinetikServerFn,
} from '@maetek/kinetik-server';
import type { CheckoutOrchestrator as CheckoutOrchestratorComponent } from '@maetek/kinetik-ui';

declare global {
  type StorageAdapter = import('@maetek/kinetik-core').StorageAdapter;
  type PaymentAdapter = import('@maetek/kinetik-core').PaymentAdapter;
  type EventBusAdapter = import('@maetek/kinetik-core').EventBusAdapter;
  type KinetikAuthContext = import('@maetek/kinetik-server').KinetikAuthContext;
  type CustomEffectHandler = import('@maetek/kinetik-server').CustomEffectHandler;
  type PricingContextResolver = import('@maetek/kinetik-server').PricingContextResolver;
  type SessionAuthorizationRequest = import('@maetek/kinetik-server').SessionAuthorizationRequest;
  type KinetikClient = import('@maetek/kinetik-client').KinetikClient;

  const storage: StorageAdapter;
  const payments: PaymentAdapter;
  const eventBus: EventBusAdapter;
  const auth: KinetikAuthConfig;
  const createKinetikServer: typeof CreateKinetikServerFn;
  const client: KinetikClient;
  const admin: KinetikClient;
  const CheckoutOrchestrator: typeof CheckoutOrchestratorComponent;
  function useState<T>(initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>];

  // Placeholder domain variables referenced in partial documentation snippets
  const rawDefinition: unknown;
  const product: Product;
  const sessionId: string;
  const paymentMethodId: string;
  const publishableKey: string;
  const redisUrl: string;
  const rawBody: string | Uint8Array;
  const signatureHeader: string;
  const pickup: GeoPoint;
  const driverPoint: GeoPoint;
  const polygon: GeoPoint[];
  const geofences: Record<string, GeoPoint[]>;
  const routing: {
    estimate(origin: unknown, destination: unknown): Promise<Record<string, unknown>>;
  };
  function cityHour(timestamp: string): number;
  const stripe: {
    handleNextAction(params: {
      clientSecret: string;
    }): Promise<{ error?: { message: string } }>;
  };
  function showError(message: string): void;
  const secureVault: {
    get(key: string): Promise<string | null>;
  };
  const MyCustomMap: ComponentType<{ telemetry: unknown }>;
}

export {};
`;
}

function typecheckSnippets(
  repoRoot: string,
  snippets: readonly ExtractedDocSnippet[],
  sourceLabel = 'docs/DEVELOPERS_GUIDE.md',
): { ok: true } | { ok: false; diagnostics: string } {
  const dir = makeTempDir();
  const fileMeta = new Map<string, { snippet: ExtractedDocSnippet; lineOffset: number }>();

  writeFileSync(path.join(dir, 'external-modules.d.ts'), buildExternalModuleDeclarations(), 'utf8');
  writeFileSync(path.join(dir, 'ambient.d.ts'), buildAmbientDeclarations(), 'utf8');

  for (const snippet of snippets) {
    const filename = `snippet-${String(snippet.index).padStart(2, '0')}.${snippet.lang}`;
    const formatted = formatSnippetModule(snippet);
    writeFileSync(path.join(dir, filename), formatted.body, 'utf8');
    fileMeta.set(filename, { snippet, lineOffset: formatted.lineOffset });
  }

  const tsconfig = {
    extends: path.join(repoRoot, 'tsconfig.base.json'),
    compilerOptions: {
      noEmit: true,
      lib: ['ES2022', 'DOM'],
      jsx: 'react-jsx',
      // Snippet typecheck focuses on API/signature soundness rather than verbatim import elision
      verbatimModuleSyntax: false,
      noUncheckedIndexedAccess: false,
      typeRoots: [path.join(repoRoot, 'packages/cli/node_modules/@types')],
      types: ['node'],
      baseUrl: dir,
      paths: {
        '@maetek/kinetik-core': [path.join(repoRoot, 'packages/core/src/index.ts')],
        '@maetek/kinetik-adapter-memory': [
          path.join(repoRoot, 'packages/adapter-memory/src/index.ts'),
        ],
        '@maetek/kinetik-adapter-postgres': [
          path.join(repoRoot, 'packages/adapter-postgres/src/index.ts'),
        ],
        '@maetek/kinetik-payment-stripe': [
          path.join(repoRoot, 'packages/payment-stripe/src/index.ts'),
        ],
        '@maetek/kinetik-eventbus-redis': [
          path.join(repoRoot, 'packages/eventbus-redis/src/index.ts'),
        ],
        '@maetek/kinetik-server': [path.join(repoRoot, 'packages/server/src/index.ts')],
        '@maetek/kinetik-client': [path.join(repoRoot, 'packages/client/src/index.ts')],
        '@maetek/kinetik-react': [path.join(repoRoot, 'packages/react/src/index.ts')],
        '@maetek/kinetik-tokens': [path.join(repoRoot, 'packages/tokens/src/index.ts')],
        '@maetek/kinetik-ui': [path.join(repoRoot, 'packages/ui/src/index.ts')],
        '@maetek/kinetik-ui/archetypes': [path.join(repoRoot, 'packages/ui/src/archetypes.ts')],
        '@maetek/kinetik-cli': [path.join(repoRoot, 'packages/cli/src/index.ts')],
        '@hono/node-server': [
          path.join(
            repoRoot,
            'examples/rideshare-reference/node_modules/@hono/node-server/dist/index.d.ts',
          ),
        ],
        'drizzle-orm/node-postgres': [
          path.join(
            repoRoot,
            'packages/adapter-postgres/node_modules/drizzle-orm/node-postgres/index.d.ts',
          ),
        ],
        react: [path.join(repoRoot, 'packages/ui/node_modules/@types/react/index.d.ts')],
        'react/jsx-runtime': [
          path.join(repoRoot, 'packages/ui/node_modules/@types/react/jsx-runtime.d.ts'),
        ],
        'react/jsx-dev-runtime': [
          path.join(repoRoot, 'packages/ui/node_modules/@types/react/jsx-dev-runtime.d.ts'),
        ],
      },
    },
    include: ['external-modules.d.ts', 'ambient.d.ts', 'snippet-*.ts', 'snippet-*.tsx'],
  };

  const tsconfigPath = path.join(dir, 'tsconfig.json');
  writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2), 'utf8');

  const tscBin = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

  try {
    execFileSync(process.execPath, [tscBin, '--noEmit', '--pretty', 'false', '-p', tsconfigPath], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true };
  } catch (error) {
    const execErr = error as { stdout?: string; stderr?: string; message?: string };
    const rawOutput = [execErr.stdout ?? '', execErr.stderr ?? ''].filter(Boolean).join('\n');
    const remapped = rawOutput
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const match = /(?:^|[\\/])(snippet-\d+\.tsx?)\((\d+),(\d+)\):\s*(.+)$/.exec(line);
        if (!match) {
          return line;
        }
        const filename = match[1] ?? '';
        const fileLine = Number(match[2]);
        const col = match[3];
        const msg = match[4];
        const meta = fileMeta.get(filename);
        if (!meta) {
          return line;
        }
        const guideLine = meta.snippet.startLine + Math.max(0, fileLine - 1 - meta.lineOffset);
        return `${sourceLabel}:${guideLine}:${col} (${filename}) — ${msg}`;
      })
      .join('\n');

    return {
      ok: false,
      diagnostics: remapped || execErr.message || 'tsc --noEmit failed',
    };
  }
}

describe('docs/DEVELOPERS_GUIDE.md TypeScript snippet gate', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const guidePath = path.join(repoRoot, 'docs/DEVELOPERS_GUIDE.md');

  it('typechecks every fenced ts/tsx code block in docs/DEVELOPERS_GUIDE.md with zero errors', () => {
    const markdown = readFileSync(guidePath, 'utf8');
    const snippets = extractTypeScriptSnippets(markdown);
    expect(snippets.length).toBeGreaterThanOrEqual(20);

    const result = typecheckSnippets(repoRoot, snippets);
    if (!result.ok) {
      throw new Error(
        `TypeScript errors in docs/DEVELOPERS_GUIDE.md snippets:\n${result.diagnostics}`,
      );
    }
    expect(result.ok).toBe(true);
  }, 30_000);

  it('fails when a snippet calls non-existent or mismatched KinetikClient / useQuote signatures', () => {
    const brokenSnippets: ExtractedDocSnippet[] = [
      {
        index: 1,
        lang: 'ts',
        startLine: 10,
        code: `
await client.dispatchEvent(sessionId, 'AUTHORIZE_PAYMENT', { paymentMethodId });
await client.abandonPendingPayment(sessionId);
`,
      },
      {
        index: 2,
        lang: 'tsx',
        startLine: 30,
        code: `
import { useQuote } from '@maetek/kinetik-react';
export function BadQuote() {
  const { quote } = useQuote({ productSlug: 'day-pass', quantity: 1 });
  return <pre>{JSON.stringify(quote)}</pre>;
}
`,
      },
    ];

    const result = typecheckSnippets(repoRoot, brokenSnippets, 'synthetic.md');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContain('abandonPendingPayment');
      expect(result.diagnostics).toContain('synthetic.md:11:');
      expect(result.diagnostics).toContain('synthetic.md:33:');
    }
  }, 30_000);
});
