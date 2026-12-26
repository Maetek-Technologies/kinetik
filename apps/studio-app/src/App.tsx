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
import { type PublishConflictItem, detectPublishConflicts } from './utils/publish-diff';

export type StudioTab = 'product' | 'rules' | 'workflow' | 'simulator';

export interface StudioAppProps {
  publishClient?: KinetikClient;
  initialTab?: StudioTab;
}

export const STUDIO_STORAGE_KEY = 'kinetik_studio_workspace_v1';

interface StudioWorkspace {
  products: Product[];
  activeProductIndex: number;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
  templateId: StudioTemplateId | null;
}

function cloneProductVariant(source: Product, existingProducts: Product[]): Product {
  const existingIds = new Set(existingProducts.map((p) => p.id));
  const existingSlugs = new Set(existingProducts.map((p) => p.slug));
  let suffix = existingProducts.length + 1;
  while (
    existingIds.has(`${source.id}_copy_${suffix}`) ||
    existingSlugs.has(`${source.slug}-${suffix}`)
  ) {
    suffix += 1;
  }
  const cloned = JSON.parse(JSON.stringify(source)) as Product;
  return {
    ...cloned,
    id: `${source.id}_copy_${suffix}`,
    slug: `${source.slug}-${suffix}`,
    name: `${source.name} ${suffix}`,
    version: 1,
  };
}

function defaultWorkspace(): StudioWorkspace {
  const rideshare = STUDIO_TEMPLATES[0] as StudioTemplate;
  const cloned = cloneTemplateWorkspace(rideshare);
  return {
    products: [cloned.product],
    activeProductIndex: 0,
    ruleSet: cloned.ruleSet,
    workflow: cloned.workflow,
    templateId: rideshare.id,
  };
}

function validateWorkspaceBundle(
  raw: unknown,
  templateId: StudioTemplateId | null = null,
): StudioWorkspace {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(
      'Workspace JSON must be an object containing product (or products), ruleSet, and workflow.',
    );
  }
  const bundle = raw as {
    product?: unknown;
    products?: unknown;
    activeProductIndex?: unknown;
    ruleSet?: unknown;
    workflow?: unknown;
  };
  let products: Product[];
  if (bundle.products !== undefined) {
    if (!Array.isArray(bundle.products) || bundle.products.length === 0) {
      throw new Error('Workspace JSON "products" must be a non-empty array of valid products.');
    }
    products = bundle.products.map((item) => validateProduct(item));
  } else if (bundle.product !== undefined) {
    products = [validateProduct(bundle.product)];
  } else {
    throw new Error('Workspace JSON must contain "product" or a non-empty "products" array.');
  }

  const rawIndex = bundle.activeProductIndex;
  const activeProductIndex =
    typeof rawIndex === 'number' &&
    Number.isInteger(rawIndex) &&
    rawIndex >= 0 &&
    rawIndex < products.length
      ? rawIndex
      : 0;

  return {
    products,
    activeProductIndex,
    ruleSet: validateRuleSet(bundle.ruleSet),
    workflow: validateWorkflow(bundle.workflow),
    templateId,
  };
}

function encodeShareState(
  workspace: Pick<StudioWorkspace, 'products' | 'activeProductIndex' | 'ruleSet' | 'workflow'>,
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
      const cloned = cloneTemplateWorkspace(matchedTemplate);
      return {
        products: [cloned.product],
        activeProductIndex: 0,
        ruleSet: cloned.ruleSet,
        workflow: cloned.workflow,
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
  const [products, setProducts] = useState<Product[]>(initial.products);
  const [activeProductIndex, setActiveProductIndex] = useState<number>(initial.activeProductIndex);
  const [ruleSet, setRuleSet] = useState<RuleSet>(initial.ruleSet);
  const [workflow, setWorkflow] = useState<CheckoutWorkflow>(initial.workflow);

  const safeActiveIndex = activeProductIndex < products.length ? activeProductIndex : 0;
  const activeProduct = products[safeActiveIndex] as Product;

  const [targetUrl, setTargetUrl] = useState('http://localhost:4000');
  const [adminToken, setAdminToken] = useState<string>(DEMO_TOKENS.admin);
  const [showUseInApp, setShowUseInApp] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishConflict, setPublishConflict] = useState<string | null>(null);
  const [publishConflicts, setPublishConflicts] = useState<PublishConflictItem[]>([]);
  const [confirmAction, setConfirmAction] = useState<'discard' | 'force' | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [copyFallbackJson, setCopyFallbackJson] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [reloading, setReloading] = useState(false);
  const isBusy = publishing || reloading;

  const clearConflictState = () => {
    setPublishConflict(null);
    setPublishConflicts([]);
    setConfirmAction(null);
    setCopyStatus(null);
    setCopyFallbackJson(null);
  };

  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          STUDIO_STORAGE_KEY,
          JSON.stringify({
            products,
            activeProductIndex: safeActiveIndex,
            ruleSet,
            workflow,
            templateId,
          }),
        );
      }
    } catch {
      // Ignore storage quota or restricted environments
    }
  }, [products, safeActiveIndex, ruleSet, workflow, templateId]);

  const handleUpdateActiveProduct = (next: Product) => {
    setProducts((prev) => prev.map((item, idx) => (idx === safeActiveIndex ? next : item)));
  };

  const handleAddProduct = () => {
    const nextProduct = cloneProductVariant(activeProduct, products);
    setProducts((prev) => [...prev, nextProduct]);
    setActiveProductIndex(products.length);
    setPublishError(null);
    clearConflictState();
    setPublishStatus(`Added product ${nextProduct.slug}.`);
  };

  const handleRemoveProduct = (index: number) => {
    if (products.length <= 1) return;
    const removed = products[index];
    setProducts((prev) => prev.filter((_, idx) => idx !== index));
    setActiveProductIndex((prev) => {
      if (index < prev) return prev - 1;
      if (index === prev) return Math.max(0, prev - 1);
      return prev;
    });
    if (removed) {
      setPublishStatus(`Removed product ${removed.slug}.`);
    }
  };

  const handleSelectTemplate = (id: StudioTemplateId) => {
    const tpl = getStudioTemplate(id);
    if (!tpl) return;
    const next = cloneTemplateWorkspace(tpl);
    setTemplateId(tpl.id);
    setProducts([next.product]);
    setActiveProductIndex(0);
    setRuleSet(next.ruleSet);
    setWorkflow(next.workflow);
    setPublishError(null);
    clearConflictState();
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
      tenantId: activeProduct.tenantId,
      getAuthToken: () => adminToken,
    });

  const publishWorkspace = async (force = false) => {
    setPublishing(true);
    setPublishStatus(null);
    setPublishError(null);
    clearConflictState();
    const client = getClient();
    let savedProductsSnapshot = products;
    let savedRuleSetSnapshot = ruleSet;
    try {
      if (!force) {
        const [remoteProducts, remoteRuleSets, remoteWorkflows] = await Promise.all([
          client.admin.listProducts(),
          client.admin.listRuleSets(),
          client.admin.listWorkflows(),
        ]);
        const preflightConflicts = detectPublishConflicts(
          products,
          ruleSet,
          workflow,
          remoteProducts,
          remoteRuleSets,
          remoteWorkflows,
        );
        if (preflightConflicts.length > 0) {
          setPublishConflicts(preflightConflicts);
          setPublishConflict(
            `Version conflict detected on ${preflightConflicts
              .map((item) => `${item.label} (${item.id})`)
              .join(', ')}. No changes were published.`,
          );
          return;
        }
      }

      const nextProducts = [...products];
      for (let i = 0; i < products.length; i += 1) {
        const currentProduct = products[i] as Product;
        const label = products.length === 1 ? 'Product' : `Product (${currentProduct.slug})`;
        try {
          const savedProduct = await saveWithOptimisticConcurrency(
            label,
            currentProduct.version,
            (opts) => client.admin.upsertProduct(currentProduct, opts),
            force,
          );
          nextProducts[i] = savedProduct;
          savedProductsSnapshot = nextProducts;
        } catch (err) {
          if (i > 0) {
            setProducts(nextProducts);
          }
          throw err;
        }
      }
      setProducts(nextProducts);

      const savedRuleSet = await saveWithOptimisticConcurrency(
        'RuleSet',
        ruleSet.version,
        (opts) => client.admin.upsertRuleSet(ruleSet, opts),
        force,
      );
      savedRuleSetSnapshot = savedRuleSet;
      setRuleSet(savedRuleSet);

      const savedWorkflow = await saveWithOptimisticConcurrency(
        'Workflow',
        workflow.version,
        (opts) => client.admin.upsertWorkflow(workflow, opts),
        force,
      );
      setWorkflow(savedWorkflow);

      const productSummary = nextProducts.map((item) => item.slug).join(', ');
      setPublishStatus(
        `Published ${productSummary}, ${savedRuleSet.id} (v${savedRuleSet.version}), and ${savedWorkflow.id} (v${savedWorkflow.version}) cleanly.`,
      );
    } catch (err) {
      const isConflict =
        err instanceof PublishConflictError ||
        (err instanceof KinetikClientError && err.code === 'VERSION_CONFLICT');
      if (isConflict) {
        setConfirmAction(null);
        try {
          const [remoteProducts, remoteRuleSets, remoteWorkflows] = await Promise.all([
            client.admin.listProducts(),
            client.admin.listRuleSets(),
            client.admin.listWorkflows(),
          ]);
          const conflicts = detectPublishConflicts(
            savedProductsSnapshot,
            savedRuleSetSnapshot,
            workflow,
            remoteProducts,
            remoteRuleSets,
            remoteWorkflows,
          );
          setPublishConflicts(conflicts);
        } catch {
          setPublishConflicts([]);
        }
        setPublishConflict(err.message);
      } else {
        setPublishError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setPublishing(false);
    }
  };

  const handlePublish = () => publishWorkspace(false);

  const handleRebaseOntoLatest = () => {
    if (publishConflicts.length === 0) return;

    const productVersions = new Map<string, number>();
    let nextRuleSetVersion: number | null = null;
    let nextWorkflowVersion: number | null = null;
    const summaryParts: string[] = [];

    for (const conflict of publishConflicts) {
      if (conflict.kind === 'product') {
        productVersions.set(conflict.id, conflict.remoteVersion);
      } else if (conflict.kind === 'ruleSet') {
        nextRuleSetVersion = conflict.remoteVersion;
      } else if (conflict.kind === 'workflow') {
        nextWorkflowVersion = conflict.remoteVersion;
      }
      summaryParts.push(`${conflict.label} (${conflict.id} → v${conflict.remoteVersion})`);
    }

    if (productVersions.size > 0) {
      setProducts((prev) =>
        prev.map((item) => {
          const remoteVersion = productVersions.get(item.id);
          return remoteVersion !== undefined ? { ...item, version: remoteVersion } : item;
        }),
      );
    }
    if (nextRuleSetVersion !== null) {
      setRuleSet((prev) => ({ ...prev, version: nextRuleSetVersion }));
    }
    if (nextWorkflowVersion !== null) {
      setWorkflow((prev) => ({ ...prev, version: nextWorkflowVersion }));
    }

    clearConflictState();
    setPublishStatus(
      `Rebased local changes onto latest server versions: ${summaryParts.join(', ')}. Review and click Publish to Server.`,
    );
  };

  const handleCopyChangesJson = async () => {
    const json = JSON.stringify({ products, ruleSet, workflow }, null, 2);
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(json);
        setCopyFallbackJson(null);
        setCopyStatus('Copied local changes JSON to clipboard.');
        return;
      }
    } catch {
      // Fall through to inline copyable textarea fallback
    }
    setCopyFallbackJson(json);
    setCopyStatus('Clipboard unavailable — copy your changes JSON below.');
  };

  const handleReloadFromServer = async () => {
    setReloading(true);
    setPublishStatus(null);
    setPublishError(null);
    try {
      const client = getClient();
      const [remoteProducts, ruleSets, workflows] = await Promise.all([
        client.admin.listProducts(),
        client.admin.listRuleSets(),
        client.admin.listWorkflows(),
      ]);

      let matchedAnyProduct = false;
      const nextProducts = products.map((current) => {
        const match =
          remoteProducts.find((item) => item.id === current.id) ??
          remoteProducts.find((item) => item.slug === current.slug);
        if (match) {
          matchedAnyProduct = true;
          return match;
        }
        return current;
      });
      const remoteRuleSet = ruleSets.find((item) => item.id === ruleSet.id);
      const remoteWorkflow = workflows.find((item) => item.id === workflow.id);

      if (!matchedAnyProduct && !remoteRuleSet && !remoteWorkflow) {
        clearConflictState();
        setPublishError('No matching product, rule set, or workflow found on server.');
        return;
      }

      const nextRuleSet = remoteRuleSet ?? ruleSet;
      const nextWorkflow = remoteWorkflow ?? workflow;

      if (matchedAnyProduct) setProducts(nextProducts);
      if (remoteRuleSet) setRuleSet(remoteRuleSet);
      if (remoteWorkflow) setWorkflow(remoteWorkflow);

      clearConflictState();
      const productSummary = nextProducts
        .map((item) => `${item.slug} (v${item.version})`)
        .join(', ');
      setPublishStatus(
        `Reloaded latest from server: ${productSummary}, ${nextRuleSet.id} (v${nextRuleSet.version}), and ${nextWorkflow.id} (v${nextWorkflow.version}).`,
      );
    } catch (err) {
      setConfirmAction(null);
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setReloading(false);
    }
  };

  const handleImportJson = () => {
    setPublishError(null);
    clearConflictState();
    setPublishStatus(null);
    try {
      const parsed = JSON.parse(importText) as unknown;
      const loaded = validateWorkspaceBundle(parsed, null);
      setTemplateId(null);
      setProducts(loaded.products);
      setActiveProductIndex(loaded.activeProductIndex);
      setRuleSet(loaded.ruleSet);
      setWorkflow(loaded.workflow);
      setShowImport(false);
      setImportText('');
      const importedSummary = loaded.products.map((item) => item.slug).join(', ');
      setPublishStatus(
        `Imported ${importedSummary}, ${loaded.ruleSet.id}, and ${loaded.workflow.id}.`,
      );
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleShareLink = async () => {
    setPublishError(null);
    try {
      const encoded = encodeShareState({
        products,
        activeProductIndex: safeActiveIndex,
        ruleSet,
        workflow,
      });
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
    setProducts(next.products);
    setActiveProductIndex(next.activeProductIndex);
    setRuleSet(next.ruleSet);
    setWorkflow(next.workflow);
    setPublishError(null);
    clearConflictState();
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

          <div className="product-switcher" data-testid="product-switcher">
            <span className="template-picker-label">Products:</span>
            <div className="template-pills">
              {products.map((item, idx) => (
                <div key={`${item.id}-${idx}`} className="product-pill-group">
                  <button
                    type="button"
                    className={idx === safeActiveIndex ? 'active template-pill' : 'template-pill'}
                    title={`${item.slug} (v${item.version})`}
                    onClick={() => setActiveProductIndex(idx)}
                  >
                    {item.name}
                  </button>
                  {products.length > 1 ? (
                    <button
                      type="button"
                      className="pill-remove-btn"
                      aria-label={`Remove product ${item.slug}`}
                      onClick={() => handleRemoveProduct(idx)}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            <button type="button" onClick={handleAddProduct}>
              Add Product
            </button>
          </div>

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
              <div className="conflict-header">
                <strong>Publish conflict:</strong> {publishConflict}
              </div>

              {publishConflicts.length > 0 ? (
                <ul className="conflict-list">
                  {publishConflicts.map((item) => (
                    <li
                      key={`${item.kind}-${item.id}`}
                      className="conflict-item"
                      data-testid={`conflict-item-${item.kind}-${item.id}`}
                    >
                      <div className="conflict-item-header">
                        <strong>{item.label}:</strong> <code>{item.id}</code>{' '}
                        <span className="muted">
                          (local v{item.localVersion} vs remote v{item.remoteVersion})
                        </span>
                      </div>
                      {item.diffLines.length > 0 ? (
                        <ul className="conflict-diff-list">
                          {item.diffLines.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      ) : null}
                      <details className="conflict-json-details">
                        <summary>Compare JSON ({item.id})</summary>
                        <div className="conflict-json-grid">
                          <div>
                            <span className="meta-label">Local (v{item.localVersion})</span>
                            <pre>{JSON.stringify(item.local, null, 2)}</pre>
                          </div>
                          <div>
                            <span className="meta-label">Remote (v{item.remoteVersion})</span>
                            <pre>{JSON.stringify(item.remote, null, 2)}</pre>
                          </div>
                        </div>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="conflict-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={isBusy || publishConflicts.length === 0}
                  onClick={handleRebaseOntoLatest}
                >
                  Rebase My Changes onto Latest Versions
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleCopyChangesJson()}
                >
                  Copy My Changes (JSON)
                </button>
                <button type="button" disabled={isBusy} onClick={() => setConfirmAction('discard')}>
                  {reloading ? 'Reloading...' : 'Discard Local & Reload Latest'}
                </button>
                <button
                  type="button"
                  className="danger-btn"
                  disabled={isBusy}
                  onClick={() => setConfirmAction('force')}
                >
                  Force Publish Overwrite
                </button>
              </div>

              {confirmAction === 'discard' ? (
                <div className="conflict-confirm-box" data-testid="conflict-confirm-prompt">
                  <span>Discard all local edits and reload the latest server versions?</span>
                  <div className="conflict-actions">
                    <button
                      type="button"
                      className="danger-btn"
                      disabled={isBusy}
                      onClick={() => void handleReloadFromServer()}
                    >
                      Confirm Discard & Reload
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => setConfirmAction(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {confirmAction === 'force' ? (
                <div className="conflict-confirm-box" data-testid="conflict-confirm-prompt">
                  <span>
                    Overwrite remote server versions with your local workspace using auto-increment?
                  </span>
                  <div className="conflict-actions">
                    <button
                      type="button"
                      className="danger-btn"
                      disabled={isBusy}
                      onClick={() => void publishWorkspace(true)}
                    >
                      Confirm Force Overwrite
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => setConfirmAction(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {copyStatus ? (
                <p className="conflict-copy-status" data-testid="conflict-copy-status">
                  {copyStatus}
                </p>
              ) : null}
              {copyFallbackJson !== null ? (
                <textarea
                  readOnly
                  rows={8}
                  aria-label="Local changes JSON"
                  data-testid="conflict-copy-fallback"
                  className="conflict-copy-fallback"
                  value={copyFallbackJson}
                />
              ) : null}
            </div>
          ) : null}
          {publishError ? <p role="alert">{publishError}</p> : null}

          {showUseInApp ? (
            <UseInMyAppDrawer
              product={activeProduct}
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
                placeholder='{"products": [{...}], "ruleSet": {...}, "workflow": {...}}'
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

          {tab === 'product' ? (
            <ProductBuilder product={activeProduct} onChange={handleUpdateActiveProduct} />
          ) : null}
          {tab === 'rules' ? (
            <RuleSandbox product={activeProduct} ruleSet={ruleSet} onChange={setRuleSet} />
          ) : null}
          {tab === 'workflow' ? (
            <WorkflowEditor workflow={workflow} onChange={setWorkflow} />
          ) : null}
          {tab === 'simulator' ? (
            <MobileSimulator product={activeProduct} ruleSet={ruleSet} workflow={workflow} />
          ) : null}
        </main>
      </div>
    </KinetikTargetProvider>
  );
}
