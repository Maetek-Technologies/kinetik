import {
  type CheckoutSession,
  GeoPointSchema,
  KinetikValidationError,
  type Product,
  type RuleSet,
  type SessionMetadata,
  type WorkflowActor,
  buildPricingAuditRecord,
  getAvailableTransitions,
  replaySessionPricing,
  sanitizeSessionTelemetry,
  validateRuleSet,
} from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireAdmin, requireNotAuditor } from '../http/guards';
import {
  parseOptionalClientTimestamp,
  parseSessionMetadataPatch,
  readJsonBody,
  requireSameRequest,
  success,
} from '../http/request-parsing';
import { hashRequest } from '../services/request-hash';
import { withoutPending } from '../services/transition-runner';
import { isPlainRecord } from '../util';

/** One session: retrieval, audit, replay, metadata, payment confirmation, events, telemetry. */
export function registerSessionActionRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Session retrieval
  app.get('/v1/checkout/sessions/:sessionId', async (c) => {
    const auth = c.get('auth');
    const sessionId = c.req.param('sessionId');
    const session = await deps.access.loadSession(auth, sessionId, 'read');
    return c.json(success(await deps.sessions.describeSession(auth, session)));
  });

  // Exportable quote-vs-charge pricing audit record (canonical SHA-256 digest + optional HMAC)
  app.get('/v1/checkout/sessions/:sessionId/audit', async (c) => {
    const auth = c.get('auth');
    const sessionId = c.req.param('sessionId');
    const session = withoutPending(await deps.access.loadSession(auth, sessionId, 'read'));
    if (!session.quoteId) {
      throw new HttpError(
        404,
        'QUOTE_NOT_FOUND',
        `Checkout session "${sessionId}" has no associated quote to audit`,
      );
    }
    const quote = await deps.config.storage.getQuoteById(auth.tenantId, session.quoteId);
    if (!quote) {
      throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${session.quoteId}" not found`);
    }
    const audit = await buildPricingAuditRecord({
      session,
      quote,
      signingSecret: deps.config.auditSigningSecret,
      signingKeyId: deps.config.auditSigningKeyId,
      generatedAt: deps.now(),
    });
    return c.json(success({ audit }));
  });

  // Admin deterministic price-trace replay & candidate ruleset diff
  app.post('/v1/admin/sessions/:sessionId/replay', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const sessionId = c.req.param('sessionId');
    const rawSession = await deps.config.storage.getSessionById(auth.tenantId, sessionId);
    if (!rawSession) {
      throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
    }
    const session = sanitizeSessionTelemetry(rawSession, {
      allowUnassignedOperator: deps.settings.allowUnassignedOperatorTelemetry,
    });
    if (!session.quoteId) {
      throw new HttpError(
        404,
        'QUOTE_NOT_FOUND',
        `Checkout session "${sessionId}" has no associated quote to replay`,
      );
    }
    const quote = await deps.config.storage.getQuoteById(auth.tenantId, session.quoteId);
    if (!quote) {
      throw new HttpError(404, 'QUOTE_NOT_FOUND', `Quote "${session.quoteId}" not found`);
    }
    const product = await deps.config.storage.getProductById(auth.tenantId, quote.productId);
    if (!product) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Product "${quote.productId}" not found`);
    }
    const pinnedRuleSet =
      (await deps.config.storage.getRuleSetVersion(
        auth.tenantId,
        quote.ruleSetId,
        quote.ruleSetVersion,
      )) ?? (await deps.config.storage.getRuleSetById(auth.tenantId, quote.ruleSetId));
    if (!pinnedRuleSet) {
      throw new HttpError(
        404,
        'RULESET_NOT_FOUND',
        `RuleSet "${quote.ruleSetId}" v${quote.ruleSetVersion} not found`,
      );
    }

    let body: Record<string, unknown> = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
      }
      if (!isPlainRecord(parsed)) {
        throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
      }
      body = parsed;
    }

    let candidateRuleSet: ReturnType<typeof validateRuleSet> | undefined;
    if (isPlainRecord(body.candidateRuleSet)) {
      candidateRuleSet = validateRuleSet({
        ...body.candidateRuleSet,
        tenantId: auth.tenantId,
      });
    } else if (typeof body.candidateRuleSetId === 'string' && body.candidateRuleSetId.length > 0) {
      const version =
        typeof body.candidateRuleSetVersion === 'number' &&
        Number.isInteger(body.candidateRuleSetVersion) &&
        body.candidateRuleSetVersion > 0
          ? body.candidateRuleSetVersion
          : undefined;
      const loaded = version
        ? await deps.config.storage.getRuleSetVersion(
            auth.tenantId,
            body.candidateRuleSetId,
            version,
          )
        : await deps.config.storage.getRuleSetById(auth.tenantId, body.candidateRuleSetId);
      if (!loaded) {
        throw new HttpError(
          404,
          'RULESET_NOT_FOUND',
          `Candidate ruleset "${body.candidateRuleSetId}"${version ? ` v${version}` : ''} not found`,
        );
      }
      candidateRuleSet = loaded;
    }

    const replay = replaySessionPricing({
      session: withoutPending(session),
      quote,
      product,
      pinnedRuleSet,
      ...(candidateRuleSet ? { candidateRuleSet } : {}),
    });
    return c.json(success({ replay }));
  });

  // Admin session metadata merge/replace (CAS-safe, preserves pendingTransition & latestTelemetry)
  app.patch('/v1/admin/sessions/:sessionId/metadata', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const sessionId = c.req.param('sessionId');
    const body = await readJsonBody(c);
    const { mode, entries } = parseSessionMetadataPatch(body);

    const maxCasRetries = 3;
    for (let attempt = 0; attempt <= maxCasRetries; attempt += 1) {
      const existing = await deps.config.storage.getSessionById(auth.tenantId, sessionId);
      if (!existing) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', `Checkout session "${sessionId}" not found`);
      }
      // A tag moves the revision, which would make a running transition lose its commit after
      // its effects (a charge, say) already happened. The transition goes first.
      if (existing.pendingTransition) {
        throw new HttpError(
          409,
          'SESSION_TRANSITION_IN_PROGRESS',
          `Checkout session "${sessionId}" has an unfinished "${existing.pendingTransition.event ?? 'create'}" transition; tag it once that has finished`,
          { details: { event: existing.pendingTransition.event ?? null } },
        );
      }

      const nextMetadata: SessionMetadata =
        mode === 'replace' ? {} : { ...(existing.metadata ?? {}) };
      for (const [key, value] of entries) {
        if (value === null) {
          delete nextMetadata[key];
        } else {
          nextMetadata[key] = value;
        }
      }

      const { metadata: _previousMetadata, ...rest } = existing;
      const expectedRevision = existing.revision ?? 0;
      const updated: CheckoutSession = {
        ...rest,
        ...(Object.keys(nextMetadata).length > 0 ? { metadata: nextMetadata } : {}),
        revision: expectedRevision + 1,
        updatedAt: deps.now(),
      };

      const saved = await deps.config.storage.compareAndSaveSession(
        auth.tenantId,
        updated,
        expectedRevision,
      );
      if (saved) {
        const previousMetadata = existing.metadata ?? {};
        const changedKeys = Array.from(
          new Set([...Object.keys(previousMetadata), ...Object.keys(nextMetadata)]),
        )
          .filter((key) => previousMetadata[key] !== nextMetadata[key])
          .sort();
        // The trace of a tag: who changed which keys, live for boards and for any audit sink.
        await deps.config.eventBus.publish({
          id: deps.generateId('evt'),
          type: 'session.metadata_updated',
          tenantId: auth.tenantId,
          sessionId,
          timestamp: updated.updatedAt,
          data: {
            metadata: nextMetadata,
            changedKeys,
            mode,
            actorId: auth.userId,
            actorRole: auth.role,
          },
        });
        return c.json(
          success({
            session: sanitizeSessionTelemetry(withoutPending(updated), {
              allowUnassignedOperator: deps.settings.allowUnassignedOperatorTelemetry,
            }),
          }),
        );
      }
    }

    throw new HttpError(409, 'SESSION_CONFLICT', 'Session was modified concurrently; please retry');
  });

  // Finishes a transition after the customer has authenticated its payment
  app.post('/v1/checkout/sessions/:sessionId/payment/confirm', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    const session = await deps.access.loadSession(auth, c.req.param('sessionId'), 'event');
    const pending = session.pendingTransition;
    if (!pending) {
      // Nothing to do, or a webhook got here first.
      return c.json(success(await deps.sessions.describeSession(auth, session)));
    }
    if (pending.lastFailure === 'definitive') {
      throw new HttpError(
        409,
        'TRANSITION_PENDING',
        `The "${pending.event ?? 'create'}" transition failed; send it again with a valid payment`,
        { details: { event: pending.event } },
      );
    }
    const finished = await deps.transitions.finishPending(session, pending);
    return c.json(success(await deps.sessions.describeSession(auth, finished)));
  });

  // Session transition event dispatch
  app.post('/v1/checkout/sessions/:sessionId/events', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    const sessionId = c.req.param('sessionId');
    const idempotencyKey = c.req.header('Idempotency-Key');
    const scope = `session_event:${sessionId}:${auth.userId}`;
    const scopedEventKey = idempotencyKey ? `${auth.userId}:${idempotencyKey}` : undefined;

    // The body is read first so that `authorizeSession` can judge the event and its payload.
    const body = await readJsonBody(c);
    const eventName = typeof body.event === 'string' && body.event.length > 0 ? body.event : null;
    const payload = isPlainRecord(body.payload) ? body.payload : {};
    const session = await deps.access.loadSession(auth, sessionId, 'event', {
      ...(eventName !== null ? { event: eventName } : {}),
      payload,
    });
    const { clientTimestamp, clientTimestampSkewed } = parseOptionalClientTimestamp(
      body.clientTimestamp,
      deps.now(),
      deps.settings.maxClientTimestampFutureSkewSeconds,
      deps.settings.clientTimestampFuturePolicy,
    );
    const requestHash = await hashRequest(auth.userId, body);

    if (idempotencyKey) {
      const existing = await deps.config.storage.getIdempotencyRecord(
        auth.tenantId,
        scope,
        idempotencyKey,
      );
      if (existing) {
        requireSameRequest(existing.requestHash, requestHash);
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

    const workflow = await deps.workflows.loadSessionWorkflow(session);

    if (!eventName) {
      throw new HttpError(400, 'MISSING_EVENT', 'Request body must include a non-empty event name');
    }
    const actor: WorkflowActor = { id: auth.userId, role: auth.role };

    const {
      session: finalSession,
      fromState,
      effectsExecuted,
      replayed,
      timestamp: nowIso,
    } = await deps.transitions.dispatchEventInternal({
      auth,
      session,
      workflow,
      eventName,
      payload,
      ...(clientTimestamp !== undefined ? { clientTimestamp } : {}),
      ...(clientTimestampSkewed ? { clientTimestampSkewed: true } : {}),
      scopedEventKey,
      requestHash,
    });

    if (replayed) {
      c.header('X-Idempotency-Replayed', 'true');
    }

    const responseBody = success({
      session: finalSession,
      fromState,
      toState: finalSession.currentState,
      event: eventName,
      currentStep: workflow.states[finalSession.currentState]?.uiStepSchema ?? null,
      availableTransitions: getAvailableTransitions(
        workflow,
        finalSession,
        actor,
        undefined,
        nowIso,
      ),
      effectsExecuted,
      replayed,
    });

    if (idempotencyKey && !replayed) {
      await deps.config.storage.saveIdempotencyRecord(auth.tenantId, {
        key: idempotencyKey,
        tenantId: auth.tenantId,
        scope,
        requestHash,
        statusCode: 200,
        responseBody,
        createdAt: nowIso,
      });
    }

    return c.json(responseBody, 200);
  });

  // Live operator/driver telemetry ingest
  app.post('/v1/checkout/sessions/:sessionId/telemetry', async (c) => {
    const auth = c.get('auth');
    if (auth.role !== 'operator' && auth.role !== 'system' && auth.role !== 'admin') {
      throw new HttpError(
        403,
        'UNAUTHORIZED_ACTOR',
        'Only operator, system, or admin actors may publish session telemetry',
      );
    }

    const sessionId = c.req.param('sessionId');
    const session = await deps.access.loadSession(auth, sessionId, 'telemetry');

    const body = await readJsonBody(c);
    const timestamp = deps.now();
    const { clientTimestamp, clientTimestampSkewed } = parseOptionalClientTimestamp(
      body.clientTimestamp,
      timestamp,
      deps.settings.maxClientTimestampFutureSkewSeconds,
      deps.settings.clientTimestampFuturePolicy,
    );
    const coordinatesParsed = GeoPointSchema.safeParse(body.coordinates);
    if (!coordinatesParsed.success) {
      throw new KinetikValidationError(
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

    const telemetrySnapshot = {
      timestamp,
      ...(clientTimestamp !== undefined ? { clientTimestamp } : {}),
      ...(clientTimestampSkewed ? { clientTimestampSkewed: true } : {}),
      data: telemetryData,
    };
    const reportTelemetryPersistenceError = (err: unknown): void => {
      deps.notifyOnError(err, {
        method: c.req.method,
        path: c.req.path,
        tenantId: auth.tenantId,
      });
    };
    if (deps.config.storage.saveSessionTelemetry) {
      await deps.config.storage
        .saveSessionTelemetry(auth.tenantId, session.id, telemetrySnapshot, {
          requireAssignedOperator: !deps.settings.allowUnassignedOperatorTelemetry,
        })
        .catch(reportTelemetryPersistenceError);
    } else if (!session.pendingTransition) {
      const expectedRevision = session.revision ?? 0;
      await deps.config.storage
        .compareAndSaveSession(
          auth.tenantId,
          {
            ...session,
            revision: expectedRevision + 1,
            latestTelemetry: telemetrySnapshot,
          },
          expectedRevision,
        )
        .catch((err) => {
          reportTelemetryPersistenceError(err);
          return false;
        });
    }

    const event = {
      id: deps.generateId('evt'),
      type: 'session.telemetry' as const,
      tenantId: auth.tenantId,
      sessionId: session.id,
      timestamp,
      data: telemetryData,
    };
    await deps.config.eventBus.publish(event);

    return c.json(success({ event }), 202);
  });
}
