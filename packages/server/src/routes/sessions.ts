import {
  type CheckoutSession,
  type CheckoutWorkflow,
  KinetikError,
  type ListSessionsOptions,
  type Product,
  type SessionMetadata,
  SessionMetadataSchema,
  type SessionSortBy,
  type StoredQuote,
  createCheckoutSession,
  decodeKeysetCursor,
  encodeKeysetCursor,
  findReservedContextKeys,
  sanitizeSessionTelemetry,
  validateAgainstJsonSchema,
} from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireNotAuditor } from '../http/guards';
import {
  parseSessionFilterQuery,
  readJsonBody,
  requireSameRequest,
  success,
} from '../http/request-parsing';
import { toQuoteSummary } from '../services/quote-service';
import { hashRequest } from '../services/request-hash';
import { withoutPending } from '../services/transition-runner';
import { RESERVED_CONTEXT_KEY_SET, toOutcome } from '../services/transition-support';
import { isBackOfficeRole } from '../types';
import { isPlainRecord } from '../util';

/** Checkout session creation and listing. */
export function registerSessionRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Checkout session creation
  app.post('/v1/checkout/sessions', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    const { tenantId } = auth;
    const body = await readJsonBody(c);

    const idempotencyKey = c.req.header('Idempotency-Key');
    const idempotency = idempotencyKey
      ? {
          key: idempotencyKey,
          scope: `create_session:${auth.userId}`,
          requestHash: await hashRequest(auth.userId, body),
        }
      : undefined;
    let sessionId: string | undefined;

    if (idempotency) {
      const existing = await deps.config.storage.getIdempotencyRecord(
        tenantId,
        idempotency.scope,
        idempotency.key,
      );
      if (existing) {
        requireSameRequest(existing.requestHash, idempotency.requestHash);
        if (existing.statusCode !== 0) {
          c.header('X-Idempotency-Replayed', 'true');
          return c.json(existing.responseBody, existing.statusCode as 201);
        }

        // An earlier attempt was interrupted. Continue with the session ID it reserved.
        sessionId = (existing.responseBody as { sessionId: string }).sessionId;
        const started = await deps.config.storage.getSessionById(tenantId, sessionId);
        if (started) {
          deps.sessions.requireUnlocked(started);
          const workflow = await deps.workflows.loadSessionWorkflow(started);
          const result =
            started.pendingTransition?.kind === 'create'
              ? await deps.runner.resume(tenantId, started, started.pendingTransition)
              : {
                  session: sanitizeSessionTelemetry(withoutPending(started), {
                    allowUnassignedOperator: deps.settings.allowUnassignedOperatorTelemetry,
                  }),
                  effectsExecuted: [],
                };
          return c.json(
            await deps.sessions.completeSessionCreation(
              auth,
              result.session,
              workflow,
              result.effectsExecuted,
              idempotency,
            ),
            201,
          );
        }
      }
    }

    const quoteId = typeof body.quoteId === 'string' ? body.quoteId : undefined;
    if (body.initialContext !== undefined && !isPlainRecord(body.initialContext)) {
      throw new HttpError(422, 'INVALID_INITIAL_CONTEXT', 'initialContext must be a JSON object');
    }
    const rawInitialContext: Record<string, unknown> = isPlainRecord(body.initialContext)
      ? { ...body.initialContext }
      : {};
    const reservedKeys = findReservedContextKeys(rawInitialContext);
    if (reservedKeys.length > 0) {
      throw new HttpError(
        422,
        'RESERVED_CONTEXT_KEY',
        `initialContext contains server-managed fields: ${reservedKeys.join(', ')}`,
      );
    }

    let callerMetadata: SessionMetadata | undefined;
    if (Object.hasOwn(body, 'metadata') && body.metadata !== undefined) {
      if (!isBackOfficeRole(auth.role)) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Only back-office roles (admin or system) may set session metadata',
        );
      }
      const parsedMetadata = SessionMetadataSchema.safeParse(body.metadata);
      if (!parsedMetadata.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid session metadata', {
          issues: parsedMetadata.error.issues.map((issue) => ({
            path:
              issue.path.length > 0 ? `metadata.${issue.path.map(String).join('.')}` : 'metadata',
            message: issue.message,
            code: issue.code,
          })),
        });
      }
      callerMetadata = parsedMetadata.data;
    }

    const nowIso = deps.now();
    let productId = typeof body.productId === 'string' ? body.productId : undefined;
    let customerId = typeof body.customerId === 'string' ? body.customerId : undefined;

    if (auth.role === 'operator' && customerId !== undefined && customerId !== auth.userId) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Operators cannot create checkout sessions for another customer',
      );
    }

    let quote: StoredQuote | null = null;
    if (quoteId) {
      quote = await deps.config.storage.getQuoteById(tenantId, quoteId);
      const quotedFor = quote?.cartContext.customer?.id;
      if (!quote || (auth.role === 'customer' && quotedFor !== auth.userId)) {
        throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${quoteId}" not found`);
      }
      if (auth.role === 'operator' && typeof quotedFor === 'string' && quotedFor !== auth.userId) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Operators cannot create checkout sessions for another customer',
        );
      }
      if (Date.parse(quote.expiresAt) <= Date.parse(nowIso)) {
        throw new HttpError(
          422,
          'QUOTE_EXPIRED',
          `Quote "${quoteId}" expired at ${quote.expiresAt}`,
        );
      }
      productId = quote.productId;
      customerId ??= typeof quotedFor === 'string' ? quotedFor : undefined;
    }
    if (auth.role === 'customer') {
      customerId = auth.userId;
    }

    if (!productId) {
      throw new HttpError(400, 'MISSING_PRODUCT', 'Either quoteId or productId is required');
    }

    const product = await deps.config.storage.getProductById(tenantId, productId);
    if (!product) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Product "${productId}" not found`);
    }

    const workflowId =
      typeof body.workflowId === 'string' ? body.workflowId : product.defaultWorkflowId;
    if (!workflowId) {
      throw new HttpError(
        400,
        'MISSING_WORKFLOW',
        `No workflowId supplied and product "${product.slug}" has no defaultWorkflowId`,
      );
    }
    if (!isBackOfficeRole(auth.role) && workflowId !== product.defaultWorkflowId) {
      throw new HttpError(
        403,
        'WORKFLOW_NOT_ALLOWED',
        "Customers and operators can only check out with the product's default workflow",
      );
    }
    const workflow = await deps.workflows.loadWorkflow(tenantId, workflowId);

    const initialContext: Record<string, unknown> = {};
    if (isBackOfficeRole(auth.role)) {
      Object.assign(initialContext, rawInitialContext);
    } else if (!workflow.initialContextSchema) {
      const suppliedKeys = Object.keys(rawInitialContext);
      if (suppliedKeys.length > 0) {
        throw new HttpError(
          422,
          'INVALID_INITIAL_CONTEXT',
          `Workflow "${workflow.id}" does not declare initialContextSchema; initialContext keys are not allowed (${suppliedKeys.join(', ')})`,
        );
      }
    } else {
      const schema =
        workflow.initialContextSchema.additionalProperties === undefined
          ? { ...workflow.initialContextSchema, additionalProperties: false }
          : workflow.initialContextSchema;
      const validation = validateAgainstJsonSchema(schema, rawInitialContext);
      if (!validation.valid) {
        const summary = validation.errors
          .map((e) => `${e.path || 'initialContext'}: ${e.message}`)
          .join('; ');
        throw new HttpError(
          422,
          'INVALID_INITIAL_CONTEXT',
          `Invalid initialContext for workflow "${workflow.id}": ${summary}`,
          { issues: validation.errors },
        );
      }
      for (const key of Object.keys(workflow.initialContextSchema.properties)) {
        if (Object.hasOwn(rawInitialContext, key) && !RESERVED_CONTEXT_KEY_SET.has(key)) {
          initialContext[key] = rawInitialContext[key];
        }
      }
    }

    if (quote) {
      initialContext.quotedSubtotalMinor = quote.result.subtotalMinor;
      initialContext.quotedTotalMinor = quote.result.totalMinor;
      initialContext.currency = quote.result.currency;
    }

    let metadata: SessionMetadata | undefined = callerMetadata;
    if (deps.config.resolveSessionMetadata) {
      const rawResolved = await deps.config.resolveSessionMetadata({
        tenantId,
        auth,
        product,
        ...(quote ? { quote } : {}),
        workflow,
        ...(Object.keys(initialContext).length > 0
          ? { initialContext: { ...initialContext } }
          : {}),
        ...(callerMetadata !== undefined ? { requestedMetadata: { ...callerMetadata } } : {}),
      });
      if (rawResolved !== undefined) {
        const parsedResolved = SessionMetadataSchema.safeParse(rawResolved);
        if (!parsedResolved.success) {
          throw new KinetikError(
            'INVALID_CONFIG',
            'resolveSessionMetadata returned invalid session metadata',
            {
              issues: parsedResolved.error.issues.map((issue) => ({
                path:
                  issue.path.length > 0
                    ? `metadata.${issue.path.map(String).join('.')}`
                    : 'metadata',
                message: issue.message,
                code: issue.code,
              })),
            },
          );
        }
        const merged: SessionMetadata = {
          ...parsedResolved.data,
          ...(callerMetadata ?? {}),
        };
        metadata = Object.keys(merged).length > 0 ? merged : callerMetadata;
      }
    }

    if (idempotency && !sessionId) {
      sessionId = deps.generateId('sess');
      const claimed = await deps.config.storage.claimIdempotencyRecord(tenantId, {
        ...idempotency,
        tenantId,
        statusCode: 0,
        responseBody: { sessionId },
        createdAt: nowIso,
      });
      if (!claimed) {
        throw new HttpError(
          409,
          'REQUEST_IN_PROGRESS',
          'A request with this Idempotency-Key is already being processed',
        );
      }
    }

    const created = createCheckoutSession(workflow, {
      id: sessionId ?? deps.generateId('sess'),
      productId: product.id,
      quoteId,
      ...(quote ? { quoteSummary: toQuoteSummary(quote) } : {}),
      customerId,
      initialContext,
      ...(metadata !== undefined ? { metadata } : {}),
      timestamp: nowIso,
    });

    const result = await deps.runner.start(
      tenantId,
      created.session,
      {
        kind: 'create',
        payload: {},
        actor: { id: auth.userId, role: auth.role },
        idempotencyKey,
        requestHash: idempotency?.requestHash,
        startedAt: nowIso,
        effects: created.effectsToExecute,
        outcome: toOutcome(created.session),
      },
      true,
    );

    return c.json(
      await deps.sessions.completeSessionCreation(
        auth,
        result.session,
        workflow,
        result.effectsExecuted,
        idempotency,
        quote,
      ),
      201,
    );
  });

  // Session listing (tenant- and actor-scoped; customers can only list their own sessions)
  app.get('/v1/checkout/sessions', async (c) => {
    const auth = c.get('auth');
    const filters = parseSessionFilterQuery(c);
    const sortBy: SessionSortBy = filters.sortBy ?? 'updatedAt';

    const limitRaw = c.req.query('limit')?.trim() || undefined;
    let limit = 50;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new HttpError(
          400,
          'INVALID_QUERY',
          'Query parameter "limit" must be a positive integer',
        );
      }
      limit = Math.min(parsed, 100);
    }

    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor !== undefined && rawCursor !== '' ? rawCursor : undefined;
    if (cursor !== undefined) {
      decodeKeysetCursor(cursor);
    }

    const customerId = auth.role === 'customer' ? auth.userId : filters.customerId;
    const operatorId = filters.operatorId;
    const queryOptions: Omit<ListSessionsOptions, 'limit' | 'cursor'> = {
      ...filters,
      customerId,
      operatorId,
      sortBy,
    };

    if (
      auth.role === 'operator' &&
      deps.config.operatorSessionAccess !== 'tenant_wide' &&
      operatorId !== undefined &&
      operatorId !== auth.userId
    ) {
      return c.json(success({ sessions: [], nextCursor: null }));
    }

    const mayFilter =
      Boolean(deps.config.authorizeSession) ||
      (auth.role === 'operator' && deps.config.operatorSessionAccess !== 'tenant_wide');

    if (!mayFilter) {
      const page = await deps.config.storage.listSessionsPage(auth.tenantId, {
        ...queryOptions,
        limit,
        cursor,
      });
      const sessions = await deps.quotes.hydrateSessionQuoteSummaries(
        auth.tenantId,
        page.sessions.map((session) =>
          sanitizeSessionTelemetry(withoutPending(session), {
            allowUnassignedOperator: deps.settings.allowUnassignedOperatorTelemetry,
          }),
        ),
      );
      return c.json(
        success({
          sessions,
          nextCursor: page.nextCursor,
        }),
      );
    }

    const batchLimit = Math.min(500, Math.max(limit * 4, 50));
    const maxPageScans = 20;
    const workflowCache = new Map<string, CheckoutWorkflow | null>();
    const visible: CheckoutSession[] = [];
    let pageCursor: string | undefined = cursor;
    let foundExtraVisible = false;
    let lastStorageNextCursor: string | null = null;

    for (let scan = 0; scan < maxPageScans; scan += 1) {
      const page = await deps.config.storage.listSessionsPage(auth.tenantId, {
        ...queryOptions,
        limit: batchLimit,
        cursor: pageCursor,
      });
      lastStorageNextCursor = page.nextCursor;

      for (const session of page.sessions) {
        if (await deps.access.canAccessSession(auth, session, 'read', workflowCache)) {
          if (visible.length < limit) {
            visible.push(
              sanitizeSessionTelemetry(withoutPending(session), {
                allowUnassignedOperator: deps.settings.allowUnassignedOperatorTelemetry,
              }),
            );
          } else {
            foundExtraVisible = true;
            break;
          }
        }
      }

      if (foundExtraVisible || page.nextCursor === null) {
        break;
      }
      pageCursor = page.nextCursor;
    }

    const lastVisible = visible[visible.length - 1];
    let nextCursor: string | null = null;
    if (foundExtraVisible && lastVisible) {
      const sortTime = sortBy === 'createdAt' ? lastVisible.createdAt : lastVisible.updatedAt;
      nextCursor = encodeKeysetCursor(new Date(sortTime).toISOString(), lastVisible.id);
    } else if (!foundExtraVisible && lastStorageNextCursor !== null) {
      nextCursor = lastStorageNextCursor;
    }

    const sessions = await deps.quotes.hydrateSessionQuoteSummaries(auth.tenantId, visible);
    return c.json(success({ sessions, nextCursor }));
  });
}
