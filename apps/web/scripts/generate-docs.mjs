import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mermaid from 'mermaid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const WEB_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(WEB_ROOT, '../..');
const GUIDE_PATH = resolve(REPO_ROOT, 'docs/DEVELOPERS_GUIDE.md');
const OUT_TS_PATH = resolve(WEB_ROOT, 'src/data/generated-docs.ts');
const OUT_LLMS_PATH = resolve(WEB_ROOT, 'public/llms.txt');

export const DOC_GROUPS = [
  { id: 'quickstart', label: 'Quickstart' },
  { id: 'concepts', label: 'Concepts' },
  { id: 'tutorials', label: 'Tutorials' },
  { id: 'recipes', label: 'Recipes' },
  { id: 'reference', label: 'API Reference' },
];

const PAGE_SPECS = [
  // 1. Quickstart
  {
    slug: 'quickstart',
    group: 'quickstart',
    title: '5-Minute Quickstart',
    summary: 'Install the core packages, boot a local Node 22 server, and run a $25 checkout.',
    sources: [{ level: 2, match: '2. 5-Minute Quickstart' }],
  },
  // 2. Concepts
  {
    slug: 'concepts/architecture',
    group: 'concepts',
    title: 'Overview & Architecture',
    summary: 'How Kinetik separates products, rules, workflows, and pluggable adapters.',
    sources: [{ level: 2, match: '1. Overview & Architecture' }],
  },
  {
    slug: 'concepts/domain-modeling',
    group: 'concepts',
    title: 'Domain Modeling (@maetek/kinetik-core)',
    summary:
      'Product schemas, 4-phase deterministic pricing, state machines, and money/geo helpers.',
    sources: [{ level: 2, match: '3. Domain Modeling with `@maetek/kinetik-core`' }],
  },
  {
    slug: 'concepts/payment-safety',
    group: 'concepts',
    title: 'Transitions & Payment Safety',
    summary:
      'Trust model, read-only auditor role, CAS claims, pending journals, idempotency keys, and versions.',
    sources: [
      { level: 3, match: 'Trust Model' },
      { level: 3, match: 'Workflow & Ruleset Versions' },
      { level: 3, match: 'Resuming Interrupted Payments Safely' },
    ],
  },
  {
    slug: 'concepts/customers-and-auth',
    group: 'concepts',
    title: 'Customers & Multi-IdP Auth',
    summary:
      'Link Clerk, Auth0, Entra ID, Cognito, or custom OIDC tokens to one canonical customer.',
    sources: [{ level: 3, match: 'Customer Profiles & Multi-IdP Identity Linking' }],
  },
  // 3. Tutorials
  {
    slug: 'tutorials/backend-server',
    group: 'tutorials',
    title: 'Building a Backend Server',
    summary: 'Configure @maetek/kinetik-server, auth, inventory, 3-D Secure, and error envelopes.',
    sources: [
      { level: 3, match: 'Configuration Options' },
      { level: 3, match: 'Customer Authentication (3-D Secure)' },
      { level: 3, match: 'Inventory' },
      { level: 3, match: 'Response Envelopes & Error Mapping' },
    ],
  },
  {
    slug: 'tutorials/production-adapters',
    group: 'tutorials',
    title: 'Production & Custom Adapters',
    summary:
      'Swap in PostgreSQL + PostGIS, Stripe PaymentIntents, and Redis Pub/Sub (with optional Streams replay).',
    sources: [{ level: 2, match: '5. Production & Custom Adapters' }],
  },
  {
    slug: 'tutorials/frontend-and-tauri',
    group: 'tutorials',
    title: 'Frontend & Tauri v2 Clients',
    summary:
      'Build web, desktop, and mobile apps with client SDK, React hooks, UI, and offline queue.',
    sources: [{ level: 2, match: '6. Frontend & Tauri v2 Client Development' }],
  },
  {
    slug: 'tutorials/studio-and-demo',
    group: 'tutorials',
    title: 'Local Apps, Studio & Reference Demo',
    summary: 'Run MetroRide, Customer/Operator apps, Studio, and the local docs portal.',
    sources: [{ level: 2, match: '8. Local Apps, Studio & Reference Demo' }],
  },
  {
    slug: 'tutorials/agent-skills',
    group: 'tutorials',
    title: 'Agent Skills for App Developers',
    summary:
      'Ten skills that teach a coding agent to model, build, run, and debug apps on Kinetik.',
    sources: [{ level: 3, match: 'Agent Skills for App Developers' }],
  },
  // 4. Recipes
  {
    slug: 'recipes/surge-pricing',
    group: 'recipes',
    title: 'Surge Pricing',
    summary: 'Add peak-hour multipliers with deterministic rounding and rule-by-rule quote traces.',
    sources: [{ level: 3, match: 'Recipe: Surge Pricing' }],
  },
  {
    slug: 'recipes/deposits-and-holds',
    group: 'recipes',
    title: 'Deposits & Payment Holds',
    summary: 'Hold buffered pre-auth amounts, handle Stripe limits, and track shortfallMinor.',
    sources: [{ level: 3, match: 'Recipe: Deposits & Payment Holds' }],
  },
  {
    slug: 'recipes/cancellation-fees',
    group: 'recipes',
    title: 'Cancellation Fees',
    summary:
      'Release holds within the free grace window and charge cancellation or no-show fees via APPLY_CANCELLATION_POLICY (or CUSTOM effects).',
    sources: [{ level: 3, match: 'Recipe: Cancellation Fees' }],
  },
  {
    slug: 'recipes/3d-secure',
    group: 'recipes',
    title: '3-D Secure Authentication',
    summary: 'Resume SCA challenges via clientSecret, Stripe.js, webhooks, or safe abandonment.',
    sources: [{ level: 3, match: 'Recipe: 3-D Secure Authentication' }],
  },
  {
    slug: 'recipes/limited-stock',
    group: 'recipes',
    title: 'Limited Stock & Inventory Holds',
    summary: 'Reserve, commit, and release SKU quantities atomically to prevent overselling.',
    sources: [{ level: 3, match: 'Recipe: Limited Stock & Inventory Holds' }],
  },
  {
    slug: 'recipes/nextjs',
    group: 'recipes',
    title: 'Adding Kinetik to a Next.js App',
    summary:
      'Mount kinetik.fetch in an App Router route handler and consume quotes with React hooks.',
    sources: [{ level: 3, match: 'Recipe: Adding Kinetik to a Next.js App' }],
  },
  // 5. API Reference
  {
    slug: 'reference/rest-and-sse',
    group: 'reference',
    title: 'REST & SSE API Reference',
    summary:
      'HTTP routes, admin/operator SSE streams with Last-Event-ID replay, and idempotency semantics.',
    sources: [{ level: 3, match: 'REST & SSE Endpoint Reference' }],
  },
  {
    slug: 'reference/effects',
    group: 'reference',
    title: 'Built-in & Custom Effects',
    summary: 'Declarative workflow side effects executed atomically by the transition runner.',
    sources: [{ level: 3, match: 'Built-in & Custom Effect Execution' }],
  },
  {
    slug: 'reference/cli-and-mcp',
    group: 'reference',
    title: 'CLI & MCP Reference (@maetek/kinetik-cli)',
    summary:
      'Machine-readable --json CLI commands and 13 stdio MCP server tools (design-time + live read-only) for coding agents.',
    sources: [{ level: 3, match: 'Agent-First CLI & MCP (`@maetek/kinetik-cli`)' }],
  },
];

function slugifyHeading(text) {
  return text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseSections(markdown) {
  const lines = markdown.split(/\r?\n/);
  const h2Sections = new Map();
  const h3Sections = new Map();

  let inFence = false;
  let currentH2 = null;
  let currentH3 = null;

  const flushH3 = () => {
    if (currentH3) {
      h3Sections.set(currentH3.title, currentH3.lines.join('\n').trim());
      currentH3 = null;
    }
  };

  const flushH2 = () => {
    if (currentH2) {
      h2Sections.set(currentH2.title, currentH2.lines.join('\n').trim());
      currentH2 = null;
    }
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    }

    if (!inFence) {
      const h2Match = /^## (.+)$/.exec(line);
      if (h2Match) {
        flushH3();
        flushH2();
        currentH2 = { title: h2Match[1].trim(), lines: [] };
        continue;
      }

      const h3Match = /^### (.+)$/.exec(line);
      if (h3Match) {
        flushH3();
        currentH3 = { title: h3Match[1].trim(), lines: [] };
        if (currentH2) {
          currentH2.lines.push(line);
        }
        continue;
      }
    }

    if (currentH2) {
      currentH2.lines.push(line);
    }
    if (currentH3) {
      currentH3.lines.push(line);
    }
  }

  flushH3();
  flushH2();

  return { h2Sections, h3Sections };
}

function sanitizePublicMarkdown(raw) {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractHeadings(markdown) {
  const headings = [];
  const lines = markdown.split('\n');
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,3}) (.+)$/.exec(line);
    if (match) {
      const text = match[2].trim();
      headings.push({ level: match[1].length, text, id: slugifyHeading(text) });
    }
  }
  return headings;
}

/** Draws every mermaid block of a page as SVG, keyed by its source. Needs no browser. */
async function renderDiagrams(markdown, slug) {
  const diagrams = {};
  for (const [, source] of markdown.matchAll(/^```mermaid\n([\s\S]*?)\n```$/gm)) {
    const id = `diagram-${slugifyHeading(slug)}-${Object.keys(diagrams).length + 1}`;
    diagrams[source] = (await mermaid.render(id, source)).svg;
  }
  return diagrams;
}

export async function buildGeneratedArtifacts(guideMarkdown) {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
  const { h2Sections, h3Sections } = parseSections(guideMarkdown);

  const pages = PAGE_SPECS.map((spec) => {
    const chunks = spec.sources.map((src) => {
      const map = src.level === 2 ? h2Sections : h3Sections;
      const body = map.get(src.match);
      if (!body) {
        throw new Error(
          `generate-docs: Missing h${src.level} section "${src.match}" in docs/DEVELOPERS_GUIDE.md (needed for "${spec.slug}")`,
        );
      }
      if (spec.sources.length > 1) {
        return `### ${src.match}\n\n${body}`;
      }
      return body;
    });

    const markdown = sanitizePublicMarkdown(chunks.join('\n\n'));
    if (markdown.includes('maetek-vps-1')) {
      throw new Error(`generate-docs: Internal VPS hostname leaked into public doc "${spec.slug}"`);
    }

    return {
      slug: spec.slug,
      group: spec.group,
      title: spec.title,
      summary: spec.summary,
      headings: extractHeadings(markdown),
      markdown,
    };
  });
  for (const page of pages) {
    page.diagrams = await renderDiagrams(page.markdown, page.slug);
  }

  const tsLines = [
    '// Auto-generated from docs/DEVELOPERS_GUIDE.md by scripts/generate-docs.mjs.',
    '// Do not edit by hand — update docs/DEVELOPERS_GUIDE.md and run `pnpm --filter @maetek/kinetik-web generate:docs`.',
    '',
    "export type DocGroupId = 'quickstart' | 'concepts' | 'tutorials' | 'recipes' | 'reference';",
    '',
    'export interface DocGroup {',
    '  id: DocGroupId;',
    '  label: string;',
    '}',
    '',
    'export interface DocHeading {',
    '  level: number;',
    '  text: string;',
    '  id: string;',
    '}',
    '',
    'export interface DocPage {',
    '  slug: string;',
    '  group: DocGroupId;',
    '  title: string;',
    '  summary: string;',
    '  headings: DocHeading[];',
    '  markdown: string;',
    '  /** SVG of each mermaid block in `markdown`, keyed by its source. */',
    '  diagrams: Record<string, string>;',
    '}',
    '',
    `export const DEFAULT_DOC_SLUG = 'quickstart';`,
    '',
    `export const DOC_GROUPS: DocGroup[] = ${JSON.stringify(DOC_GROUPS, null, 2)};`,
    '',
    `export const DOC_PAGES: DocPage[] = ${JSON.stringify(pages, null, 2)};`,
    '',
    'export function getDocBySlug(slug: string): DocPage | undefined {',
    '  return DOC_PAGES.find((page) => page.slug === slug);',
    '}',
    '',
  ];

  const llmsLines = [
    '# Kinetik',
    '',
    '> An open-source MIT TypeScript framework that takes orders from first quote to final charge: quote by rules, hold the payment, do the work, charge the right amount.',
    '',
    '- Website: https://kinetik.build',
    '- Docs: https://docs.kinetik.build/docs/quickstart',
    '- Studio: https://studio.kinetik.build',
    '- Config JSON Schema: https://kinetik.build/schemas/kinetik.config.v1.json',
    '- Repository: https://github.com/Maetek-Technologies/kinetik',
    '',
    '## Install',
    '',
    '```bash',
    'pnpm add @maetek/kinetik-core @maetek/kinetik-server @maetek/kinetik-adapter-memory @maetek/kinetik-client @hono/node-server',
    '```',
    '',
  ];

  for (const group of DOC_GROUPS) {
    llmsLines.push(`## ${group.label}`, '');
    for (const page of pages.filter((p) => p.group === group.id)) {
      llmsLines.push(
        `- [${page.title}](https://docs.kinetik.build/docs/${page.slug}): ${page.summary}`,
      );
    }
    llmsLines.push('');
  }

  llmsLines.push(
    '## MCP Server',
    '',
    'Expose 13 MCP tools (tokens, UI taxonomy, layout archetype validators, in-process pricing/workflow simulation, replay, invariant checks, and 4 read-only live session/audit/reconciliation tools) over stdio JSON-RPC 2.0:',
    '',
    '```bash',
    'npx @maetek/kinetik-cli mcp [--api-url <url> --token <token>]',
    '```',
    '',
  );

  return {
    pages,
    generatedTs: tsLines.join('\n'),
    llmsTxt: llmsLines.join('\n'),
  };
}

async function main() {
  const isCheck = process.argv.includes('--check');
  const guideMarkdown = readFileSync(GUIDE_PATH, 'utf8');
  const { pages, generatedTs, llmsTxt } = await buildGeneratedArtifacts(guideMarkdown);

  if (isCheck) {
    const existingTs = readFileSync(OUT_TS_PATH, 'utf8');
    const existingLlms = readFileSync(OUT_LLMS_PATH, 'utf8');
    if (existingTs !== generatedTs || existingLlms !== llmsTxt) {
      console.error(
        'Generated docs or llms.txt are out of sync with docs/DEVELOPERS_GUIDE.md. Run `pnpm --filter @maetek/kinetik-web generate:docs`.',
      );
      process.exit(1);
    }
    console.log(`Docs up to date (${pages.length} pages + llms.txt).`);
    return;
  }

  mkdirSync(dirname(OUT_TS_PATH), { recursive: true });
  mkdirSync(dirname(OUT_LLMS_PATH), { recursive: true });
  writeFileSync(OUT_TS_PATH, generatedTs, 'utf8');
  writeFileSync(OUT_LLMS_PATH, llmsTxt, 'utf8');
  console.log(`Generated ${pages.length} doc pages -> ${OUT_TS_PATH}`);
  console.log(`Generated llms.txt -> ${OUT_LLMS_PATH}`);
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  await main();
}
