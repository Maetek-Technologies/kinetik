import type { CheckoutSession, CheckoutWorkflow, KinetikStreamEvent } from '@maetek/kinetik-core';
import type { AppContext } from '../http/app-types';
import { parseEventTypesQuery } from '../http/request-parsing';
import {
  getPreviousOperatorId,
  hasExecutedAssignOperator,
  isStaleOperatorTelemetryEvent,
  isStateClaimableByOperator,
} from '../services/operator-assignment';
import { stripClientSecret, toCompactSessionSummary } from '../services/session-summary';
import { withoutPending } from '../services/transition-runner';
import type { KinetikAuthContext, KinetikServerConfig, SessionAction } from '../types';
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

/** What the stream machinery needs from the rest of the server. */
export interface StreamServiceDependencies {
  config: KinetikServerConfig;
  now: () => string;
  generateId: (prefix: string) => string;
  settings: { readonly allowUnassignedOperatorTelemetry: boolean };
  workflows: {
    resolveWorkflowCached: (
      session: CheckoutSession,
      workflowCache: Map<string, CheckoutWorkflow | null>,
    ) => Promise<CheckoutWorkflow | null>;
  };
  quotes: {
    hydrateSessionQuoteSummaries: (
      tenantId: string,
      sessions: CheckoutSession[],
    ) => Promise<CheckoutSession[]>;
  };
  access: {
    canAccessSession: (
      auth: KinetikAuthContext,
      rawSession: CheckoutSession,
      action: SessionAction,
      workflowCache?: Map<string, CheckoutWorkflow | null>,
      dispatched?: { event?: string; payload: Record<string, unknown> },
      onRefusal?: (error: unknown) => void,
    ) => Promise<boolean>;
  };
}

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

  private async buildCompactTenantSnapshot(
    auth: KinetikAuthContext,
    reason: 'initial' | 'truncated',
    mode: 'admin' | 'operator',
    workflowCache: Map<string, CheckoutWorkflow | null>,
    isClosed: () => boolean,
  ): Promise<KinetikStreamEvent | null> {
    const visibleSessions: CheckoutSession[] = [];
    let hasMore = false;

    if (mode === 'admin') {
      const page = await this.deps.config.storage.listSessionsPage(auth.tenantId, {
        limit: SNAPSHOT_SESSION_LIMIT,
      });
      if (isClosed()) {
        return null;
      }
      visibleSessions.push(...page.sessions);
      hasMore = page.nextCursor !== null;
    } else {
      let pageCursor: string | undefined;
      for (let scan = 0; scan < SNAPSHOT_MAX_PAGE_SCANS; scan += 1) {
        if (isClosed()) {
          return null;
        }
        const page = await this.deps.config.storage.listSessionsPage(auth.tenantId, {
          limit: SNAPSHOT_SESSION_LIMIT,
          cursor: pageCursor,
        });
        for (const session of page.sessions) {
          if (isClosed()) {
            return null;
          }
          if (await this.deps.access.canAccessSession(auth, session, 'stream', workflowCache)) {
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
    }

    if (isClosed()) {
      return null;
    }
    const hydratedSessions = await this.deps.quotes.hydrateSessionQuoteSummaries(
      auth.tenantId,
      visibleSessions,
    );
    if (isClosed()) {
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

      try {
        const preAuthorized = await this.deps.config.authorizeSession({
          auth,
          session: preSession,
          action: 'stream',
        });
        if (!preAuthorized) {
          return null;
        }
      } catch {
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
    const allowed = await this.deps.access.canAccessSession(auth, session, 'stream', workflowCache);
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
      let closed = false;
      let phase: 'buffering' | 'live' = 'buffering';
      const bufferedLive: SharedTenantEventEnvelope[] = [];
      const seenIds = new Set<string>();
      const workflowCache = this.tenantWorkflowCache;
      const operatorQueue: SharedTenantEventEnvelope[] = [];
      let operatorDraining = false;

      const matchesFilter = (event: KinetikStreamEvent): boolean =>
        !allowedTypes || allowedTypes.has(event.type);

      const processOperatorQueue = async () => {
        if (operatorDraining || closed) {
          return;
        }
        operatorDraining = true;
        try {
          while (!closed && operatorQueue.length > 0) {
            const next = operatorQueue.shift();
            if (!next) {
              continue;
            }
            let outgoing: KinetikStreamEvent | null = null;
            try {
              outgoing = await this.filterOperatorStreamEvent(auth, next, workflowCache);
            } catch {
              // Fail closed on lookup failures so unauthorized data is never emitted.
              outgoing = null;
            }
            if (closed || !outgoing || !matchesFilter(outgoing)) {
              continue;
            }
            writer.sendEvent(outgoing);
          }
        } finally {
          operatorDraining = false;
          if (!closed && operatorQueue.length > 0) {
            void processOperatorQueue();
          }
        }
      };

      const dispatchEvent = (envelope: SharedTenantEventEnvelope) => {
        if (closed) {
          return;
        }
        if (mode === 'admin') {
          if (matchesFilter(envelope.event)) {
            writer.sendEvent(envelope.event);
          }
          return;
        }
        operatorQueue.push(envelope);
        void processOperatorQueue();
      };

      // Subscribe before replay/snapshot so live arrivals during async fetches are buffered without gaps.
      const unsubBus = this.subscribeTenantShared(auth.tenantId, (envelope) => {
        if (closed) {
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
            if (closed) {
              return;
            }
            if (replay.truncated) {
              const snapshot = await this.buildCompactTenantSnapshot(
                auth,
                'truncated',
                mode,
                workflowCache,
                () => closed,
              );
              if (closed || !snapshot) {
                return;
              }
              writer.sendEvent(snapshot);
            } else {
              for (const event of replay.events) {
                if (closed) {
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
              () => closed,
            );
            if (closed || !snapshot) {
              return;
            }
            writer.sendEvent(snapshot);
          }

          while (!closed && bufferedLive.length > 0) {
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
        } catch {
          // Swallow stream initialization failures after disconnect/errors without unhandled rejections.
        }
      })();

      return () => {
        closed = true;
        bufferedLive.length = 0;
        operatorQueue.length = 0;
        seenIds.clear();
        unsubBus();
      };
    });
  }
}
