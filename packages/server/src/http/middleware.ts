import { KinetikError } from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HookFaultError, HttpError, mapErrorToHttp } from '../errors';
import { nonEmptyTrimmed } from '../util';
import type { KinetikApp } from './app-types';
import {
  HEALTH_LIVE_PATH,
  HEALTH_PATH,
  PAYMENT_WEBHOOK_PATH,
  PUBLIC_CATALOG_PRODUCT_PREFIX,
  PUBLIC_ESTIMATE_PATH,
} from './paths';

const DEFAULT_CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
const DEFAULT_CORS_HEADERS = [
  'Authorization',
  'Content-Type',
  'X-Kinetik-Tenant',
  'Idempotency-Key',
  'If-Match',
  'Last-Event-ID',
] as const;
const DEFAULT_CORS_EXPOSE_HEADERS = ['ETag', 'X-Idempotency-Replayed'] as const;

function shouldReportError(err: unknown, status: number): boolean {
  if (status >= 500) {
    return true;
  }
  if (err instanceof KinetikError) {
    if (err.code === 'PAYMENT_CONFIGURATION_ERROR' || err.code === 'PAYMENT_INDETERMINATE') {
      return true;
    }
    if (
      (err.code.startsWith('PAYMENT_') || err.code === 'WEBHOOK_SIGNATURE_INVALID') &&
      err.cause !== undefined
    ) {
      return true;
    }
  }
  return false;
}

/** Maps thrown errors to the API error envelope and reports the ones worth reporting. */
export function registerErrorHandling(app: KinetikApp, deps: ServerDependencies): void {
  app.onError((err, c) => {
    const mapped = mapErrorToHttp(err);
    if (shouldReportError(err, mapped.status)) {
      deps.notifyOnError(err instanceof HookFaultError ? err.cause : err, {
        method: c.req.method,
        path: c.req.path,
        tenantId: c.get('auth')?.tenantId,
      });
    }
    return c.json(mapped.body, mapped.status as 400);
  });

  app.notFound((c) => {
    return c.json(
      {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: `Route ${c.req.method} ${c.req.path} not found`,
        },
      },
      404,
    );
  });
}

/** CORS headers and preflight, when `config.cors` is set. Registered before every route. */
export function registerCors(app: KinetikApp, deps: ServerDependencies): void {
  if (deps.config.cors) {
    const corsCfg = deps.config.cors === true ? {} : deps.config.cors;
    const allowAll = !corsCfg.origins || corsCfg.origins === '*';
    const allowSet =
      corsCfg.origins && Array.isArray(corsCfg.origins)
        ? new Set(corsCfg.origins.map((origin) => origin.trim()).filter(Boolean))
        : null;
    const allowMethods = (corsCfg.allowMethods ?? DEFAULT_CORS_METHODS).join(', ');
    const allowHeaders = (corsCfg.allowHeaders ?? DEFAULT_CORS_HEADERS).join(', ');
    const exposeHeaderList = (corsCfg.exposeHeaders ?? DEFAULT_CORS_EXPOSE_HEADERS).filter(Boolean);
    const exposeHeaders = exposeHeaderList.join(', ');
    const maxAge = String(corsCfg.maxAge ?? 86_400);

    app.use('*', async (c, next) => {
      const origin = c.req.header('Origin') ?? null;
      const allowedOrigin = allowAll
        ? (origin ?? '*')
        : origin !== null && allowSet?.has(origin)
          ? origin
          : null;

      if (c.req.method === 'OPTIONS') {
        const headers = new Headers();
        if (allowedOrigin !== null) {
          headers.set('Access-Control-Allow-Origin', allowedOrigin);
          headers.set('Access-Control-Allow-Methods', allowMethods);
          headers.set('Access-Control-Allow-Headers', allowHeaders);
          headers.set('Access-Control-Max-Age', maxAge);
          if (origin !== null) {
            headers.set('Vary', 'Origin');
          }
        }
        return new Response(null, { status: allowedOrigin !== null ? 204 : 403, headers });
      }

      await next();

      if (allowedOrigin !== null) {
        c.res.headers.set('Access-Control-Allow-Origin', allowedOrigin);
        if (exposeHeaderList.length > 0) {
          const existingExpose = c.res.headers.get('Access-Control-Expose-Headers');
          if (!existingExpose) {
            c.res.headers.set('Access-Control-Expose-Headers', exposeHeaders);
          } else {
            const seen = new Set(
              existingExpose
                .split(',')
                .map((v) => v.trim().toLowerCase())
                .filter(Boolean),
            );
            const merged = [existingExpose];
            for (const header of exposeHeaderList) {
              if (!seen.has(header.toLowerCase())) {
                seen.add(header.toLowerCase());
                merged.push(header);
              }
            }
            c.res.headers.set('Access-Control-Expose-Headers', merged.join(', '));
          }
        }
        if (origin !== null) {
          const existingVary = c.res.headers.get('Vary');
          if (!existingVary) {
            c.res.headers.set('Vary', 'Origin');
          } else if (!existingVary.split(',').some((v) => v.trim().toLowerCase() === 'origin')) {
            c.res.headers.set('Vary', `${existingVary}, Origin`);
          }
        }
      }
      if ((c.res.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
        c.res.headers.set('X-Accel-Buffering', 'no');
      }
    });
  }
}

/** Authentication and the tenant boundary for the `/v1/*` routes registered after it. */
export function registerAuth(app: KinetikApp, deps: ServerDependencies): void {
  // Authentication & tenant boundary middleware for all remaining /v1/* routes
  app.use('/v1/*', async (c, next) => {
    if (
      c.req.path === HEALTH_PATH ||
      c.req.path === HEALTH_LIVE_PATH ||
      c.req.path === PAYMENT_WEBHOOK_PATH ||
      c.req.path === PUBLIC_ESTIMATE_PATH
    ) {
      await next();
      return;
    }

    const authCtx = await deps.config.auth.verifyRequest(c.req.raw);
    if (!authCtx) {
      // A caller who sent credentials always gets 401 for bad ones, so an expired sign-in is
      // refreshed instead of silently downgraded to the public view.
      const publicCatalog = deps.config.publicCatalog;
      if (
        publicCatalog !== undefined &&
        publicCatalog !== false &&
        c.req.method === 'GET' &&
        c.req.path.startsWith(PUBLIC_CATALOG_PRODUCT_PREFIX) &&
        !c.req.header('Authorization')
      ) {
        const tenantId =
          nonEmptyTrimmed(c.req.header('X-Kinetik-Tenant')) ??
          nonEmptyTrimmed(c.req.query('tenantId')) ??
          nonEmptyTrimmed(
            typeof publicCatalog === 'object' ? publicCatalog.defaultTenantId : undefined,
          ) ??
          nonEmptyTrimmed(
            typeof deps.config.publicEstimates === 'object' && deps.config.publicEstimates !== null
              ? deps.config.publicEstimates.defaultTenantId
              : undefined,
          );
        if (!tenantId) {
          throw new HttpError(
            400,
            'MISSING_TENANT',
            'Tenant ID is required via X-Kinetik-Tenant header, ?tenantId=, or publicCatalog.defaultTenantId',
          );
        }
        c.set('auth', { userId: 'anonymous', role: 'customer', tenantId });
        c.set('publicCatalog', true);
        await next();
        return;
      }
      throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const tenantHeader = c.req.header('X-Kinetik-Tenant');
    if (tenantHeader && tenantHeader !== authCtx.tenantId) {
      throw new HttpError(
        403,
        'TENANT_MISMATCH',
        `Header X-Kinetik-Tenant ("${tenantHeader}") does not match authenticated tenant ("${authCtx.tenantId}")`,
      );
    }

    c.set('auth', authCtx);
    await next();
  });
}
