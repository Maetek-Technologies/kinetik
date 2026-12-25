import {
  BRAND_SUBMARKS,
  KINETIK_TARGETS,
  KINETIK_TARGET_PRESETS,
  type KinetikUiTarget,
} from '@maetek/kinetik-tokens';
import { Kinetik, KinetikTargetProvider, type KinetikTheme } from '@maetek/kinetik-ui';
import { useEffect, useState } from 'react';
import { DocsPortal } from './components/DocsPortal';
import { LivePlayground } from './components/LivePlayground';
import { PaymentSafetyDemo } from './components/PaymentSafetyDemo';
import { RideLifecycleWalkthrough } from './components/RideLifecycleWalkthrough';
import { DEFAULT_DOC_SLUG, getDocBySlug } from './data/generated-docs';

type View = 'overview' | 'playground' | 'docs';

const INSTALL_CMD =
  'pnpm add @maetek/kinetik-core @maetek/kinetik-server @maetek/kinetik-adapter-memory @maetek/kinetik-client @hono/node-server';
const FIRST_RUN_SNIPPET = `import { serve } from '@hono/node-server';
import { MemoryEventBusAdapter, MemoryPaymentAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { createKinetikServer } from '@maetek/kinetik-server';

// Zero accounts, zero Postgres, zero Stripe keys required for local testing.
const server = createKinetikServer({
  storage: new MemoryStorageAdapter(),
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  cors: true,
  auth: { verifyRequest: () => ({ userId: 'dev_1', role: 'admin', tenantId: 'demo' }) },
});

serve({ fetch: server.fetch, port: 4000 });`;

const MCP_CMD = 'npx @maetek/kinetik-cli mcp';
const MCP_SNIPPET = `{
  "mcpServers": {
    "kinetik": {
      "command": "npx",
      "args": ["@maetek/kinetik-cli", "mcp"]
    }
  }
}`;

interface PackageItem {
  name: string;
  desc: string;
}

const PACKAGE_GROUPS: Array<{ label: string; subtitle: string; items: PackageItem[] }> = [
  {
    label: 'Start Here',
    subtitle: 'Run a full quote → hold → capture flow locally with zero accounts.',
    items: [
      {
        name: '@maetek/kinetik-core',
        desc: 'Zero-IO schemas, pricing pipeline & workflow state machine.',
      },
      {
        name: '@maetek/kinetik-server',
        desc: 'Web-Standard Hono HTTP/SSE server, auditor role, operator caps, replayable streams & side-effect executor.',
      },
      {
        name: '@maetek/kinetik-adapter-memory',
        desc: 'In-memory storage, payment & event bus adapters with bounded Last-Event-ID replay.',
      },
      {
        name: '@maetek/kinetik-client',
        desc: 'Isomorphic fetch + SSE SDK with operator/admin streams, idle watchdog, estimates, cursor pagination & Tauri offline queue bridge.',
      },
    ],
  },
  {
    label: 'Production',
    subtitle: 'Swap in PostgreSQL, Stripe PaymentIntents, and Redis without changing domain rules.',
    items: [
      {
        name: '@maetek/kinetik-adapter-postgres',
        desc: 'Drizzle ORM + PostgreSQL, atomic operator locks, reporting aggregates & PostGIS SQL helpers.',
      },
      {
        name: '@maetek/kinetik-payment-stripe',
        desc: 'Stripe PaymentIntents holds, opt-in incremental auth & overcapture, shortfall capture, refunds, sanitized non-card errors & webhooks.',
      },
      {
        name: '@maetek/kinetik-eventbus-redis',
        desc: 'Distributed multi-instance SSE fan-out via Redis pub/sub with optional Redis Streams replay.',
      },
    ],
  },
  {
    label: 'UI & Tooling',
    subtitle: 'Shared hooks, adaptive primitives, W3C tokens, and CLI/MCP validators.',
    items: [
      {
        name: '@maetek/kinetik-react',
        desc: 'Headless hooks: useCustomer, useProduct, useQuote, useCheckoutSession, paginated useCheckoutSessions.',
      },
      {
        name: '@maetek/kinetik-ui',
        desc: 'Adaptive Kinetik.* primitives, commerce components, optional styles.css & layout archetypes.',
      },
      {
        name: '@maetek/kinetik-tokens',
        desc: 'W3C design tokens, brand sub-marks, CSS/SwiftUI/Compose/ANSI emitters.',
      },
      {
        name: '@maetek/kinetik-cli',
        desc: 'Scaffolding CLI, --json validator/simulator & 13-tool kinetik mcp server.',
      },
    ],
  },
];

const COMPARISON_ROWS = [
  {
    alternative: 'Stripe + Postgres (DIY)',
    betterFor: 'One fixed price, one hold, and one capture.',
    leftToYou: 'Pricing rules, traces, quote expiry, role-gated states, version pinning, SSE.',
  },
  {
    alternative: 'Medusa / Vendure / Shopify',
    betterFor: 'Standard stores with carts, promotions, and an admin UI.',
    leftToYou:
      'Dynamic metered quotes, rule traces, and multi-actor post-authorization adjustments.',
  },
  {
    alternative: 'Sharetribe / Fleetbase',
    betterFor: 'Hosted marketplaces, provider payouts, dispatch & route optimization.',
    leftToYou:
      'Embedding an MIT TypeScript library inside your own backend, schema, and Postgres DB.',
  },
  {
    alternative: 'Temporal / DBOS',
    betterFor: 'Unattended background workflows running for days or weeks.',
    leftToYou: 'Domain pricing, money rounding, quotes, role checks, and payment idempotency keys.',
  },
];

const UI_TARGETS: readonly KinetikUiTarget[] = ['web', 'desktop', 'mobile'];

export interface WebAppProps {
  initialView?: View;
  initialDocSlug?: string;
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

export function resolveInitialDocSlug(
  explicitSlug?: string,
  locationLike?: Pick<Location, 'hostname' | 'pathname'>,
): string {
  if (explicitSlug && getDocBySlug(explicitSlug)) {
    return explicitSlug;
  }
  const loc = locationLike ?? globalThis.window?.location;
  if (!loc) {
    return DEFAULT_DOC_SLUG;
  }
  const cleanPath = loc.pathname.replace(/\/+$/, '');
  const docsMatch = /^\/docs\/([a-z0-9/-]+)$/.exec(cleanPath);
  if (docsMatch?.[1] && getDocBySlug(docsMatch[1])) {
    return docsMatch[1];
  }
  if (loc.hostname === 'docs.kinetik.build') {
    const bareSlug = cleanPath.replace(/^\/+/, '');
    if (bareSlug && getDocBySlug(bareSlug)) {
      return bareSlug;
    }
  }
  return DEFAULT_DOC_SLUG;
}

function safePushPath(pathname: string): void {
  try {
    if (globalThis.window?.location && globalThis.window.location.pathname !== pathname) {
      globalThis.window.history?.pushState(null, '', pathname);
    }
  } catch {
    // Ignore history errors in restricted test environments
  }
}

export function App({ initialView, initialDocSlug }: WebAppProps) {
  const [view, setView] = useState<View>(() => resolveInitialView(initialView));
  const [docSlug, setDocSlug] = useState<string>(() => resolveInitialDocSlug(initialDocSlug));
  const [theme, setTheme] = useState<KinetikTheme>('dark');
  const [previewTarget, setPreviewTarget] = useState<KinetikUiTarget>('web');
  const [copied, setCopied] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);

  useEffect(() => {
    const onPopState = () => {
      setView(resolveInitialView());
      setDocSlug(resolveInitialDocSlug());
    };
    globalThis.window?.addEventListener('popstate', onPopState);
    return () => {
      globalThis.window?.removeEventListener('popstate', onPopState);
    };
  }, []);

  const navigateToView = (nextView: View) => {
    setView(nextView);
    if (nextView === 'docs') {
      safePushPath(`/docs/${docSlug}`);
    } else if (nextView === 'playground') {
      safePushPath('/playground');
    } else {
      safePushPath('/');
    }
  };

  const navigateToDoc = (slug: string) => {
    const validSlug = getDocBySlug(slug) ? slug : DEFAULT_DOC_SLUG;
    setDocSlug(validSlug);
    setView('docs');
    safePushPath(`/docs/${validSlug}`);
    try {
      globalThis.window?.scrollTo?.({ top: 0, behavior: 'smooth' });
    } catch {
      // Ignore scrollTo errors in JSDOM/restricted environments
    }
  };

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
              onClick={() => navigateToView('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              className={view === 'playground' ? 'active' : undefined}
              onClick={() => navigateToView('playground')}
            >
              Live Playground
            </button>
            <button
              type="button"
              className={view === 'docs' ? 'active' : undefined}
              onClick={() => navigateToView('docs')}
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
                <div className="hero-eyebrow">The order-to-fulfillment framework</div>
                <h1>Checkout for when the price isn&apos;t final yet.</h1>
                <p>
                  Quote by rules, hold the payment, do the work, charge the right amount. Kinetik is
                  an open-source TypeScript framework for rides, deliveries and bookings that runs
                  in your own app and Postgres.
                </p>
                <div className="install-bar">
                  <code data-testid="install-cmd">{INSTALL_CMD}</code>
                  <button type="button" onClick={() => void handleCopy(INSTALL_CMD, setCopied)}>
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="cta-row">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => navigateToView('playground')}
                  >
                    Try Live Playground
                  </button>
                  <button type="button" onClick={() => navigateToView('docs')}>
                    Read the Docs
                  </button>
                </div>

                <div className="panel hero-snippet" data-testid="first-run-snippet">
                  <div className="hero-snippet-head">
                    <span className="tag">First Run · Zero Accounts</span>
                    <span className="muted">Runs on Node 22 with memory adapters</span>
                  </div>
                  <pre>
                    <code>{FIRST_RUN_SNIPPET}</code>
                  </pre>
                </div>
              </section>

              <RideLifecycleWalkthrough />

              <PaymentSafetyDemo />

              <section className="section-block" data-testid="when-to-use">
                <div className="section-head">
                  <span className="tag">Fit Check</span>
                  <h2>When to Use Kinetik (and When Not To)</h2>
                  <p className="muted">
                    Pricing, workflow, and payments in one embeddable library — honest about where
                    other tools are a better choice.
                  </p>
                </div>

                <div className="panel fit-panel">
                  <h3>Kinetik fits well when:</h3>
                  <ul className="fit-list">
                    <li>
                      The price depends on rules like distance, time, zone, or tier, and you need a
                      rule-by-rule trace explaining every cent.
                    </li>
                    <li>
                      The final charge is known only after the work finishes, starting from a quote
                      and a pre-authorization hold.
                    </li>
                    <li>
                      Customers, operators, and your backend all act on the same order with strict
                      role gates and pinned rule versions.
                    </li>
                    <li>
                      You want this inside your own TypeScript server and PostgreSQL database.
                    </li>
                  </ul>
                </div>

                <div className="panel comparison-wrap">
                  <table className="comparison-table">
                    <thead>
                      <tr>
                        <th>Alternative</th>
                        <th>Choose it instead when you need…</th>
                        <th>What it leaves you to build</th>
                      </tr>
                    </thead>
                    <tbody>
                      {COMPARISON_ROWS.map((row) => (
                        <tr key={row.alternative}>
                          <td>
                            <strong>{row.alternative}</strong>
                          </td>
                          <td>{row.betterFor}</td>
                          <td className="muted">{row.leftToYou}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="muted comparison-footnote">
                    Note: Kinetik is pre-1.0. Time-slot reservations, declarative state timeouts,
                    and an opt-in <code>startSweeper()</code> recovery loop are built in; a hosted
                    operations console is outside the core library.
                  </p>
                </div>
              </section>

              <section className="section-block">
                <div className="section-head">
                  <span className="tag">Modular Architecture</span>
                  <h2>11 Publishable Packages</h2>
                  <p className="muted">
                    Install only the layers you need. Every package stays decoupled through core
                    contracts.
                  </p>
                </div>

                {PACKAGE_GROUPS.map((group) => (
                  <div className="package-group" key={group.label}>
                    <div className="package-group-head">
                      <h3>{group.label}</h3>
                      <span className="muted">{group.subtitle}</span>
                    </div>
                    <div className="grid">
                      {group.items.map((pkg) => (
                        <article className="panel" key={pkg.name}>
                          <h4>
                            <code>{pkg.name}</code>
                          </h4>
                          <p className="muted" style={{ marginBottom: 0 }}>
                            {pkg.desc}
                          </p>
                        </article>
                      ))}
                    </div>
                  </div>
                ))}
              </section>

              <section className="section-block">
                <div className="section-head">
                  <span className="tag">Multi-Platform &amp; Tooling</span>
                  <h2>Design Tokens, Adaptive Primitives &amp; CLI/MCP</h2>
                  <p className="muted">
                    Optional UI layers and local tooling so your app — or coding agent — can edit
                    rules, validate graphs, and simulate rides before anything goes live.
                  </p>
                </div>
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
                  <h3 style={{ margin: '0.35rem 0 0.35rem' }}>
                    Validate &amp; Simulate with Coding Agents
                  </h3>
                  <p className="muted" style={{ margin: '0 0 0.75rem' }}>
                    Help coding agents <em>build</em> and test checkouts locally: expose tokens, UI
                    taxonomy, archetype validators, and in-process pricing/workflow simulation over
                    stdio MCP or <code>--json</code> CLI commands.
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

              <section className="section-block">
                <h2>kinetik.build Ecosystem</h2>
                <div className="grid">
                  <article className="panel">
                    <span className="tag">studio.kinetik.build</span>
                    <h3>Kinetik Studio</h3>
                    <p className="muted">
                      Multi-product builder with version conflict checks, local Rule Sandbox,
                      Workflow Graph editor, and embedded mobile simulator.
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
            <DocsPortal activeSlug={docSlug} onSelectSlug={navigateToDoc} />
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
