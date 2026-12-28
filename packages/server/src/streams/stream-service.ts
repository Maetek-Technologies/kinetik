import type { CheckoutSession, CheckoutWorkflow, KinetikStreamEvent } from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HookFaultError } from '../errors';
import type { AppContext } from '../http/app-types';
import { parseEventTypesQuery } from '../http/request-parsing';
import {
  getPreviousOperatorId,
  hasExecutedAssignOperator,
  isStaleOperatorTelemetryEvent,
  isStateClaimableByOperator,
} from '../services/operator-assignment';
import type { QuoteService } from '../services/quote-service';
import type { SessionAccess } from '../services/session-access';
import { stripClientSecret, toCompactSessionSummary } from '../services/session-summary';
import { withoutPending } from '../services/transition-runner';
import type { WorkflowLookup } from '../services/workflow-lookup';
import type { KinetikAuthContext } from '../types';
import { type SseStreamWriter, createSseResponse } from './sse';

/** Longest delay `setTimeout` accepts. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface SharedTenantEventEnvelope {
  event: KinetikStreamEvent;
  /** Lazily fetches the session at most once across all operator listeners for this event. */
  getSession: () => Promise<CheckoutSession | null>;
}

interface TenantEventHub {
  listeners: Set<(envelope: SharedTenantEventEnvelope) => void>;
  unsubscribe: () => void;
}

const DEFAULT_SSE_KEEP_ALIVE_MS = 15_000;

const SNAPSHOT_SESSION_LIMIT = 200;

const SNAPSHOT_MAX_PAGE_SCANS = 10;

/** A snapshot gives up when `authorizeSession` fails this often before its first answer. */
const MAX_UNANSWERED_CHECKS = 3;

/**
 * How long a feed that failed before its first frame stays open. Clients published before this rule reconnect 250 ms
 * after every end of a 200 response, so an immediate end would make them hammer a failing server.
 */
const FAILED_OPEN_MIN_MS = 2000;
const FAILED_OPEN_SPREAD_MS = 2000;

/** State of one open tenant or operator feed. */
interface FeedState {
  closed: boolean;
  /** The last session `authorizeSession` answered for; asking again shows if it still works. */
  lastAnswered?: CheckoutSession;
  /** Tells `onError` about a failure that the feed survives. */
  report: (error: unknown) => void;
}

/** What the stream machinery needs from the rest of the server. */
export type StreamServiceDependencies = Pick<
  ServerBase,
  'config' | 'now' | 'generateId' | 'settings' | 'notifyOnError'
> & {
  workflows: Pick<WorkflowLookup, 'resolveWorkflowCached'>;
  quotes: Pick<QuoteService, 'hydrateSessionQuoteSummaries'>;
  access: Pick<SessionAccess, 'canAccessSession' | 'askSessionHook'>;
};

/** Shared event-bus hubs, credential-bound SSE streams, and the tenant and operator feeds. */
export class StreamService {
  private readonly tenantHubs = new Map<string, TenantEventHub>();
  /** One event-bus subscription and one session read per event for all viewers of a ride. */
  private readonly sessionHubs = new Map<string, TenantEventHub>();
  private readonly tenantWorkflowCache = new Map<string, CheckoutWorkflow | null>();

  constructor(private readonly deps: StreamServiceDependencies) {}

  private createEventEnvelope(
    tenantId: string,
    event: KinetikStreamEvent,
  ): SharedTenantEventEnvelope {
    let sessionPromise: Promise<CheckoutSession | null> | undefined;
    return {
      event,
      getSession: () => {
        if (!sessionPromise) {
          sessionPromise = this.deps.config.storage.getSessionById(tenantId, event.sessionId);
        }
        return sessionPromise;
      },
    };
  }

  /**
   * Registers a listener on a hub that holds a single event-bus subscription for its key and
   * hands every listener the same envelope, so the session is read at most once per event however
   * many streams are open on this server instance.
   */
  private subscribeShared(
    hubs: Map<string, TenantEventHub>,
    key: string,
    tenantId: string,
    subscribeBus: (handler: (event: KinetikStreamEvent) => void) => () => void,
    listener: (envelope: SharedTenantEventEnvelope) => void,
  ): () => void {
    let hub = hubs.get(key);
    if (!hub) {
      const listeners = new Set<(envelope: SharedTenantEventEnvelope) => void>();
      listeners.add(listener);
      const unsubscribe = subscribeBus((event) => {
        const envelope = this.createEventEnvelope(tenantId, event);
        // Snapshot listeners so synchronous add/remove during dispatch cannot skip entries.
        for (const entry of Array.from(listeners)) {
          if (!listeners.has(entry)) {
            continue;
          }
          entry(envelope);
        }
      });
      hub = { listeners, unsubscribe };
      hubs.set(key, hub);
    } else {
      hub.listeners.add(listener);
    }

    const ownedHub = hub;
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      const currentHub = hubs.get(key);
      if (currentHub !== ownedHub) {
        return;
      }
      currentHub.listeners.delete(listener);
      if (currentHub.listeners.size === 0) {
        hubs.delete(key);
        currentHub.unsubscribe();
      }
    };
  }

  private subscribeTenantShared(
    tenantId: string,
    listener: (envelope: SharedTenantEventEnvelope) => void,
  ): () => void {
    return this.subscribeShared(
      this.tenantHubs,
      tenantId,
      tenantId,
      (handler) => this.deps.config.eventBus.subscribeTenant(tenantId, handler),
      listener,
    );
  }

  /** All viewers of one ride on this instance share a subscription and one read per event. */
  subscribeSessionShared(
    tenantId: string,
    sessionId: string,
    listener: (envelope: SharedTenantEventEnvelope) => void,
  ): () => void {
    return this.subscribeShared(
      this.sessionHubs,
      JSON.stringify([tenantId, sessionId]),
      tenantId,
      (handler) => this.deps.config.eventBus.subscribe(tenantId, sessionId, handler),
      listener,
    );
  }

  /**
   * Ends a stream when the credential it was opened with stops being valid: at `auth.expiresAt`,
   * or when `revalidateStreamAuth` says so. The client gets a final `stream.auth_expired` frame,
   * the stream closes, and the client reconnects with a fresh credential. Returns the cleanup that
   * clears both timers.
   */
  private guardStreamAuth(
    auth: KinetikAuthContext,
    frameSessionId: string,
    writer: SseStreamWriter,
  ): () => void {
    let stopped = false;
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    let recheckTimer: ReturnType<typeof setInterval> | null = null;

    const stop = () => {
      stopped = true;
      if (expiryTimer !== null) {
        clearTimeout(expiryTimer);
        expiryTimer = null;
      }
      if (recheckTimer !== null) {
        clearInterval(recheckTimer);
        recheckTimer = null;
      }
    };

    const end = (reason: 'expired' | 'revoked') => {
      if (stopped) {
        return;
      }
      stop();
      writer.sendNotice({
        id: this.deps.generateId('evt'),
        type: 'stream.auth_expired',
        tenantId: auth.tenantId,
        sessionId: frameSessionId,
        timestamp: this.deps.now(),
        data: {
          reason,
          ...(reason === 'expired' && auth.expiresAt !== undefined
            ? { expiresAt: auth.expiresAt }
            : {}),
        },
      });
      writer.close();
    };

    const expiresAtMs = auth.expiresAt !== undefined ? Date.parse(auth.expiresAt) : Number.NaN;
    if (Number.isFinite(expiresAtMs)) {
      const serverNowMs = Date.parse(this.deps.now());
      const remainingAtOpen =
        expiresAtMs - (Number.isFinite(serverNowMs) ? serverNowMs : Date.now());
      const deadline = Date.now() + Math.max(0, remainingAtOpen);
      const arm = () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          end('expired');
          return;
        }
        const timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_DELAY_MS));
        (timer as { unref?: () => void }).unref?.();
        expiryTimer = timer;
      };
      // Always asynchronous, so a stream never closes before its response exists.
      const timer = setTimeout(arm, Math.min(Math.max(0, remainingAtOpen), MAX_TIMER_DELAY_MS));
      (timer as { unref?: () => void }).unref?.();
      expiryTimer = timer;
    }

    const { revalidateStreamAuth, streamAuthRecheckSeconds } = this.deps.config;
    if (revalidateStreamAuth && streamAuthRecheckSeconds !== undefined) {
      let checking = false;
      const timer = setInterval(() => {
        if (stopped || checking) {
          return;
        }
        checking = true;
        Promise.resolve()
          .then(() => revalidateStreamAuth(auth))
          .then(
            (stillValid) => {
              checking = false;
              if (!stillValid) {
                end('revoked');
              }
            },
            () => {
              // Fail closed: an unanswered check must not keep a stream open.
              checking = false;
              end('revoked');
            },
          );
      }, streamAuthRecheckSeconds * 1000);
      (timer as { unref?: () => void }).unref?.();
      recheckTimer = timer;
    }

    return stop;
  }

  /** An SSE response whose lifetime is bound to the caller's credential. */
  openAuthBoundSseStream(
    c: AppContext,
    auth: KinetikAuthContext,
    frameSessionId: string,
    subscribe: (writer: SseStreamWriter) => () => void,
  ): Response {
    const keepAliveMs = this.deps.config.sseKeepAliveMs ?? DEFAULT_SSE_KEEP_ALIVE_MS;
    return createSseResponse(c.req.raw.signal, keepAliveMs, (writer) => {
      const unsubscribe = subscribe(writer);
      const stopGuard = this.guardStreamAuth(auth, frameSessionId, writer);
      return () => {
        stopGuard();
        unsubscribe();
      };
    });
  }

  /** Tells `onError` about a failure behind an open stream, which has no response to carry it. */
  reportStreamError(c: AppContext, auth: KinetikAuthContext, error: unknown): void {
    this.deps.notifyOnError(error instanceof HookFaultError ? error.cause : error, {
      method: c.req.method,
      path: c.req.path,
      tenantId: auth.tenantId,
    });
  }

  private canStreamSession(
    auth: KinetikAuthContext,
    session: CheckoutSession,
    workflowCache: Map<string, CheckoutWorkflow | null>,
    feed: FeedState,
  ): Promise<boolean> {
    return this.deps.access.canAccessSession(auth, session, 'stream', workflowCache, undefined, {
      answered: () => {
        feed.lastAnswered = session;
      },
    });
  }

  /**
   * Decides what goes out in place of an event whose check failed. While `authorizeSession` still
   * answers for the last session it answered for, the event is checked once more and then skipped:
   * ending the feed would make every client reconnect to the same failure for ever. Otherwise a
   * new snapshot takes the place of the event, or throws and so ends the feed.
   */
  private async recoverFromHookFault(
    auth: KinetikAuthContext,
    error: unknown,
    sessionId: string,
    workflowCache: Map<string, CheckoutWorkflow | null>,
    feed: FeedState,
    check: () => Promise<KinetikStreamEvent | null>,
  ): Promise<KinetikStreamEvent | null> {
    if (!(error instanceof HookFaultError)) {
      throw error;
    }
    const known = feed.lastAnswered;
    feed.lastAnswered = undefined;
    try {
      if (known && known.id !== sessionId) {
        await this.canStreamSession(auth, known, workflowCache, feed);
      }
      if (feed.lastAnswered) {
        return await check();
      }
    } catch (repeated) {
      if (!(repeated instanceof HookFaultError)) {
        throw repeated;
      }
      if (feed.lastAnswered) {
        feed.report(repeated);
        return null;
      }
    }
    return this.buildCompactTenantSnapshot(auth, 'truncated', 'operator', workflowCache, feed, {
      sessionId,
      error,
    });
  }

  private async buildCompactTenantSnapshot(
    auth: KinetikAuthContext,
    reason: 'initial' | 'truncated',
    mode: 'admin' | 'operator',
    workflowCache: Map<string, CheckoutWorkflow | null>,
    feed: FeedState,
    /** The failed event this snapshot replaces, to be reported with the sessions left out. */
    replaced?: { sessionId: string; error: unknown },
  ): Promise<KinetikStreamEvent | null> {
    const visibleSessions: CheckoutSession[] = [];
    let hasMore = false;

    if (mode === 'admin') {
      const page = await this.deps.config.storage.listSessionsPage(auth.tenantId, {
        limit: SNAPSHOT_SESSION_LIMIT,
      });
      if (feed.closed) {
        return null;
      }
      visibleSessions.push(...page.sessions);
      hasMore = page.nextCursor !== null;
    } else {
      const failures = new Map<string, unknown>();
      let pageCursor: string | undefined;
      for (let scan = 0; scan < SNAPSHOT_MAX_PAGE_SCANS; scan += 1) {
        if (feed.closed) {
          return null;
        }
        const page = await this.deps.config.storage.listSessionsPage(auth.tenantId, {
          limit: SNAPSHOT_SESSION_LIMIT,
          cursor: pageCursor,
        });
        for (const session of page.sessions) {
          if (feed.closed) {
            return null;
          }
          let allowed = false;
          try {
            allowed = await this.canStreamSession(auth, session, workflowCache, feed);
          } catch (error) {
            if (!(error instanceof HookFaultError)) {
              throw error;
            }
            failures.set(session.id, error);
            if (!feed.lastAnswered && failures.size >= MAX_UNANSWERED_CHECKS) {
              throw error;
            }
          }
          if (allowed) {
            if (visibleSessions.length < SNAPSHOT_SESSION_LIMIT) {
              visibleSessions.push(session);
            } else {
              hasMore = true;
              break;
            }
          }
        }
        if (hasMore || page.nextCursor === null) {
          break;
        }
        if (scan === SNAPSHOT_MAX_PAGE_SCANS - 1) {
          hasMore = true;
        }
        pageCursor = page.nextCursor;
      }

      const [firstFailure] = failures.values();
      if (firstFailure && !feed.lastAnswered) {
        throw firstFailure;
      }
      if (replaced && !failures.has(replaced.sessionId)) {
        failures.set(replaced.sessionId, replaced.error);
      }
      for (const error of failures.values()) {
        feed.report(error);
      }
    }

    if (feed.closed) {
      return null;
    }
    const hydratedSessions = await this.deps.quotes.hydrateSessionQuoteSummaries(
      auth.tenantId,
      visibleSessions,
    );
    if (feed.closed) {
      return null;
    }
    const compactSessions = hydratedSessions.map((session) =>
      toCompactSessionSummary(session, this.deps.settings.allowUnassignedOperatorTelemetry),
    );
    return {
      id: this.deps.generateId('evt'),
      type: 'tenant.snapshot',
      tenantId: auth.tenantId,
      sessionId: '*',
      timestamp: this.deps.now(),
      data: {
        reason,
        truncated: reason === 'truncated',
        sessions: compactSessions,
        hasMore,
      },
    };
  }

  async buildOperatorUnavailableEvent(
    auth: KinetikAuthContext,
    event: KinetikStreamEvent,
    postTransitionSession: CheckoutSession,
    workflowCache: Map<string, CheckoutWorkflow | null>,
  ): Promise<KinetikStreamEvent | null> {
    if (
      auth.role !== 'operator' ||
      event.type !== 'session.transitioned' ||
      this.deps.config.operatorSessionAccess === 'tenant_wide' ||
      typeof event.data.fromState !== 'string' ||
      typeof event.data.toState !== 'string'
    ) {
      return null;
    }

    const fromState = event.data.fromState;
    const toState = event.data.toState;
    const previousOperatorId = getPreviousOperatorId(event.data);
    const wasAssignedToCaller = previousOperatorId === auth.userId;
    const workflow =
      !wasAssignedToCaller || this.deps.config.authorizeSession
        ? await this.deps.workflows.resolveWorkflowCached(postTransitionSession, workflowCache)
        : null;
    const wasOpenOfferLost =
      previousOperatorId === undefined &&
      isStateClaimableByOperator(workflow, fromState) &&
      (!isStateClaimableByOperator(workflow, toState) || hasExecutedAssignOperator(event.data));

    if (!wasAssignedToCaller && !wasOpenOfferLost) {
      return null;
    }

    if (this.deps.config.authorizeSession) {
      const base = withoutPending(postTransitionSession);
      let preSession: CheckoutSession;
      if (previousOperatorId !== undefined) {
        preSession = {
          ...base,
          currentState: fromState,
          status: workflow?.states[fromState]?.terminal ? 'completed' : 'active',
          operatorId: previousOperatorId,
          context: { ...base.context, operatorId: previousOperatorId },
        };
      } else {
        const { operatorId: _removedContextOperatorId, ...nextContext } = base.context;
        const { operatorId: _removedOperatorId, ...rest } = base;
        preSession = {
          ...rest,
          currentState: fromState,
          status: workflow?.states[fromState]?.terminal ? 'completed' : 'active',
          context: nextContext,
        };
      }

      if (
        !(await this.deps.access.askSessionHook({ auth, session: preSession, action: 'stream' }))
      ) {
        return null;
      }
    }

    return {
      id: event.id,
      type: 'session.unavailable',
      tenantId: event.tenantId,
      sessionId: event.sessionId,
      timestamp: event.timestamp,
      data: {
        sessionId: event.sessionId,
        fromState,
        toState,
      },
    };
  }

  private async filterOperatorStreamEvent(
    auth: KinetikAuthContext,
    envelope: SharedTenantEventEnvelope,
    workflowCache: Map<string, CheckoutWorkflow | null>,
    feed: FeedState,
  ): Promise<KinetikStreamEvent | null> {
    const { event } = envelope;
    if (event.tenantId !== auth.tenantId || event.type === 'tenant.snapshot') {
      return null;
    }
    if (
      auth.role === 'operator' &&
      event.type === 'session.telemetry' &&
      this.deps.config.operatorSessionAccess !== 'tenant_wide' &&
      event.data.actorRole === 'operator' &&
      typeof event.data.actorId === 'string' &&
      event.data.actorId !== auth.userId
    ) {
      return null;
    }
    const session = await envelope.getSession();
    if (!session) {
      return null;
    }
    const allowed = await this.canStreamSession(auth, session, workflowCache, feed);
    if (allowed) {
      if (
        isStaleOperatorTelemetryEvent(
          event,
          session,
          this.deps.settings.allowUnassignedOperatorTelemetry,
        )
      ) {
        return null;
      }
      return {
        ...event,
        data: stripClientSecret(event.data) as Record<string, unknown>,
      };
    }

    return this.buildOperatorUnavailableEvent(auth, event, session, workflowCache);
  }

  createTenantSseStream(
    c: AppContext,
    auth: KinetikAuthContext,
    mode: 'admin' | 'operator',
  ): Response {
    const allowedTypes = parseEventTypesQuery(c.req.query('types'));
    const lastEventId = c.req.header('Last-Event-ID')?.trim() || undefined;

    return this.openAuthBoundSseStream(c, auth, '*', (writer) => {
      const feed: FeedState = {
        closed: false,
        report: (error) => {
          if (!feed.closed) {
            this.reportStreamError(c, auth, error);
          }
        },
      };
      let phase: 'buffering' | 'live' = 'buffering';
      const bufferedLive: SharedTenantEventEnvelope[] = [];
      const seenIds = new Set<string>();
      const workflowCache = this.tenantWorkflowCache;
      const operatorQueue: SharedTenantEventEnvelope[] = [];
      let operatorDraining = false;

      const matchesFilter = (event: KinetikStreamEvent): boolean =>
        !allowedTypes || allowedTypes.has(event.type);

      let sentFrame = false;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      const send = (event: KinetikStreamEvent) => {
        sentFrame = true;
        writer.sendEvent(event);
      };

      const release = () => {
        feed.closed = true;
        bufferedLive.length = 0;
        operatorQueue.length = 0;
        seenIds.clear();
        unsubBus();
      };

      // Ending the stream makes the client reconnect and get what it missed, from the replay or a
      // new snapshot. The failed event was not sent, so `Last-Event-ID` is still before it.
      const fail = (error: unknown) => {
        if (feed.closed) {
          return;
        }
        feed.report(error);
        release();
        if (sentFrame) {
          writer.close();
          return;
        }
        closeTimer = setTimeout(
          writer.close,
          FAILED_OPEN_MIN_MS + Math.random() * FAILED_OPEN_SPREAD_MS,
        );
        (closeTimer as { unref?: () => void }).unref?.();
      };

      const processOperatorQueue = async () => {
        if (operatorDraining || feed.closed) {
          return;
        }
        operatorDraining = true;
        try {
          while (!feed.closed && operatorQueue.length > 0) {
            const next = operatorQueue.shift();
            if (!next) {
              continue;
            }
            let outgoing: KinetikStreamEvent | null = null;
            const check = () => this.filterOperatorStreamEvent(auth, next, workflowCache, feed);
            try {
              outgoing = await check().catch((error) =>
                this.recoverFromHookFault(
                  auth,
                  error,
                  next.event.sessionId,
                  workflowCache,
                  feed,
                  check,
                ),
              );
            } catch (error) {
              fail(error);
              return;
            }
            // A snapshot is sent whatever `?types=` says, as when the feed opens.
            if (
              feed.closed ||
              !outgoing ||
              (outgoing.type !== 'tenant.snapshot' && !matchesFilter(outgoing))
            ) {
              continue;
            }
            send(outgoing);
          }
        } finally {
          operatorDraining = false;
          if (!feed.closed && operatorQueue.length > 0) {
            void processOperatorQueue();
          }
        }
      };

      const dispatchEvent = (envelope: SharedTenantEventEnvelope) => {
        if (feed.closed) {
          return;
        }
        if (mode === 'admin') {
          if (matchesFilter(envelope.event)) {
            send(envelope.event);
          }
          return;
        }
        operatorQueue.push(envelope);
        void processOperatorQueue();
      };

      // Subscribe before replay/snapshot so live arrivals during async fetches are buffered without gaps.
      const unsubBus = this.subscribeTenantShared(auth.tenantId, (envelope) => {
        if (feed.closed) {
          return;
        }
        if (phase === 'buffering') {
          bufferedLive.push(envelope);
          return;
        }
        dispatchEvent(envelope);
      });

      writer.sendComment('connected');

      void (async () => {
        try {
          if (lastEventId) {
            let replay: { events: KinetikStreamEvent[]; truncated: boolean } = {
              events: [],
              truncated: true,
            };
            if (typeof this.deps.config.eventBus.listTenantEventsAfter === 'function') {
              try {
                replay = await this.deps.config.eventBus.listTenantEventsAfter(
                  auth.tenantId,
                  lastEventId,
                );
              } catch {
                replay = { events: [], truncated: true };
              }
            }
            if (feed.closed) {
              return;
            }
            if (replay.truncated) {
              const snapshot = await this.buildCompactTenantSnapshot(
                auth,
                'truncated',
                mode,
                workflowCache,
                feed,
              );
              if (feed.closed || !snapshot) {
                return;
              }
              send(snapshot);
            } else {
              for (const event of replay.events) {
                if (feed.closed) {
                  return;
                }
                if (seenIds.has(event.id)) {
                  continue;
                }
                seenIds.add(event.id);
                dispatchEvent(this.createEventEnvelope(auth.tenantId, event));
              }
            }
          } else {
            const snapshot = await this.buildCompactTenantSnapshot(
              auth,
              'initial',
              mode,
              workflowCache,
              feed,
            );
            if (feed.closed || !snapshot) {
              return;
            }
            send(snapshot);
          }

          while (!feed.closed && bufferedLive.length > 0) {
            const batch = bufferedLive.splice(0, bufferedLive.length);
            for (const envelope of batch) {
              if (seenIds.has(envelope.event.id)) {
                continue;
              }
              seenIds.add(envelope.event.id);
              dispatchEvent(envelope);
            }
          }
          phase = 'live';
          seenIds.clear();
        } catch (error) {
          fail(error);
        }
      })();

      return () => {
        release();
        clearTimeout(closeTimer);
      };
    });
  }
}
