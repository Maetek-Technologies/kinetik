import { type CheckoutWorkflow, type StoredQuote, formatSlotSku } from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireNotAuditor } from '../http/guards';
import { PUBLIC_ESTIMATE_PATH } from '../http/paths';
import { toPublicProduct } from '../http/public-product';
import { readJsonBody, success } from '../http/request-parsing';
import { trackedSku } from '../services/inventory';
import { type KinetikAuthContext, isAuditReadRole, isBackOfficeRole } from '../types';

/** Catalog lookup, anonymous estimates, and quotes. */
export function registerCatalogAndQuoteRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Catalog lookup
  app.get('/v1/catalog/products/:slug', async (c) => {
    const auth = c.get('auth');
    const slug = c.req.param('slug');
    const product = await deps.config.storage.getProductBySlug(auth.tenantId, slug);
    if (!product || !product.active) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Active product "${slug}" not found`);
    }
    if (c.get('publicCatalog')) {
      return c.json(
        success({ product: toPublicProduct(product), workflow: null, inventory: null }),
      );
    }

    const workflow = product.defaultWorkflowId
      ? await deps.config.storage.getWorkflowById(auth.tenantId, product.defaultWorkflowId)
      : null;

    let inventory: {
      inStock: boolean;
      available?: number;
      capacity?: number;
      sku?: string;
    } | null = null;
    const sku = trackedSku(product);
    if (sku) {
      const stock = await deps.config.storage.getStockLevel(auth.tenantId, sku, deps.now());
      inventory = { inStock: (stock?.available ?? 0) > 0 };
    } else if (product.archetype === 'time_slot_resource') {
      const slotStart = c.req.query('slotStart')?.trim();
      if (slotStart) {
        const slotSku = formatSlotSku(product.id, slotStart);
        const stock = await deps.config.storage.getStockLevel(auth.tenantId, slotSku, deps.now());
        const capacity = product.fulfillmentConfig.capacityPerSlot;
        const available = stock ? stock.available : capacity;
        inventory = { inStock: available > 0, available, capacity, sku: slotSku };
      }
    }

    return c.json(success({ product, workflow, inventory }));
  });

  // Stateless anonymous pricing estimate
  app.post(PUBLIC_ESTIMATE_PATH, async (c) => {
    if (deps.config.publicEstimates === false) {
      throw new HttpError(404, 'NOT_FOUND', `Route ${c.req.method} ${c.req.path} not found`);
    }

    const body = await readJsonBody(c);
    const headerTenant = c.req.header('X-Kinetik-Tenant')?.trim();
    const bodyTenant = typeof body.tenantId === 'string' ? body.tenantId.trim() : undefined;
    const defaultTenant =
      typeof deps.config.publicEstimates === 'object' &&
      deps.config.publicEstimates !== null &&
      typeof deps.config.publicEstimates.defaultTenantId === 'string'
        ? deps.config.publicEstimates.defaultTenantId.trim()
        : undefined;
    const tenantId =
      (headerTenant && headerTenant.length > 0 ? headerTenant : undefined) ??
      (bodyTenant && bodyTenant.length > 0 ? bodyTenant : undefined) ??
      (defaultTenant && defaultTenant.length > 0 ? defaultTenant : undefined);

    if (!tenantId) {
      throw new HttpError(
        400,
        'MISSING_TENANT',
        'Tenant ID is required via X-Kinetik-Tenant header, body.tenantId, or publicEstimates.defaultTenantId',
      );
    }

    const auth: KinetikAuthContext = {
      userId: 'anonymous',
      role: 'customer',
      tenantId,
    };
    c.set('auth', auth);

    const { product, ruleSet, result } = await deps.quotes.evaluateQuoteRequest(auth, body, {
      lookupStoredCustomer: false,
    });

    return c.json(
      success({
        estimate: result,
        productId: product.id,
        productSlug: product.slug,
        ruleSetId: ruleSet.id,
        ruleSetVersion: ruleSet.version,
      }),
    );
  });

  // Pricing quote evaluation
  app.post('/v1/quotes', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    const body = await readJsonBody(c);

    const { product, ruleSet, cartContext, environmentContext, result, timestamp } =
      await deps.quotes.evaluateQuoteRequest(auth, body, { lookupStoredCustomer: true });

    const requestedTtlSeconds =
      typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds) && body.ttlSeconds > 0
        ? body.ttlSeconds
        : deps.settings.defaultQuoteTtlSeconds;
    const ttlSeconds = !isBackOfficeRole(auth.role)
      ? Math.min(requestedTtlSeconds, deps.settings.defaultQuoteTtlSeconds)
      : requestedTtlSeconds;
    const expiresAt = new Date(Date.parse(timestamp) + ttlSeconds * 1000).toISOString();

    const storedQuote: StoredQuote = {
      id: deps.generateId('qt'),
      tenantId: auth.tenantId,
      productId: product.id,
      productSlug: product.slug,
      ruleSetId: ruleSet.id,
      ruleSetVersion: ruleSet.version,
      cartContext,
      environmentContext,
      result,
      createdAt: timestamp,
      expiresAt,
    };

    const saved = await deps.config.storage.saveQuote(auth.tenantId, storedQuote);
    return c.json(success({ quote: saved }), 201);
  });

  // Stored quote retrieval (owning customer, authorized session operator, or back-office)
  app.get('/v1/quotes/:quoteId', async (c) => {
    const auth = c.get('auth');
    const quoteId = c.req.param('quoteId');
    const quote = await deps.config.storage.getQuoteById(auth.tenantId, quoteId);
    if (!quote) {
      throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${quoteId}" not found`);
    }

    let allowed = false;
    if (isAuditReadRole(auth.role)) {
      allowed = true;
    } else if (auth.role === 'customer') {
      allowed = quote.cartContext.customer?.id === auth.userId;
    } else if (auth.role === 'operator') {
      const workflowCache = new Map<string, CheckoutWorkflow | null>();
      const checkedIds = new Set<string>();
      const assignedSessions = await deps.config.storage.listSessions(auth.tenantId, {
        operatorId: auth.userId,
        limit: 500,
      });
      for (const session of assignedSessions) {
        checkedIds.add(session.id);
        if (
          session.quoteId === quoteId &&
          (await deps.access.canAccessSession(auth, session, 'read', workflowCache))
        ) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        const recentSessions = await deps.config.storage.listSessions(auth.tenantId, {
          limit: 500,
        });
        for (const session of recentSessions) {
          if (checkedIds.has(session.id) || session.quoteId !== quoteId) {
            continue;
          }
          if (await deps.access.canAccessSession(auth, session, 'read', workflowCache)) {
            allowed = true;
            break;
          }
        }
      }
    }

    if (!allowed) {
      throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${quoteId}" not found`);
    }

    return c.json(success({ quote }));
  });
}
