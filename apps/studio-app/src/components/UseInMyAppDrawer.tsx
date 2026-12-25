import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';
import { useMemo, useState } from 'react';

type ExportTab = 'server' | 'config' | 'json';

export interface UseInMyAppDrawerProps {
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
  onClose: () => void;
}

export function UseInMyAppDrawer({ product, ruleSet, workflow, onClose }: UseInMyAppDrawerProps) {
  const [activeTab, setActiveTab] = useState<ExportTab>('server');
  const [copied, setCopied] = useState(false);

  const bundleJson = useMemo(
    () => JSON.stringify({ product, ruleSet, workflow }, null, 2),
    [product, ruleSet, workflow],
  );

  const configJson = useMemo(
    () =>
      JSON.stringify(
        {
          $schema: 'https://kinetik.build/schemas/kinetik.config.v1.json',
          name: product.slug,
          targets: ['web'],
          tenantId: product.tenantId,
        },
        null,
        2,
      ),
    [product.slug, product.tenantId],
  );

  const serverSnippet = useMemo(() => {
    const stockSeedLine =
      product.archetype === 'physical' &&
      product.fulfillmentConfig.inventoryTracking &&
      product.fulfillmentConfig.sku
        ? `\nawait storage.setStockOnHand(${JSON.stringify(product.tenantId)}, ${JSON.stringify(product.fulfillmentConfig.sku)}, 12);`
        : '';

    const customEffectsLine = JSON.stringify(workflow).includes('"metroride_cancel_with_policy"')
      ? `
  customEffectHandlers: {
    metroride_cancel_with_policy: async ({ tenantId: activeTenantId, session, payments: activePayments, idempotencyKey }) => {
      const paymentIntentId = typeof session.context.paymentIntentId === 'string' ? session.context.paymentIntentId : undefined;
      if (!paymentIntentId) return { feeApplied: false, feeMinor: 0 };
      const released = await activePayments.releaseHold({
        tenantId: activeTenantId,
        sessionId: session.id,
        paymentIntentId,
        idempotencyKey: idempotencyKey ? \`\${idempotencyKey}:cancel_release\` : undefined,
      });
      session.context.cancellationFeeMinor = 0;
      session.context.paymentStatus = released.status;
      return { feeApplied: false, feeMinor: 0 };
    },
  },`
      : '';

    return `// server.ts — run with: pnpm add @maetek/kinetik-core @maetek/kinetik-server @maetek/kinetik-adapter-memory @hono/node-server
import { serve } from '@hono/node-server';
import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { createKinetikServer } from '@maetek/kinetik-server';

const storage = new MemoryStorageAdapter();
const payments = new MemoryPaymentAdapter();
const eventBus = new MemoryEventBusAdapter();

const tenantId = ${JSON.stringify(product.tenantId)};

await storage.saveProduct(tenantId, ${JSON.stringify(product, null, 2)});
await storage.saveRuleSet(tenantId, ${JSON.stringify(ruleSet, null, 2)});
await storage.saveWorkflow(tenantId, ${JSON.stringify(workflow, null, 2)});${stockSeedLine}

const kinetik = createKinetikServer({
  storage,
  payments,
  eventBus,
  cors: true,${customEffectsLine}
  auth: {
    verifyRequest: async (request) => {
      const token = request.headers.get('Authorization')?.replace('Bearer ', '');
      if (token === 'admin_token') return { userId: 'usr_admin', role: 'admin', tenantId };
      if (token === 'operator_token') return { userId: 'usr_op', role: 'operator', tenantId };
      return { userId: 'usr_customer', role: 'customer', tenantId };
    },
  },
});

serve({ fetch: kinetik.fetch, port: 4000 }, (info) => {
  console.log(\`Kinetik server running on http://localhost:\${info.port}\`);
});`;
  }, [product, ruleSet, workflow]);

  const activeText =
    activeTab === 'server' ? serverSnippet : activeTab === 'config' ? configJson : bundleJson;

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(activeText);
    } catch {
      // Ignore clipboard failures in headless environments
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="panel use-app-drawer" data-testid="use-in-app-drawer">
      <div className="panel-header">
        <div>
          <h3 style={{ margin: 0 }}>Use this in my app</h3>
          <span className="muted">
            Copy a runnable server, manifest config, or raw workspace bundle.
          </span>
        </div>
        <div className="tab-bar">
          <button
            type="button"
            className={activeTab === 'server' ? 'active' : undefined}
            onClick={() => setActiveTab('server')}
          >
            server.ts
          </button>
          <button
            type="button"
            className={activeTab === 'config' ? 'active' : undefined}
            onClick={() => setActiveTab('config')}
          >
            kinetik.config.json
          </button>
          <button
            type="button"
            className={activeTab === 'json' ? 'active' : undefined}
            onClick={() => setActiveTab('json')}
          >
            Workspace JSON
          </button>
          <button type="button" className="primary" onClick={() => void handleCopy()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <pre
        className="json-drawer"
        data-testid={activeTab === 'json' ? 'export-json' : `export-${activeTab}`}
      >
        {activeText}
      </pre>
    </section>
  );
}
