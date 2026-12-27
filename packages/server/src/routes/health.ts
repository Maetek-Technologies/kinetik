import type { ServerDependencies } from '../dependencies';
import type { KinetikApp } from '../http/app-types';
import { HEALTH_LIVE_PATH, HEALTH_PATH } from '../http/paths';
import { success } from '../http/request-parsing';

/** Liveness and storage health. Registered before authentication. */
export function registerHealthRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Public health endpoint
  // Liveness: answers without touching storage, so a hung database never looks like a dead process.
  app.get(HEALTH_LIVE_PATH, (c) =>
    c.json(
      success({
        status: 'ok',
        timestamp: deps.now(),
      }),
    ),
  );

  app.get(HEALTH_PATH, async (c) => {
    const { health, rawError, timedOut } = await deps.ops.runHealthCheckWithCause();
    if (!health.ok) {
      const hasMissingTables =
        Array.isArray(health.missingTables) && health.missingTables.length > 0;
      const hasMissingColumns =
        Array.isArray(health.missingColumns) && health.missingColumns.length > 0;
      const hasSchemaDetails = hasMissingTables || hasMissingColumns;
      const internalMessage = health.message ?? 'Storage health check failed';
      deps.notifyOnError(rawError ?? new Error(internalMessage), {
        method: c.req.method,
        path: c.req.path,
      });
      return c.json(
        {
          ok: false,
          error: {
            code: 'STORAGE_UNHEALTHY',
            // Schema gaps and the timeout carry no internals; other adapter messages may.
            message: hasSchemaDetails || timedOut ? internalMessage : 'Storage health check failed',
            ...(hasSchemaDetails
              ? {
                  details: {
                    ...(hasMissingTables ? { missingTables: health.missingTables } : {}),
                    ...(hasMissingColumns ? { missingColumns: health.missingColumns } : {}),
                  },
                }
              : {}),
          },
        },
        503,
      );
    }
    return c.json(
      success({
        status: 'ok',
        timestamp: deps.now(),
      }),
    );
  });
}
