import type { CheckoutSession, CheckoutWorkflow, KinetikStreamEvent } from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { isStaleOperatorTelemetryEvent } from '../services/operator-assignment';
import { stripClientSecret } from '../services/session-summary';
import { withoutPending } from '../services/transition-runner';
import type { SharedTenantEventEnvelope } from '../streams/stream-service';
import { isAuditReadRole, isBackOfficeRole } from '../types';

/** Server-Sent Events streams for a session, a tenant, and an operator. */
export function registerStreamRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Real-time Server-Sent Events stream
  app.get('/v1/checkout/sessions/:sessionId/stream', async (c) => {
    const auth = c.get('auth');
    const sessionId = c.req.param('sessionId');
    const loadedSession = withoutPending(await deps.access.loadSession(auth, sessionId, 'stream'));
    const [session = loadedSession] = await deps.quotes.hydrateSessionQuoteSummaries(
      auth.tenantId,
      [loadedSession],
    );
    const needsLiveAuthCheck =
      Boolean(deps.config.authorizeSession) ||
      (auth.role === 'operator' && deps.config.operatorSessionAccess !== 'tenant_wide');
    const sanitizeEvent = (event: KinetikStreamEvent): KinetikStreamEvent =>
      auth.role === 'customer'
        ? event
        : {
            ...event,
            data: stripClientSecret(event.data) as Record<string, unknown>,
          };
    const snapshotData =
      auth.role === 'customer'
        ? { session }
        : { session: stripClientSecret(session) as CheckoutSession };

    return deps.streams.openAuthBoundSseStream(c, auth, sessionId, (writer) => {
      if (!needsLiveAuthCheck) {
        let closed = false;
        const pendingQueue: SharedTenantEventEnvelope[] = [];
        let checking = false;
        let lookupFailed = false;

        const drainQueue = async () => {
          if (checking || closed) {
            return;
          }
          checking = true;
          try {
            while (!closed && pendingQueue.length > 0) {
              const envelope = pendingQueue.shift();
              if (!envelope) {
                continue;
              }
              const next = envelope.event;
              if (next.type === 'session.telemetry' && next.data.actorRole === 'operator') {
                let latest: CheckoutSession | null = null;
                try {
                  // One read per position, shared by every viewer of this ride.
                  latest = await envelope.getSession();
                  lookupFailed = false;
                } catch (error) {
                  // Fail closed so stale operator telemetry is never leaked on lookup failure. The
                  // next position replaces this one, so the stream stays open for other events, and
                  // an outage is reported once instead of for every position.
                  if (!closed && !lookupFailed) {
                    deps.streams.reportStreamError(c, auth, error);
                  }
                  lookupFailed = true;
                }
                if (closed) {
                  return;
                }
                if (
                  !latest ||
                  isStaleOperatorTelemetryEvent(
                    next,
                    latest,
                    deps.settings.allowUnassignedOperatorTelemetry,
                  )
                ) {
                  continue;
                }
              }
              writer.sendEvent(sanitizeEvent(next));
            }
          } finally {
            checking = false;
            if (!closed && pendingQueue.length > 0) {
              void drainQueue();
            }
          }
        };

        // Subscribe before sending snapshot so no in-flight transition is missed.
        const unsub = deps.streams.subscribeSessionShared(auth.tenantId, sessionId, (envelope) => {
          if (closed) {
            return;
          }
          const { event } = envelope;
          if (
            !checking &&
            pendingQueue.length === 0 &&
            !(event.type === 'session.telemetry' && event.data.actorRole === 'operator')
          ) {
            writer.sendEvent(sanitizeEvent(event));
            return;
          }
          pendingQueue.push(envelope);
          void drainQueue();
        });

        writer.sendEvent({
          id: deps.generateId('evt'),
          type: 'session.snapshot',
          tenantId: auth.tenantId,
          sessionId: session.id,
          timestamp: deps.now(),
          data: snapshotData,
        });

        return () => {
          closed = true;
          pendingQueue.length = 0;
          unsub();
        };
      }

      let closed = false;
      const workflowCache = new Map<string, CheckoutWorkflow | null>();
      const eventQueue: SharedTenantEventEnvelope[] = [];
      let draining = false;
      let lastAuthorizedSession: CheckoutSession = session;

      // A failed check is not a refusal: nothing is said about the ride, and the client reconnects.
      const fail = (error: unknown) => {
        if (closed) {
          return;
        }
        deps.streams.reportStreamError(c, auth, error);
        writer.close();
      };

      const closeRevoked = async (event: KinetikStreamEvent, latest: CheckoutSession | null) => {
        if (closed) {
          return;
        }
        let unavailable: KinetikStreamEvent | null = null;
        if (latest) {
          try {
            unavailable = await deps.streams.buildOperatorUnavailableEvent(
              auth,
              event,
              latest,
              workflowCache,
            );
          } catch (error) {
            fail(error);
            return;
          }
        }
        if (closed) {
          return;
        }
        if (
          unavailable === null &&
          auth.role === 'operator' &&
          deps.config.operatorSessionAccess !== 'tenant_wide' &&
          event.type !== 'session.transitioned'
        ) {
          let authorized = false;
          try {
            authorized = await deps.access.askSessionHook({
              auth,
              session: lastAuthorizedSession,
              action: 'stream',
            });
          } catch (error) {
            fail(error);
            return;
          }
          if (authorized) {
            unavailable = {
              id: event.id,
              type: 'session.unavailable',
              tenantId: auth.tenantId,
              sessionId,
              timestamp: event.timestamp,
              data: {
                sessionId,
                fromState: lastAuthorizedSession.currentState,
                ...(latest ? { toState: latest.currentState } : {}),
              },
            };
          }
        }
        if (closed) {
          return;
        }
        if (unavailable) {
          writer.sendEvent(unavailable);
        }
        closed = true;
        eventQueue.length = 0;
        writer.close();
      };

      const processQueue = async () => {
        if (draining || closed) {
          return;
        }
        draining = true;
        try {
          while (!closed && eventQueue.length > 0) {
            const envelope = eventQueue.shift();
            if (!envelope) {
              continue;
            }
            const next = envelope.event;
            let latest: CheckoutSession | null = null;
            let allowed = false;
            try {
              // One read per event shared by all viewers; each viewer applies its own check.
              latest = await envelope.getSession();
              if (latest) {
                allowed = await deps.access.canAccessSession(auth, latest, 'stream', workflowCache);
              }
            } catch (error) {
              fail(error);
              return;
            }
            if (closed) {
              return;
            }
            if (!allowed) {
              await closeRevoked(next, latest);
              return;
            }
            if (latest) {
              lastAuthorizedSession = withoutPending(latest);
            }
            if (
              latest &&
              isStaleOperatorTelemetryEvent(
                next,
                latest,
                deps.settings.allowUnassignedOperatorTelemetry,
              )
            ) {
              continue;
            }
            writer.sendEvent(sanitizeEvent(next));
          }
        } finally {
          draining = false;
          if (!closed && eventQueue.length > 0) {
            void processQueue();
          }
        }
      };

      // Subscribe before sending snapshot so no in-flight transition is missed.
      const unsub = deps.streams.subscribeSessionShared(auth.tenantId, sessionId, (envelope) => {
        if (closed) {
          return;
        }
        eventQueue.push(envelope);
        void processQueue();
      });

      writer.sendEvent({
        id: deps.generateId('evt'),
        type: 'session.snapshot',
        tenantId: auth.tenantId,
        sessionId: session.id,
        timestamp: deps.now(),
        data: snapshotData,
      });

      return () => {
        closed = true;
        eventQueue.length = 0;
        unsub();
      };
    });
  });

  // Real-time tenant-wide Server-Sent Events stream for admin/system/auditor callers
  app.get('/v1/admin/events/stream', async (c) => {
    const auth = c.get('auth');
    if (!isAuditReadRole(auth.role)) {
      throw new HttpError(
        403,
        'ADMIN_REQUIRED',
        'This endpoint requires the admin, system, or auditor role',
      );
    }

    return deps.streams.createTenantSseStream(c, auth, 'admin');
  });

  // Real-time isolated Server-Sent Events stream for operators (and back-office roles)
  app.get('/v1/operator/events/stream', async (c) => {
    const auth = c.get('auth');
    if (auth.role !== 'operator' && !isBackOfficeRole(auth.role)) {
      throw new HttpError(
        403,
        'OPERATOR_REQUIRED',
        'This endpoint requires the operator, admin, or system role',
      );
    }

    return deps.streams.createTenantSseStream(c, auth, 'operator');
  });
}
