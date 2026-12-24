import { type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import {
  type CheckoutWorkflow,
  type Product,
  type RuleSet,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
} from '@maetek/kinetik-example-rideshare';
import { KinetikTargetProvider } from '@maetek/kinetik-ui';
import { useEffect, useState } from 'react';
import { MobileSimulator } from './components/MobileSimulator';
import { ProductBuilder } from './components/ProductBuilder';
import { RuleSandbox } from './components/RuleSandbox';
import { WorkflowEditor } from './components/WorkflowEditor';

export type StudioTab = 'product' | 'rules' | 'workflow' | 'simulator';

export interface StudioAppProps {
  publishClient?: KinetikClient;
  initialTab?: StudioTab;
}

export const STUDIO_STORAGE_KEY = 'kinetik_studio_workspace_v1';

interface StudioWorkspace {
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
}

function defaultWorkspace(): StudioWorkspace {
  return {
    product: { ...metrorideStandardProduct },
    ruleSet: { ...metrorideRuleSet },
    workflow: { ...metrorideWorkflow },
  };
}

function validateWorkspaceBundle(raw: unknown): StudioWorkspace {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Workspace JSON must be an object containing product, ruleSet, and workflow.');
  }
  const bundle = raw as Partial<StudioWorkspace>;
  return {
    product: validateProduct(bundle.product),
    ruleSet: validateRuleSet(bundle.ruleSet),
    workflow: validateWorkflow(bundle.workflow),
  };
}

function encodeShareState(workspace: StudioWorkspace): string {
  const bytes = new TextEncoder().encode(JSON.stringify(workspace));
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeShareState(encoded: string): StudioWorkspace | null {
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return validateWorkspaceBundle(parsed);
  } catch {
    return null;
  }
}

function loadInitialWorkspace(): StudioWorkspace {
  try {
    const hash = globalThis.window?.location?.hash ?? '';
    if (hash.startsWith('#state=')) {
      const shared = decodeShareState(hash.slice('#state='.length));
      if (shared) {
        return shared;
      }
    }
  } catch {
    // Ignore malformed share links
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
      if (raw) {
        return validateWorkspaceBundle(JSON.parse(raw));
      }
    }
  } catch {
    // Ignore invalid saved state or restricted storage
  }

  return defaultWorkspace();
}

export function App({ publishClient, initialTab = 'product' }: StudioAppProps) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [initial] = useState<StudioWorkspace>(() => loadInitialWorkspace());
  const [product, setProduct] = useState<Product>(initial.product);
  const [ruleSet, setRuleSet] = useState<RuleSet>(initial.ruleSet);
  const [workflow, setWorkflow] = useState<CheckoutWorkflow>(initial.workflow);

  const [targetUrl, setTargetUrl] = useState('http://localhost:4000');
  const [adminToken, setAdminToken] = useState<string>(DEMO_TOKENS.admin);
  const [showJson, setShowJson] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify({ product, ruleSet, workflow }));
      }
    } catch {
      // Ignore storage quota or restricted environments
    }
  }, [product, ruleSet, workflow]);

  const handlePublish = async () => {
    setPublishing(true);
    setPublishStatus(null);
    setPublishError(null);
    try {
      const client =
        publishClient ??
        createKinetikClient({
          baseUrl: targetUrl,
          tenantId: METRORIDE_TENANT_ID,
          getAuthToken: () => adminToken,
        });

      await client.admin.upsertProduct(product);
      await client.admin.upsertRuleSet(ruleSet);
      await client.admin.upsertWorkflow(workflow);
      setPublishStatus(`Published ${product.slug}, ${ruleSet.id}, and ${workflow.id} cleanly.`);
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  };

  const handleImportJson = () => {
    setPublishError(null);
    setPublishStatus(null);
    try {
      const parsed = JSON.parse(importText) as unknown;
      const loaded = validateWorkspaceBundle(parsed);
      setProduct(loaded.product);
      setRuleSet(loaded.ruleSet);
      setWorkflow(loaded.workflow);
      setShowImport(false);
      setImportText('');
      setPublishStatus(
        `Imported ${loaded.product.slug}, ${loaded.ruleSet.id}, and ${loaded.workflow.id}.`,
      );
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleShareLink = async () => {
    setPublishError(null);
    try {
      const encoded = encodeShareState({ product, ruleSet, workflow });
      const base =
        globalThis.window?.location?.href.split('#')[0] ?? 'https://studio.kinetik.build/';
      const shareUrl = `${base}#state=${encoded}`;
      globalThis.window?.history?.replaceState(null, '', `#state=${encoded}`);
      await navigator.clipboard?.writeText(shareUrl);
      setPublishStatus('Share link copied!');
    } catch {
      setPublishStatus('Share URL updated in address bar.');
    }
  };

  const handleResetWorkspace = () => {
    const next = defaultWorkspace();
    setProduct(next.product);
    setRuleSet(next.ruleSet);
    setWorkflow(next.workflow);
    setPublishError(null);
    setPublishStatus('Reset workspace to MetroRide defaults.');
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(STUDIO_STORAGE_KEY);
      }
      globalThis.window?.history?.replaceState(null, '', globalThis.window.location.pathname);
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <KinetikTargetProvider target="desktop" theme="light">
      <div className="studio-shell">
        <header className="topbar">
          <div className="brand">
            <img
              src="/logo-mark.png"
              alt="Kinetik logo"
              className="brand-logo"
              width={30}
              height={30}
            />
            <h1>
              Kinetik Studio <small>kinetik.build</small>
            </h1>
          </div>

          <nav className="tab-bar" aria-label="Studio workspace sections">
            <button
              type="button"
              className={tab === 'product' ? 'active' : undefined}
              onClick={() => setTab('product')}
            >
              Product Builder
            </button>
            <button
              type="button"
              className={tab === 'rules' ? 'active' : undefined}
              onClick={() => setTab('rules')}
            >
              Rule Sandbox
            </button>
            <button
              type="button"
              className={tab === 'workflow' ? 'active' : undefined}
              onClick={() => setTab('workflow')}
            >
              Workflow Graph
            </button>
            <button
              type="button"
              className={tab === 'simulator' ? 'active' : undefined}
              onClick={() => setTab('simulator')}
            >
              Mobile Simulator
            </button>
          </nav>

          <div className="publish-bar">
            <select
              aria-label="Target API Preset"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
            >
              <option value="http://localhost:4000">localhost:4000</option>
              <option value="https://api.kinetik.build">api.kinetik.build</option>
            </select>
            <input
              type="password"
              aria-label="Admin Bearer Token"
              placeholder="Admin token"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
            />
            <button type="button" onClick={() => setShowImport((prev) => !prev)}>
              {showImport ? 'Cancel Import' : 'Import JSON'}
            </button>
            <button type="button" onClick={() => setShowJson((prev) => !prev)}>
              {showJson ? 'Hide JSON' : 'Export JSON'}
            </button>
            <button type="button" onClick={() => void handleShareLink()}>
              Share Link
            </button>
            <button type="button" onClick={handleResetWorkspace}>
              Reset
            </button>
            <button
              type="button"
              className="primary"
              disabled={publishing}
              onClick={() => void handlePublish()}
            >
              {publishing ? 'Publishing...' : 'Publish to Server'}
            </button>
          </div>
        </header>

        <main className="studio-main">
          {publishStatus ? (
            <p className="badge ok" data-testid="publish-status">
              {publishStatus}
            </p>
          ) : null}
          {publishError ? <p role="alert">{publishError}</p> : null}

          {showImport ? (
            <section className="panel import-drawer" data-testid="import-drawer">
              <h3>Import Workspace JSON</h3>
              <textarea
                aria-label="Workspace JSON"
                rows={8}
                placeholder='{"product": {...}, "ruleSet": {...}, "workflow": {...}}'
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
              <div className="panel-header" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                <span className="muted">Validated with Zod before loading.</span>
                <button type="button" className="primary" onClick={handleImportJson}>
                  Load JSON
                </button>
              </div>
            </section>
          ) : null}

          {tab === 'product' ? <ProductBuilder product={product} onChange={setProduct} /> : null}
          {tab === 'rules' ? (
            <RuleSandbox product={product} ruleSet={ruleSet} onChange={setRuleSet} />
          ) : null}
          {tab === 'workflow' ? (
            <WorkflowEditor workflow={workflow} onChange={setWorkflow} />
          ) : null}
          {tab === 'simulator' ? (
            <MobileSimulator product={product} ruleSet={ruleSet} workflow={workflow} />
          ) : null}

          {showJson ? (
            <pre className="json-drawer" data-testid="export-json">
              {JSON.stringify({ product, ruleSet, workflow }, null, 2)}
            </pre>
          ) : null}
        </main>
      </div>
    </KinetikTargetProvider>
  );
}
