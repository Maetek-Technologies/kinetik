import {
  BRAND_SUBMARKS,
  KINETIK_TARGETS,
  KINETIK_TARGET_PRESETS,
  type KinetikUiTarget,
} from '@maetek/kinetik-tokens';
import { Kinetik, KinetikTargetProvider, type KinetikTheme } from '@maetek/kinetik-ui';
import { useMemo, useState } from 'react';
import { LivePlayground } from './components/LivePlayground';
import { DOC_SECTIONS } from './data/docs';

type View = 'overview' | 'playground' | 'docs';

const INSTALL_CMD =
  'pnpm add @maetek/kinetik-core @maetek/kinetik-server @maetek/kinetik-adapter-memory @maetek/kinetik-client @hono/node-server';
const MCP_CMD = 'npx @maetek/kinetik-cli mcp';
const MCP_SNIPPET = `{
  "mcpServers": {
    "kinetik": {
      "command": "npx",
      "args": ["@maetek/kinetik-cli", "mcp"]
    }
  }
}`;

const PACKAGES = [
  {
    name: '@maetek/kinetik-core',
    desc: 'Zero-IO schemas, pricing pipeline & workflow state machine.',
  },
  {
    name: '@maetek/kinetik-server',
    desc: 'Web-Standard Hono HTTP/SSE server & side-effect executor.',
  },
  { name: '@maetek/kinetik-client', desc: 'Isomorphic fetch + auto-reconnecting SSE SDK.' },
  {
    name: '@maetek/kinetik-adapter-memory',
    desc: 'In-memory storage, payment & event bus adapters.',
  },
  {
    name: '@maetek/kinetik-adapter-postgres',
    desc: 'Drizzle ORM + PostgreSQL & PostGIS SQL helpers.',
  },
  {
    name: '@maetek/kinetik-payment-stripe',
    desc: 'Stripe PaymentIntents holds, increments & refunds.',
  },
  {
    name: '@maetek/kinetik-eventbus-redis',
    desc: 'Distributed multi-instance SSE fan-out via Redis pub/sub.',
  },
  {
    name: '@maetek/kinetik-react',
    desc: 'Headless hooks: useCustomer, useProduct, useQuote, useCheckoutSession, useCheckoutSessions.',
  },
  {
    name: '@maetek/kinetik-ui',
    desc: 'Adaptive Kinetik.* primitives, commerce components & layout archetypes.',
  },
  {
    name: '@maetek/kinetik-tokens',
    desc: 'W3C design tokens, brand sub-marks, CSS/SwiftUI/Compose/ANSI emitters.',
  },
  {
    name: '@maetek/kinetik-cli',
    desc: 'Scaffolding CLI, --json validator/simulator & built-in kinetik mcp server.',
  },
];

const UI_TARGETS: readonly KinetikUiTarget[] = ['web', 'desktop', 'mobile'];

export interface WebAppProps {
  initialView?: View;
}

export function resolveInitialView(
  explicitView?: View,
  locationLike?: Pick<Location, 'hostname' | 'pathname'>,
): View {
  if (explicitView) {
    return explicitView;
  }
  const loc = locationLike ?? globalThis.window?.location;
  if (!loc) {
    return 'overview';
  }
  if (loc.hostname === 'docs.kinetik.build' || loc.pathname.startsWith('/docs')) {
    return 'docs';
  }
  if (loc.pathname.startsWith('/playground')) {
    return 'playground';
  }
  return 'overview';
}

export function App({ initialView }: WebAppProps) {
  const [view, setView] = useState<View>(() => resolveInitialView(initialView));
  const [theme, setTheme] = useState<KinetikTheme>('dark');
  const [previewTarget, setPreviewTarget] = useState<KinetikUiTarget>('web');
  const [copied, setCopied] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [docQuery, setDocQuery] = useState('');

  const filteredDocs = useMemo(() => {
    const q = docQuery.trim().toLowerCase();
    if (!q) {
      return DOC_SECTIONS;
    }
    return DOC_SECTIONS.filter(
      (section) =>
        section.title.toLowerCase().includes(q) ||
        section.category.toLowerCase().includes(q) ||
        section.summary.toLowerCase().includes(q) ||
        section.bullets.some((bullet) => bullet.toLowerCase().includes(q)) ||
        section.code.toLowerCase().includes(q),
    );
  }, [docQuery]);

  const handleCopy = async (text: string, onDone: (state: boolean) => void) => {
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    onDone(true);
  };

  const activePreset = KINETIK_TARGET_PRESETS[previewTarget];

  return (
    <KinetikTargetProvider target="web" theme={theme}>
      <div className="site-shell">
        <header className="nav">
          <div className="brand">
            <img
              src="/logo-mark.png"
              alt="Kinetik logo"
              className="brand-logo"
              width={28}
              height={28}
            />
            <div>
              Kinetik <span className="brand-domain">kinetik.build</span>
            </div>
          </div>
          <nav className="nav-links" aria-label="Primary navigation">
            <button
              type="button"
              className={view === 'overview' ? 'active' : undefined}
              onClick={() => setView('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              className={view === 'playground' ? 'active' : undefined}
              onClick={() => setView('playground')}
            >
              Live Playground
            </button>
            <button
              type="button"
              className={view === 'docs' ? 'active' : undefined}
              onClick={() => setView('docs')}
            >
              Docs
            </button>
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <a href="https://studio.kinetik.build" rel="noreferrer">
              Studio
            </a>
            <a href="https://github.com/Maetek-Technologies/kinetik" rel="noreferrer">
              GitHub
            </a>
          </nav>
        </header>

        <main className="main">
          {view === 'overview' ? (
            <>
              <section className="hero">
                <img
                  src="/logo-mark-256.png"
                  alt="Kinetik mark"
                  className="hero-logo"
                  width={84}
                  height={84}
                  data-testid="hero-logo"
                />
                <h1>Commerce in Motion.</h1>
                <p>
                  A modular, agent-first TypeScript &amp; Tauri v2 framework for dynamic pricing,
                  geofenced eligibility, adaptive multi-platform UI, and stateful checkout flows.
                </p>
                <div className="install-bar">
                  <code data-testid="install-cmd">{INSTALL_CMD}</code>
                  <button type="button" onClick={() => void handleCopy(INSTALL_CMD, setCopied)}>
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="cta-row">
                  <button type="button" className="primary" onClick={() => setView('playground')}>
                    Try Live Playground
                  </button>
                  <button type="button" onClick={() => setView('docs')}>
                    Read the Docs
                  </button>
                </div>
              </section>

              <section>
                <h2>11 Publishable Packages</h2>
                <div className="grid">
                  {PACKAGES.map((pkg) => (
                    <article className="panel" key={pkg.name}>
                      <h3>
                        <code>{pkg.name}</code>
                      </h3>
                      <p className="muted">{pkg.desc}</p>
                    </article>
                  ))}
                </div>
              </section>

              <section style={{ marginTop: '2.5rem' }}>
                <h2>Agent-First Platform Ecosystem</h2>
                <div className="grid submark-grid">
                  {KINETIK_TARGETS.map((targetId) => {
                    const mark = BRAND_SUBMARKS[targetId];
                    return (
                      <article className="panel" key={mark.id}>
                        <div className="submark-head">
                          <span
                            className="swatch"
                            style={{ backgroundColor: mark.hex }}
                            aria-hidden="true"
                          />
                          <h3>{mark.name}</h3>
                        </div>
                        <p className="muted" style={{ margin: '0.35rem 0 0.25rem' }}>
                          <code>{mark.hex}</code> · {mark.role}
                        </p>
                        <p className="muted" style={{ margin: 0 }}>
                          {mark.summary}
                        </p>
                      </article>
                    );
                  })}
                </div>

                <div className="panel adaptive-card" data-testid="adaptive-preview">
                  <div className="adaptive-header">
                    <div>
                      <span className="tag">@maetek/kinetik-ui</span>
                      <h3 style={{ margin: '0.35rem 0 0.2rem' }}>
                        Interactive Adaptive Primitive Preview
                      </h3>
                      <p className="muted" style={{ margin: 0 }}>
                        One component API adapting density, accent color, and touch ergonomics per
                        target.
                      </p>
                    </div>
                    <fieldset className="target-switch" aria-label="Preview target">
                      {UI_TARGETS.map((target) => (
                        <button
                          key={target}
                          type="button"
                          className={previewTarget === target ? 'active' : undefined}
                          onClick={() => setPreviewTarget(target)}
                        >
                          {target.charAt(0).toUpperCase() + target.slice(1)}
                        </button>
                      ))}
                    </fieldset>
                  </div>

                  <Kinetik.TargetProvider
                    target={previewTarget}
                    theme={theme}
                    className="adaptive-stage"
                  >
                    <p className="muted" style={{ margin: '0 0 0.75rem' }}>
                      Preset: <code>density={activePreset.density}</code> ·{' '}
                      <code>controlMinHeight={activePreset.controlMinHeight}</code> ·{' '}
                      <code>accent={activePreset.accentHex}</code>
                    </p>
                    <div className="adaptive-stage-row">
                      <Kinetik.Action
                        label={previewTarget === 'mobile' ? 'New Ride' : 'New Record'}
                        fab={previewTarget === 'mobile'}
                        shortcut="⌘K"
                        onClick={() => {}}
                      />
                    </div>
                    <div style={{ marginTop: '0.75rem' }}>
                      <Kinetik.StatusBanner
                        status={previewTarget === 'mobile' ? 'offline' : 'info'}
                        message={
                          previewTarget === 'mobile'
                            ? 'Offline queue active'
                            : previewTarget === 'desktop'
                              ? 'Studio synced locally'
                              : 'Connected to api.kinetik.build'
                        }
                        pendingQueueCount={previewTarget === 'mobile' ? 2 : undefined}
                      />
                    </div>
                  </Kinetik.TargetProvider>
                </div>

                <div className="panel mcp-card" data-testid="mcp-quickstart">
                  <span className="tag">@maetek/kinetik-cli · kinetik mcp</span>
                  <h3 style={{ margin: '0.35rem 0 0.35rem' }}>Build with AI Coding Agents</h3>
                  <p className="muted" style={{ margin: '0 0 0.75rem' }}>
                    Expose live tokens, UI taxonomy, layout archetype validators, and in-process
                    pricing/workflow simulation directly over stdio MCP or <code>--json</code> CLI
                    commands.
                  </p>
                  <div className="install-bar mcp-bar">
                    <code>{MCP_CMD}</code>
                    <button type="button" onClick={() => void handleCopy(MCP_CMD, setMcpCopied)}>
                      {mcpCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="mcp-pre">
                    <code>{MCP_SNIPPET}</code>
                  </pre>
                </div>
              </section>

              <section style={{ marginTop: '2.5rem' }}>
                <h2>kinetik.build Ecosystem</h2>
                <div className="grid">
                  <article className="panel">
                    <span className="tag">studio.kinetik.build</span>
                    <h3>Kinetik Studio</h3>
                    <p className="muted">
                      Visual Product Builder, local Rule Sandbox, Workflow Graph editor, and
                      embedded mobile simulator.
                    </p>
                  </article>
                  <article className="panel">
                    <span className="tag">api.kinetik.build</span>
                    <h3>MetroRide Demo API</h3>
                    <p className="muted">
                      Live PostgreSQL-backed reference server running 5-stage ride-share checkout,
                      surge rules, and SSE telemetry.
                    </p>
                  </article>
                  <article className="panel">
                    <span className="tag">build.kinetik.*</span>
                    <h3>Tauri v2 Apps</h3>
                    <p className="muted">
                      Cross-platform Customer and Operator apps with shared Rust offline command
                      queue.
                    </p>
                  </article>
                </div>
              </section>
            </>
          ) : null}

          {view === 'playground' ? <LivePlayground /> : null}

          {view === 'docs' ? (
            <section data-testid="docs-view">
              <div className="docs-header">
                <img
                  src="/logo-mark.png"
                  alt=""
                  aria-hidden="true"
                  className="docs-logo"
                  width={36}
                  height={36}
                />
                <div>
                  <h1>Kinetik Documentation</h1>
                  <p className="muted">
                    Reference guides for <code>@maetek/kinetik-*</code> packages, adapters, CLI/MCP,
                    and Tauri v2 apps.
                  </p>
                </div>
              </div>
              <div className="docs-toolbar">
                <input
                  type="search"
                  aria-label="Search documentation"
                  placeholder="Search docs (e.g. Stripe, MCP, tokens, Tauri)..."
                  value={docQuery}
                  onChange={(e) => setDocQuery(e.target.value)}
                />
              </div>
              {filteredDocs.map((doc) => (
                <article className="panel doc-card" key={doc.id}>
                  <span className="tag">{doc.category}</span>
                  <h2>{doc.title}</h2>
                  <p className="muted">{doc.summary}</p>
                  <ul>
                    {doc.bullets.map((bullet) => (
                      <li key={bullet}>{bullet}</li>
                    ))}
                  </ul>
                  <pre>
                    <code>{doc.code}</code>
                  </pre>
                </article>
              ))}
              {filteredDocs.length === 0 ? (
                <p className="muted">No documentation sections matched &ldquo;{docQuery}&rdquo;.</p>
              ) : null}
            </section>
          ) : null}
        </main>

        <footer className="footer">
          <img
            src="/logo-mark.png"
            alt=""
            aria-hidden="true"
            className="footer-logo"
            width={18}
            height={18}
          />
          <span>
            Kinetik · MIT License · <a href="https://kinetik.build">kinetik.build</a> ·{' '}
            <a href="https://github.com/Maetek-Technologies/kinetik">Maetek-Technologies/kinetik</a>
          </span>
        </footer>
      </div>
    </KinetikTargetProvider>
  );
}
