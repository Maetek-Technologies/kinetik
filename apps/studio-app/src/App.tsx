import { type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  METRORIDE_TENANT_ID,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideWorkflow,
} from '@maetek/kinetik-example-rideshare';
import { KinetikTargetProvider } from '@maetek/kinetik-ui';
import { useState } from 'react';
import { MobileSimulator } from './components/MobileSimulator';
import { ProductBuilder } from './components/ProductBuilder';
import { RuleSandbox } from './components/RuleSandbox';
import { WorkflowEditor } from './components/WorkflowEditor';

export type StudioTab = 'product' | 'rules' | 'workflow' | 'simulator';

export interface StudioAppProps {
  publishClient?: KinetikClient;
  initialTab?: StudioTab;
}

export function App({ publishClient, initialTab = 'product' }: StudioAppProps) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [product, setProduct] = useState<Product>(() => ({ ...metrorideStandardProduct }));
  const [ruleSet, setRuleSet] = useState<RuleSet>(() => ({ ...metrorideRuleSet }));
  const [workflow, setWorkflow] = useState<CheckoutWorkflow>(() => ({ ...metrorideWorkflow }));

  const [targetUrl, setTargetUrl] = useState('http://localhost:4000');
  const [adminToken, setAdminToken] = useState<string>(DEMO_TOKENS.admin);
  const [showJson, setShowJson] = useState(false);
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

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
            <button type="button" onClick={() => setShowJson((prev) => !prev)}>
              {showJson ? 'Hide JSON' : 'Export JSON'}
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
