import {
  type KinetikClient,
  KinetikClientError,
  type SaveDefinitionRequestOptions,
  createKinetikClient,
} from '@maetek/kinetik-client';
import {
  type CheckoutWorkflow,
  type Product,
  type RuleSet,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { DEMO_TOKENS } from '@maetek/kinetik-example-rideshare';
import { KinetikTargetProvider } from '@maetek/kinetik-ui';
import { useEffect, useState } from 'react';
import { MobileSimulator } from './components/MobileSimulator';
import { ProductBuilder } from './components/ProductBuilder';
import { RuleSandbox } from './components/RuleSandbox';
import { TemplatePickerBar } from './components/TemplatePickerBar';
import { UseInMyAppDrawer } from './components/UseInMyAppDrawer';
import { WorkflowEditor } from './components/WorkflowEditor';
import {
  STUDIO_TEMPLATES,
  type StudioTemplate,
  type StudioTemplateId,
  cloneTemplateWorkspace,
  getStudioTemplate,
} from './data/templates';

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
  templateId: StudioTemplateId | null;
}

function defaultWorkspace(): StudioWorkspace {
  const rideshare = STUDIO_TEMPLATES[0] as StudioTemplate;
  return {
    ...cloneTemplateWorkspace(rideshare),
    templateId: rideshare.id,
  };
}

function validateWorkspaceBundle(
  raw: unknown,
  templateId: StudioTemplateId | null = null,
): StudioWorkspace {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Workspace JSON must be an object containing product, ruleSet, and workflow.');
  }
  const bundle = raw as Partial<StudioWorkspace>;
  return {
    product: validateProduct(bundle.product),
    ruleSet: validateRuleSet(bundle.ruleSet),
    workflow: validateWorkflow(bundle.workflow),
    templateId,
  };
}

function encodeShareState(
  workspace: Pick<StudioWorkspace, 'product' | 'ruleSet' | 'workflow'>,
): string {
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
    return validateWorkspaceBundle(parsed, null);
  } catch {
    return null;
  }
}

function loadInitialWorkspace(): StudioWorkspace {
  // 1. Share link hash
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

  // 2. ?template=<id> query parameter (used by "Open in Studio" links from docs)
  try {
    const search = globalThis.window?.location?.search ?? '';
    const templateParam = new URLSearchParams(search).get('template');
    const matchedTemplate = getStudioTemplate(templateParam);
    if (matchedTemplate) {
      return {
        ...cloneTemplateWorkspace(matchedTemplate),
        templateId: matchedTemplate.id,
      };
    }
  } catch {
    // Ignore invalid URL query params
  }

  // 3. Persisted localStorage workspace
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StudioWorkspace>;
        const tplId = getStudioTemplate(parsed.templateId ?? undefined)?.id ?? null;
        return validateWorkspaceBundle(parsed, tplId);
      }
    }
  } catch {
    // Ignore invalid saved state or restricted storage
  }

  return defaultWorkspace();
}

class PublishConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishConflictError';
  }
}

async function saveWithOptimisticConcurrency<T>(
  label: string,
  version: number,
  saveFn: (opts: SaveDefinitionRequestOptions) => Promise<T>,
  force: boolean,
): Promise<T> {
  if (force) {
    return saveFn({ allowAutoIncrement: true });
  }

  try {
    return await saveFn({ expectedVersion: version });
  } catch (err) {
    if (err instanceof KinetikClientError && err.code === 'VERSION_CONFLICT') {
      if (err.details?.currentVersion === null) {
        try {
          return await saveFn({ expectedVersion: null });
        } catch (retryErr) {
          if (retryErr instanceof KinetikClientError && retryErr.code === 'VERSION_CONFLICT') {
            throw new PublishConflictError(`${label}: ${retryErr.message}`);
          }
          throw retryErr;
        }
      }
      throw new PublishConflictError(`${label}: ${err.message}`);
    }
    throw err;
  }
}

export function App({ publishClient, initialTab = 'product' }: StudioAppProps) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [initial] = useState<StudioWorkspace>(() => loadInitialWorkspace());
  const [templateId, setTemplateId] = useState<StudioTemplateId | null>(initial.templateId);
  const [product, setProduct] = useState<Product>(initial.product);
  const [ruleSet, setRuleSet] = useState<RuleSet>(initial.ruleSet);
  const [workflow, setWorkflow] = useState<CheckoutWorkflow>(initial.workflow);

  const [targetUrl, setTargetUrl] = useState('http://localhost:4000');
  const [adminToken, setAdminToken] = useState<string>(DEMO_TOKENS.admin);
  const [showUseInApp, setShowUseInApp] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishConflict, setPublishConflict] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [reloading, setReloading] = useState(false);
  const isBusy = publishing || reloading;

  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          STUDIO_STORAGE_KEY,
          JSON.stringify({ product, ruleSet, workflow, templateId }),
        );
      }
    } catch {
      // Ignore storage quota or restricted environments
    }
  }, [product, ruleSet, workflow, templateId]);

  const handleSelectTemplate = (id: StudioTemplateId) => {
    const tpl = getStudioTemplate(id);
    if (!tpl) return;
    const next = cloneTemplateWorkspace(tpl);
    setTemplateId(tpl.id);
    setProduct(next.product);
    setRuleSet(next.ruleSet);
    setWorkflow(next.workflow);
    setPublishError(null);
    setPublishConflict(null);
    setPublishStatus(`Loaded ${tpl.name} template (${tpl.product.slug}).`);
    try {
      const basePath = globalThis.window?.location?.pathname ?? '/';
      globalThis.window?.history?.replaceState(null, '', `${basePath}?template=${tpl.id}`);
    } catch {
      // Ignore history errors in restricted environments
    }
  };

  const getClient = () =>
    publishClient ??
    createKinetikClient({
      baseUrl: targetUrl,
      tenantId: product.tenantId,
      getAuthToken: () => adminToken,
    });

  const publishWorkspace = async (force = false) => {
    setPublishing(true);
    setPublishStatus(null);
    setPublishError(null);
    setPublishConflict(null);
    try {
      const client = getClient();

      const savedProduct = await saveWithOptimisticConcurrency(
        'Product',
        product.version,
        (opts) => client.admin.upsertProduct(product, opts),
        force,
      );
      setProduct(savedProduct);

      const savedRuleSet = await saveWithOptimisticConcurrency(
        'RuleSet',
        ruleSet.version,
        (opts) => client.admin.upsertRuleSet(ruleSet, opts),
        force,
      );
      setRuleSet(savedRuleSet);

      const savedWorkflow = await saveWithOptimisticConcurrency(
        'Workflow',
        workflow.version,
        (opts) => client.admin.upsertWorkflow(workflow, opts),
        force,
      );
      setWorkflow(savedWorkflow);

      setPublishStatus(
        `Published ${savedProduct.slug}, ${savedRuleSet.id} (v${savedRuleSet.version}), and ${savedWorkflow.id} (v${savedWorkflow.version}) cleanly.`,
      );
    } catch (err) {
      if (err instanceof PublishConflictError) {
        setPublishConflict(err.message);
      } else if (err instanceof KinetikClientError && err.code === 'VERSION_CONFLICT') {
        setPublishConflict(err.message);
      } else {
        setPublishError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setPublishing(false);
    }
  };

  const handlePublish = () => publishWorkspace(false);

  const handleReloadFromServer = async () => {
    setReloading(true);
    setPublishStatus(null);
    setPublishError(null);
    try {
      const client = getClient();
      const [products, ruleSets, workflows] = await Promise.all([
        client.admin.listProducts(),
        client.admin.listRuleSets(),
        client.admin.listWorkflows(),
      ]);

      const remoteProduct =
        products.find((item) => item.id === product.id) ??
        products.find((item) => item.slug === product.slug);
      const remoteRuleSet = ruleSets.find((item) => item.id === ruleSet.id);
      const remoteWorkflow = workflows.find((item) => item.id === workflow.id);

      if (!remoteProduct && !remoteRuleSet && !remoteWorkflow) {
        setPublishConflict(null);
        setPublishError('No matching product, rule set, or workflow found on server.');
        return;
      }

      const nextProduct = remoteProduct ?? product;
      const nextRuleSet = remoteRuleSet ?? ruleSet;
      const nextWorkflow = remoteWorkflow ?? workflow;

      if (remoteProduct) setProduct(remoteProduct);
      if (remoteRuleSet) setRuleSet(remoteRuleSet);
      if (remoteWorkflow) setWorkflow(remoteWorkflow);

      setPublishConflict(null);
      setPublishStatus(
        `Reloaded latest from server: ${nextProduct.slug} (v${nextProduct.version}), ${nextRuleSet.id} (v${nextRuleSet.version}), and ${nextWorkflow.id} (v${nextWorkflow.version}).`,
      );
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setReloading(false);
    }
  };

  const handleImportJson = () => {
    setPublishError(null);
    setPublishConflict(null);
    setPublishStatus(null);
    try {
      const parsed = JSON.parse(importText) as unknown;
      const loaded = validateWorkspaceBundle(parsed, null);
      setTemplateId(null);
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
    setTemplateId(next.templateId);
    setProduct(next.product);
    setRuleSet(next.ruleSet);
    setWorkflow(next.workflow);
    setPublishError(null);
    setPublishConflict(null);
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
            <button type="button" onClick={() => setShowUseInApp((prev) => !prev)}>
              {showUseInApp ? 'Hide Code' : 'Use this in my app'}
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
              disabled={isBusy}
              onClick={() => void handlePublish()}
            >
              {publishing ? 'Publishing...' : 'Publish to Server'}
            </button>
          </div>
        </header>

        <main className="studio-main">
          <TemplatePickerBar
            activeTemplateId={templateId}
            onSelectTemplate={handleSelectTemplate}
            onJumpToTab={setTab}
          />

          {publishStatus ? (
            <p
              className="badge ok"
              data-testid="publish-status"
              style={{ marginBottom: '0.75rem' }}
            >
              {publishStatus}
            </p>
          ) : null}
          {publishConflict ? (
            <div
              className="conflict-banner"
              role="alert"
              data-testid="publish-conflict-banner"
              style={{ marginBottom: '0.75rem' }}
            >
              <div>
                <strong>Publish conflict:</strong> {publishConflict}
              </div>
              <div className="conflict-actions">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleReloadFromServer()}
                >
                  {reloading ? 'Reloading...' : 'Reload Latest from Server'}
                </button>
                <button
                  type="button"
                  className="danger-btn"
                  disabled={isBusy}
                  onClick={() => void publishWorkspace(true)}
                >
                  Force Publish Overwrite
                </button>
              </div>
            </div>
          ) : null}
          {publishError ? <p role="alert">{publishError}</p> : null}

          {showUseInApp ? (
            <UseInMyAppDrawer
              product={product}
              ruleSet={ruleSet}
              workflow={workflow}
              onClose={() => setShowUseInApp(false)}
            />
          ) : null}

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
        </main>
      </div>
    </KinetikTargetProvider>
  );
}
