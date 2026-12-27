import type { ServerDependencies } from '../dependencies';
import type { KinetikApp } from '../http/app-types';
import { registerAuth, registerCors, registerErrorHandling } from '../http/middleware';
import { registerDefinitionRoutes } from './admin-definitions';
import { registerInventoryRoutes } from './admin-inventory';
import { registerCatalogAndQuoteRoutes } from './catalog-and-quotes';
import { registerCustomerRoutes } from './customers';
import { registerHealthRoutes } from './health';
import { registerMaintenanceAndReportRoutes } from './maintenance-and-reports';
import { registerSessionActionRoutes } from './session-actions';
import { registerSessionRoutes } from './sessions';
import { registerStreamRoutes } from './streams';
import { registerWebhookRoutes } from './webhooks';

/**
 * Registers middleware and every route. The order is significant: CORS and the health routes come
 * before authentication, and everything after `registerAuth` is authenticated and tenant-scoped.
 */
export function registerRoutes(app: KinetikApp, deps: ServerDependencies): void {
  registerErrorHandling(app, deps);
  registerCors(app, deps);
  registerHealthRoutes(app, deps);
  registerAuth(app, deps);
  registerWebhookRoutes(app, deps);
  registerDefinitionRoutes(app, deps);
  registerInventoryRoutes(app, deps);
  registerMaintenanceAndReportRoutes(app, deps);
  registerCatalogAndQuoteRoutes(app, deps);
  registerSessionRoutes(app, deps);
  registerCustomerRoutes(app, deps);
  registerSessionActionRoutes(app, deps);
  registerStreamRoutes(app, deps);
}
