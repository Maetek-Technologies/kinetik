import { canonicalStockSku } from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireAdmin, requireAdminRead } from '../http/guards';
import { MAX_STOCK, readJsonBody, requireStockInteger, success } from '../http/request-parsing';

/** Admin stock levels. */
export function registerInventoryRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Inventory
  app.get('/v1/admin/inventory', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const stock = await deps.config.storage.listStockLevels(auth.tenantId, deps.now());
    return c.json(success({ stock }));
  });

  app.get('/v1/admin/inventory/:sku', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    return c.json(
      success({
        stock: await deps.catalog.loadStock(auth.tenantId, canonicalStockSku(c.req.param('sku'))),
      }),
    );
  });

  app.put('/v1/admin/inventory/:sku', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const sku = canonicalStockSku(c.req.param('sku'));
    const onHand = requireStockInteger(await readJsonBody(c), 'onHand', 0);
    await deps.config.storage.mergeStockSpellings?.(auth.tenantId, sku);
    await deps.config.storage.setStockOnHand(auth.tenantId, sku, onHand);
    return c.json(success({ stock: await deps.catalog.loadStock(auth.tenantId, sku) }));
  });

  app.post('/v1/admin/inventory/:sku/adjust', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const sku = canonicalStockSku(c.req.param('sku'));
    const delta = requireStockInteger(await readJsonBody(c), 'delta', -MAX_STOCK);
    await deps.config.storage.mergeStockSpellings?.(auth.tenantId, sku);
    if (!(await deps.config.storage.adjustStockOnHand(auth.tenantId, sku, delta))) {
      throw new HttpError(
        409,
        'INSUFFICIENT_STOCK',
        `Stock of "${sku}" is too low to remove ${-delta}`,
      );
    }
    return c.json(success({ stock: await deps.catalog.loadStock(auth.tenantId, sku) }));
  });
}
