import {
  type CartContext,
  CartContextSchema,
  type CheckoutSession,
  type EnvironmentContext,
  EnvironmentContextSchema,
  GeoPointSchema,
  KinetixValidationError,
  type StoredQuote,
  type WorkflowActor,
  createCheckoutSession,
  evaluatePricing,
  getAvailableTransitions,
  transitionSession,
  validateProduct,
  validateProductInputs,
  validateRuleSet,
  validateWorkflow,
} from '@kinetix/core';
import { type Context, Hono } from 'hono';
import { HttpError, mapErrorToHttp } from './errors';
import { executeEffects } from './services/effect-executor';
import type { ApiSuccessEnvelope, KinetixAuthContext, KinetixServerConfig } from './types';

type AppVariables = {
  auth: KinetixAuthContext;
};

type AppContext = Context<{ Variables: AppVariables }>;

function defaultGenerateId(prefix: string): string {
  const globalCrypto = globalThis.crypto;
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return `${prefix}_${globalCrypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonBody(c: AppContext): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  if (!isPlainRecord(body)) {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
  }
  return body;
}

function success<T>(data: T): ApiSuccessEnvelope<T> {
  return { ok: true, data };
}

function requireAdmin(auth: KinetixAuthContext): void {
  if (auth.role !== 'admin') {
    throw new HttpError(403, 'ADMIN_REQUIRED', 'This endpoint requires the admin role');
  }
}

function formatSseFrame(event: {
  id: string;
  type: string;
  timestamp: string;
  sessionId: string;
  tenantId: string;
  data: Record<string, unknown>;
}): string {
  const payload = JSON.stringify(event);
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${payload}\n\n`;
}

export class Kinetix {
  public readonly app: Hono<{ Variables: AppVariables }>;
  public readonly fetch: (request: Request) => Response | Promise<Response>;

  private readonly config: KinetixServerConfig;
  private readonly now: () => string;
  private readonly generateId: (prefix: string) => string;
  private readonly defaultQuoteTtlSeconds: number;

  constructor(config: KinetixServerConfig) {
    this.config = config;
    this.now = config.now ?? (() => new Date().toISOString());
    this.generateId = config.generateId ?? defaultGenerateId;
    this.defaultQuoteTtlSeconds = config.defaultQuoteTtlSeconds ?? 900;

    this.app = new Hono<{ Variables: AppVariables }>();
    this.registerErrorHandling();
    this.registerRoutes();
    this.fetch = (request: Request) => this.app.fetch(request);
  }

  private registerErrorHandling(): void {
    this.app.onError((err, c) => {
      const mapped = mapErrorToHttp(err);
      return c.json(mapped.body, mapped.status as 400);
    });

    this.app.notFound((c) => {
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

  private registerRoutes(): void {
    // Public health endpoint
    this.app.get('/v1/health', (c) => {
      return c.json(
        success({
          status: 'ok',
          timestamp: this.now(),
        }),
      );
    });

    // Authentication & tenant boundary middleware for all remaining /v1/* routes
    this.app.use('/v1/*', async (c, next) => {
      if (c.req.path === '/v1/health') {
        await next();
        return;
      }

      const authCtx = await this.config.auth.verifyRequest(c.req.raw);
      if (!authCtx) {
        throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const tenantHeader = c.req.header('X-Kinetix-Tenant');
      if (tenantHeader && tenantHeader !== authCtx.tenantId) {
        throw new HttpError(
          403,
          'TENANT_MISMATCH',
          `Header X-Kinetix-Tenant ("${tenantHeader}") does not match authenticated tenant ("${authCtx.tenantId}")`,
        );
      }

      c.set('auth', authCtx);
      await next();
    });

    // Admin endpoints
    this.app.post('/v1/admin/products', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const body = await readJsonBody(c);
      const product = validateProduct({ ...body, tenantId: auth.tenantId });
      const saved = await this.config.storage.saveProduct(auth.tenantId, product);
      return c.json(success({ product: saved }), 201);
    });

    this.app.get('/v1/admin/products', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const activeOnly = c.req.query('activeOnly') === 'true';
      const products = await this.config.storage.listProducts(auth.tenantId, { activeOnly });
      return c.json(success({ products }));
    });

    this.app.post('/v1/admin/rulesets', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const body = await readJsonBody(c);
      const ruleSet = validateRuleSet({ ...body, tenantId: auth.tenantId });
      const saved = await this.config.storage.saveRuleSet(auth.tenantId, ruleSet);
      return c.json(success({ ruleSet: saved }), 201);
    });

    this.app.get('/v1/admin/rulesets', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const ruleSets = await this.config.storage.listRuleSets(auth.tenantId);
      return c.json(success({ ruleSets }));
    });

    this.app.post('/v1/admin/workflows', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const body = await readJsonBody(c);
      const workflow = validateWorkflow({ ...body, tenantId: auth.tenantId });
      const saved = await this.config.storage.saveWorkflow(auth.tenantId, workflow);
      return c.json(success({ workflow: saved }), 201);
    });

    this.app.get('/v1/admin/workflows', async (c) => {
      const auth = c.get('auth');
      requireAdmin(auth);
      const workflows = await this.config.storage.listWorkflows(auth.tenantId);
      return c.json(success({ workflows }));
    });

    // Catalog lookup
    this.app.get('/v1/catalog/products/:slug', async (c) => {
      const auth = c.get('auth');
      const slug = c.req.param('slug');
      const product = await this.config.storage.getProductBySlug(auth.tenantId, slug);
      if (!product || !product.active) {
        throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Active product "${slug}" not found`);
      }

      const workflow = product.defaultWorkflowId
        ? await this.config.storage.getWorkflowById(auth.tenantId, product.defaultWorkflowId)
        : null;

      return c.json(success({ product, workflow }));
    });

    // Pricing quote evaluation
    this.app.post('/v1/quotes', async (c) => {
      const auth = c.get('auth');
      const body = await readJsonBody(c);

      const productSlug = typeof body.productSlug === 'string' ? body.productSlug : undefined;
      const productId = typeof body.productId === 'string' ? body.productId : undefined;
      if (!productSlug && !productId) {
        throw new HttpError(400, 'MISSING_PRODUCT', 'Either productSlug or productId is required');
      }

      const product = productId
        ? await this.config.storage.getProductById(auth.tenantId, productId)
        : await this.config.storage.getProductBySlug(auth.tenantId, productSlug as string);

      if (!product || !product.active) {
        throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Active product not found');
      }

      const ruleSetId =
        typeof body.ruleSetId === 'string' ? body.ruleSetId : product.defaultRuleSetId;
      if (!ruleSetId) {
        throw new HttpError(
          400,
          'MISSING_RULESET',
          `No ruleSetId supplied and product "${product.slug}" has no defaultRuleSetId`,
        );
      }

      const ruleSet = await this.config.storage.getRuleSetById(auth.tenantId, ruleSetId);
      if (!ruleSet) {
        throw new HttpError(404, 'RULESET_NOT_FOUND', `RuleSet "${ruleSetId}" not found`);
      }

      const inputs = isPlainRecord(body.inputs) ? body.inputs : {};
      const inputCheck = validateProductInputs(product, inputs);
      if (!inputCheck.success) {
        throw inputCheck.error;
      }

      const cartParsed = CartContextSchema.safeParse({
        quantity: body.quantity ?? 1,
        inputs,
        metrics: isPlainRecord(body.metrics) ? body.metrics : undefined,
        promoCodes: Array.isArray(body.promoCodes) ? body.promoCodes : undefined,
        customer: isPlainRecord(body.customer) ? body.customer : { id: auth.userId },
        metadata: isPlainRecord(body.metadata) ? body.metadata : undefined,
      });
      if (!cartParsed.success) {
        throw new KinetixValidationError(
          'Invalid cart context',
          cartParsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
            code: i.code,
          })),
        );
      }
      const cartContext: CartContext = cartParsed.data;

      const timestamp = this.now();
      const envInput = isPlainRecord(body.environment) ? body.environment : {};
      const envParsed = EnvironmentContextSchema.safeParse({
        ...envInput,
        timestamp: typeof envInput.timestamp === 'string' ? envInput.timestamp : timestamp,
      });
      if (!envParsed.success) {
        throw new KinetixValidationError(
          'Invalid environment context',
          envParsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
            code: i.code,
          })),
        );
      }
      const environmentContext: EnvironmentContext = envParsed.data;

      const result = evaluatePricing(product, cartContext, environmentContext, ruleSet);
      if (!result.eligible) {
        throw new HttpError(422, 'QUOTE_INELIGIBLE', 'Requested quote is ineligible', {
          details: {
            rejections: result.rejections,
            trace: result.trace,
          },
        });
      }

      const ttlSeconds =
        typeof body.ttlSeconds === 'number' &&
        Number.isFinite(body.ttlSeconds) &&
        body.ttlSeconds > 0
          ? body.ttlSeconds
          : this.defaultQuoteTtlSeconds;
      const expiresAt = new Date(Date.parse(timestamp) + ttlSeconds * 1000).toISOString();

      const storedQuote: StoredQuote = {
        id: this.generateId('qt'),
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

      const saved = await this.config.storage.saveQuote(auth.tenantId, storedQuote);
      return c.json(success({ quote: saved }), 201);
    });

    // Checkout session creation
    this.app.post('/v1/checkout/sessions', async (c) => {
      const auth = c.get('auth');
      const idempotencyKey = c.req.header('Idempotency-Key');

      if (idempotencyKey) {
        const existing = await this.config.storage.getIdempotencyRecord(
          auth.tenantId,
          'create_session',
          idempotencyKey,
        );
        if (existing) {
          c.header('X-Idempotency-Replayed', 'true');
          return c.json(existing.responseBody, existing.statusCode as 201);
        }
      }

      const body = await readJsonBody(c);
      const quoteId = typeof body.quoteId === 'string' ? body.quoteId : undefined;
      const initialContext: Record<string, unknown> = isPlainRecord(body.initialContext)
        ? { ...body.initialContext }
        : {};

      const nowIso = this.now();
      let productId = typeof body.productId === 'string' ? body.productId : undefined;

      if (quoteId) {
        const quote = await this.config.storage.getQuoteById(auth.tenantId, quoteId);
        if (!quote) {
          throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${quoteId}" not found`);
        }
        if (Date.parse(quote.expiresAt) <= Date.parse(nowIso)) {
          throw new HttpError(
            422,
            'QUOTE_EXPIRED',
            `Quote "${quoteId}" expired at ${quote.expiresAt}`,
          );
        }
        productId = quote.productId;
        initialContext.quotedSubtotalMinor = quote.result.subtotalMinor;
        initialContext.quotedTotalMinor = quote.result.totalMinor;
        initialContext.currency = quote.result.currency;
      }

      if (!productId) {
        throw new HttpError(400, 'MISSING_PRODUCT', 'Either quoteId or productId is required');
      }

      const product = await this.config.storage.getProductById(auth.tenantId, productId);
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

      const workflow = await this.config.storage.getWorkflowById(auth.tenantId, workflowId);
      if (!workflow) {
        throw new HttpError(404, 'WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" not found`);
      }

      const created = createCheckoutSession(workflow, {
        id: this.generateId('sess'),
        productId: product.id,
        quoteId,
        initialContext,
        timestamp: nowIso,
      });

      const effectResult = await executeEffects({
        tenantId: auth.tenantId,
        session: created.session,
        effects: created.effectsToExecute,
        payload: {},
        idempotencyKey,
        timestamp: nowIso,
        storage: this.config.storage,
        payments: this.config.payments,
        eventBus: this.config.eventBus,
        generateId: this.generateId,
        customEffectHandlers: this.config.customEffectHandlers,
      });

      const savedSession = await this.config.storage.saveSession(
        auth.tenantId,
        effectResult.session,
      );

      await this.config.eventBus.publish({
        id: this.generateId('evt'),
        type: 'session.created',
        tenantId: auth.tenantId,
        sessionId: savedSession.id,
        timestamp: nowIso,
        data: {
          currentState: savedSession.currentState,
          status: savedSession.status,
          productId: savedSession.productId,
          quoteId: savedSession.quoteId,
        },
      });

      const actor: WorkflowActor = { id: auth.userId, role: auth.role };
      const responseBody = success({
        session: savedSession,
        currentStep: workflow.states[savedSession.currentState]?.uiStepSchema ?? null,
        availableTransitions: getAvailableTransitions(workflow, savedSession, actor),
        effectsExecuted: effectResult.effectsExecuted,
      });

      if (idempotencyKey) {
        await this.config.storage.saveIdempotencyRecord(auth.tenantId, {
          key: idempotencyKey,
          tenantId: auth.tenantId,
          scope: 'create_session',
          statusCode: 201,
          responseBody,
          createdAt: nowIso,
        });
      }

      return c.json(responseBody, 201);
    });

    // Session retrieval
    this.app.get('/v1/checkout/sessions/:sessionId', async (c) => {
      const auth = c.get('auth');
      const sessionId = c.req.param('sessionId');
      const session = await this.config.storage.getSessionById(auth.tenantId, sessionId);
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
      }

      const workflow = await this.config.storage.getWorkflowById(auth.tenantId, session.workflowId);
      if (!workflow) {
        throw new HttpError(
          404,
          'WORKFLOW_NOT_FOUND',
          `Workflow "${session.workflowId}" not found`,
        );
      }

      const actor: WorkflowActor = { id: auth.userId, role: auth.role };
      return c.json(
        success({
          session,
          currentStep: workflow.states[session.currentState]?.uiStepSchema ?? null,
          availableTransitions: getAvailableTransitions(workflow, session, actor),
        }),
      );
    });

    // Session transition event dispatch
    this.app.post('/v1/checkout/sessions/:sessionId/events', async (c) => {
      const auth = c.get('auth');
      const sessionId = c.req.param('sessionId');
      const idempotencyKey = c.req.header('Idempotency-Key');
      const scope = `session_event:${sessionId}`;

      if (idempotencyKey) {
        const existing = await this.config.storage.getIdempotencyRecord(
          auth.tenantId,
          scope,
          idempotencyKey,
        );
        if (existing) {
          const replayBody =
            isPlainRecord(existing.responseBody) && isPlainRecord(existing.responseBody.data)
              ? {
                  ok: true as const,
                  data: { ...existing.responseBody.data, replayed: true },
                }
              : existing.responseBody;
          c.header('X-Idempotency-Replayed', 'true');
          return c.json(replayBody, existing.statusCode as 200);
        }
      }

      const session = await this.config.storage.getSessionById(auth.tenantId, sessionId);
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
      }

      const workflow = await this.config.storage.getWorkflowById(auth.tenantId, session.workflowId);
      if (!workflow) {
        throw new HttpError(
          404,
          'WORKFLOW_NOT_FOUND',
          `Workflow "${session.workflowId}" not found`,
        );
      }

      const body = await readJsonBody(c);
      const eventName = typeof body.event === 'string' && body.event.length > 0 ? body.event : null;
      if (!eventName) {
        throw new HttpError(
          400,
          'MISSING_EVENT',
          'Request body must include a non-empty event name',
        );
      }
      const payload = isPlainRecord(body.payload) ? body.payload : {};

      const nowIso = this.now();
      const actor: WorkflowActor = { id: auth.userId, role: auth.role };
      const fromState = session.currentState;

      const transitioned = transitionSession(workflow, session, {
        event: eventName,
        actor,
        payload,
        idempotencyKey,
        timestamp: nowIso,
      });

      let finalSession: CheckoutSession = transitioned.session;
      let effectsExecuted: Awaited<ReturnType<typeof executeEffects>>['effectsExecuted'] = [];

      if (!transitioned.replayed) {
        const effectResult = await executeEffects({
          tenantId: auth.tenantId,
          session: transitioned.session,
          effects: transitioned.effectsToExecute,
          payload,
          idempotencyKey,
          timestamp: nowIso,
          storage: this.config.storage,
          payments: this.config.payments,
          eventBus: this.config.eventBus,
          generateId: this.generateId,
          customEffectHandlers: this.config.customEffectHandlers,
        });

        finalSession = await this.config.storage.saveSession(auth.tenantId, effectResult.session);
        effectsExecuted = effectResult.effectsExecuted;

        await this.config.eventBus.publish({
          id: this.generateId('evt'),
          type: 'session.transitioned',
          tenantId: auth.tenantId,
          sessionId: finalSession.id,
          timestamp: nowIso,
          data: {
            event: eventName,
            fromState,
            toState: finalSession.currentState,
            status: finalSession.status,
            actor,
            effectsExecuted,
          },
        });
      }

      if (transitioned.replayed) {
        c.header('X-Idempotency-Replayed', 'true');
      }

      const responseBody = success({
        session: finalSession,
        fromState,
        toState: finalSession.currentState,
        event: eventName,
        currentStep: workflow.states[finalSession.currentState]?.uiStepSchema ?? null,
        availableTransitions: getAvailableTransitions(workflow, finalSession, actor),
        effectsExecuted,
        replayed: transitioned.replayed,
      });

      if (idempotencyKey && !transitioned.replayed) {
        await this.config.storage.saveIdempotencyRecord(auth.tenantId, {
          key: idempotencyKey,
          tenantId: auth.tenantId,
          scope,
          statusCode: 200,
          responseBody,
          createdAt: nowIso,
        });
      }

      return c.json(responseBody, 200);
    });

    // Live operator/driver telemetry ingest
    this.app.post('/v1/checkout/sessions/:sessionId/telemetry', async (c) => {
      const auth = c.get('auth');
      if (auth.role !== 'operator' && auth.role !== 'system' && auth.role !== 'admin') {
        throw new HttpError(
          403,
          'UNAUTHORIZED_ACTOR',
          'Only operator, system, or admin actors may publish session telemetry',
        );
      }

      const sessionId = c.req.param('sessionId');
      const session = await this.config.storage.getSessionById(auth.tenantId, sessionId);
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
      }

      const body = await readJsonBody(c);
      const coordinatesParsed = GeoPointSchema.safeParse(body.coordinates);
      if (!coordinatesParsed.success) {
        throw new KinetixValidationError(
          'Invalid telemetry coordinates',
          coordinatesParsed.error.issues.map((i) => ({
            path: `coordinates.${i.path.join('.')}`,
            message: i.message,
            code: i.code,
          })),
        );
      }

      const telemetryData: Record<string, unknown> = {
        coordinates: coordinatesParsed.data,
        actorId: auth.userId,
        actorRole: auth.role,
      };
      if (typeof body.heading === 'number' && Number.isFinite(body.heading)) {
        telemetryData.heading = body.heading;
      }
      if (typeof body.speedKmh === 'number' && Number.isFinite(body.speedKmh)) {
        telemetryData.speedKmh = body.speedKmh;
      }
      if (typeof body.etaSeconds === 'number' && Number.isFinite(body.etaSeconds)) {
        telemetryData.etaSeconds = body.etaSeconds;
      }

      const event = {
        id: this.generateId('evt'),
        type: 'session.telemetry' as const,
        tenantId: auth.tenantId,
        sessionId: session.id,
        timestamp: this.now(),
        data: telemetryData,
      };
      await this.config.eventBus.publish(event);

      return c.json(success({ event }), 202);
    });

    // Real-time Server-Sent Events stream
    this.app.get('/v1/checkout/sessions/:sessionId/stream', async (c) => {
      const auth = c.get('auth');
      const sessionId = c.req.param('sessionId');
      const session = await this.config.storage.getSessionById(auth.tenantId, sessionId);
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
      }

      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let closed = false;

      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const cleanup = () => {
            if (closed) {
              return;
            }
            closed = true;
            if (unsubscribe) {
              unsubscribe();
              unsubscribe = null;
            }
          };

          const enqueueEvent = (event: {
            id: string;
            type: string;
            timestamp: string;
            sessionId: string;
            tenantId: string;
            data: Record<string, unknown>;
          }) => {
            if (closed) {
              return;
            }
            try {
              controller.enqueue(encoder.encode(formatSseFrame(event)));
            } catch {
              cleanup();
            }
          };

          // Subscribe before sending snapshot so no in-flight transition is missed.
          unsubscribe = this.config.eventBus.subscribe(auth.tenantId, sessionId, (event) => {
            enqueueEvent(event);
          });

          enqueueEvent({
            id: this.generateId('evt'),
            type: 'session.snapshot',
            tenantId: auth.tenantId,
            sessionId: session.id,
            timestamp: this.now(),
            data: { session },
          });

          const signal = c.req.raw.signal;
          if (signal.aborted) {
            cleanup();
            try {
              controller.close();
            } catch {
              // stream already closed
            }
            return;
          }

          signal.addEventListener(
            'abort',
            () => {
              cleanup();
              try {
                controller.close();
              } catch {
                // stream already closed
              }
            },
            { once: true },
          );
        },
        cancel: () => {
          closed = true;
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    });
  }
}

export function createKinetixServer(config: KinetixServerConfig): Kinetix {
  return new Kinetix(config);
}
