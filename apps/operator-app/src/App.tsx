import { type FetchLike, type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutSession, GeoPoint } from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '@maetek/kinetik-example-rideshare';
import { KinetikTargetProvider, formatMinorUnits } from '@maetek/kinetik-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type OfflineCommandQueue,
  type QueuedOperatorCommand,
  createOfflineCommandQueue,
  flushOfflineQueue,
  generateIdempotencyKey,
} from './offline/queue';
import { createWatchLocationProvider } from './platform/location';

export interface OperatorAppProps {
  queue?: OfflineCommandQueue;
}

interface DemoEnv {
  riderClient: KinetikClient;
  driverClient: KinetikClient;
}

export function App({ queue: providedQueue }: OperatorAppProps) {
  const queue = useMemo(() => providedQueue ?? createOfflineCommandQueue(), [providedQueue]);
  const locationProvider = useMemo(() => createWatchLocationProvider(true), []);

  const [online, setOnline] = useState(true);
  const [watchingGps, setWatchingGps] = useState(false);
  const [env, setEnv] = useState<DemoEnv | null>(null);
  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [pendingQueue, setPendingQueue] = useState<QueuedOperatorCommand[]>([]);
  const [eventLog, setEventLog] = useState<string[]>([]);
  const [lastCoords, setLastCoords] = useState<GeoPoint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [actualDistanceMiles, setActualDistanceMiles] = useState(5.5);
  const [actualDurationMinutes, setActualDurationMinutes] = useState(16);
  const [tipMinor, setTipMinor] = useState(500);

  const onlineRef = useRef(online);
  onlineRef.current = online;

  const appendLog = useCallback((message: string) => {
    setEventLog((prev) => [message, ...prev].slice(0, 12));
  }, []);

  const refreshQueue = useCallback(async () => {
    setPendingQueue(await queue.list());
  }, [queue]);

  const spawnOffer = useCallback(
    async (runtime: DemoEnv) => {
      const { quote } = await runtime.riderClient.createQuote({
        productSlug: 'metroride-standard',
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
      });
      const created = await runtime.riderClient.createSession({ quoteId: quote.id });
      const authorized = await runtime.riderClient.dispatchEvent(created.session.id, {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: 'pm_rider_card' },
      });
      setSession(authorized.session);
      setLastCoords(null);
      appendLog(`Dispatch offer received (${authorized.session.id})`);
    },
    [appendLog],
  );

  useEffect(() => {
    let active = true;
    const boot = async () => {
      const { kinetik } = await createMetroRideApp({ now: () => '2026-12-22T08:00:00Z' });
      const inProcessFetch: FetchLike = async (input, init) => {
        const { signal: _signal, ...rest } = init ?? {};
        return kinetik.fetch(new Request(input, rest));
      };
      const runtime: DemoEnv = {
        riderClient: createKinetikClient({
          baseUrl: 'http://metroride.local',
          tenantId: METRORIDE_TENANT_ID,
          getAuthToken: () => DEMO_TOKENS.rider,
          fetch: inProcessFetch,
        }),
        driverClient: createKinetikClient({
          baseUrl: 'http://metroride.local',
          tenantId: METRORIDE_TENANT_ID,
          getAuthToken: () => DEMO_TOKENS.driver,
          fetch: inProcessFetch,
        }),
      };

      if (!active) return;
      setEnv(runtime);
      await spawnOffer(runtime);
      await refreshQueue();
    };
    void boot();
    return () => {
      active = false;
    };
  }, [spawnOffer, refreshQueue]);

  // Flush queued commands automatically when connectivity returns.
  useEffect(() => {
    if (!online || !env) {
      return;
    }

    let cancelled = false;
    const sync = async () => {
      const current = await queue.list();
      if (current.length === 0) {
        return;
      }
      const result = await flushOfflineQueue(queue, env.driverClient);
      if (cancelled) return;
      await refreshQueue();
      if (result.flushed > 0) {
        appendLog(`Flushed ${result.flushed} offline command(s)`);
      }
      if (result.error) {
        setError(`Sync paused: ${result.error}`);
      }
      if (session) {
        const latest = await env.driverClient.getSession(session.id);
        if (!cancelled) {
          setSession(latest.session);
        }
      }
    };

    void sync();
    return () => {
      cancelled = true;
    };
  }, [online, env, queue, refreshQueue, appendLog, session]);

  const sendOrQueueTransition = useCallback(
    async (event: string, payload: Record<string, unknown> = {}) => {
      if (!env || !session) return;
      setBusy(true);
      setError(null);
      const idempotencyKey = generateIdempotencyKey();

      try {
        if (!onlineRef.current) {
          await queue.enqueue({
            idempotencyKey,
            sessionId: session.id,
            kind: 'transition',
            event,
            payload,
            createdAt: new Date().toISOString(),
            attempts: 0,
          });
          await refreshQueue();
          appendLog(`Queued offline: ${event}`);
          return;
        }

        const res = await env.driverClient.dispatchEvent(
          session.id,
          { event, payload },
          { idempotencyKey },
        );
        setSession(res.session);
        appendLog(`Transitioned -> ${res.toState}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [env, session, queue, refreshQueue, appendLog],
  );

  const sendOrQueueTelemetry = useCallback(
    async (coordinates: GeoPoint) => {
      if (!env || !session) return;
      const payload = { coordinates, heading: 45, speedKmh: 36, etaSeconds: 150 };
      setLastCoords(coordinates);

      if (!onlineRef.current) {
        await queue.enqueue({
          idempotencyKey: generateIdempotencyKey(),
          sessionId: session.id,
          kind: 'telemetry',
          payload,
          createdAt: new Date().toISOString(),
          attempts: 0,
        });
        await refreshQueue();
        appendLog(
          `Queued offline GPS: ${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)}`,
        );
        return;
      }

      await env.driverClient.publishTelemetry(session.id, payload);
      appendLog(`Sent GPS: ${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)}`);
    },
    [env, session, queue, refreshQueue, appendLog],
  );

  useEffect(() => {
    if (!watchingGps || !session) return;
    return locationProvider.watchPosition((point) => {
      void sendOrQueueTelemetry(point);
    });
  }, [watchingGps, session, locationProvider, sendOrQueueTelemetry]);

  const capturedMinor =
    typeof session?.context.capturedAmountMinor === 'number'
      ? session.context.capturedAmountMinor
      : null;

  return (
    <KinetikTargetProvider target="mobile" theme="light">
      <main className="op-shell">
        <header className="op-header">
          <div className="op-brand">
            <img
              src="/logo-mark.png"
              alt="Kinetik logo"
              className="brand-logo"
              width={36}
              height={36}
            />
            <div>
              <h1>Kinetik Operator</h1>
              <small style={{ color: '#94a3b8' }}>Driver drv_42 · MetroRide Dispatch</small>
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <span
              className={`status-pill ${online ? 'online' : 'offline'}`}
              data-testid="network-status"
            >
              {online ? 'ONLINE' : 'OFFLINE (TUNNEL)'}
            </span>
            <button
              type="button"
              className={online ? 'warning' : 'success'}
              onClick={() => setOnline((prev) => !prev)}
            >
              {online ? 'Simulate Offline (Tunnel)' : 'Go Online'}
            </button>
          </div>
        </header>

        {error ? <p role="alert">{error}</p> : null}

        <section className="card" data-testid="dispatch-card">
          <h2>Active Fulfillment</h2>
          {!session ? (
            <p>Loading dispatch offer...</p>
          ) : (
            <>
              <p>
                Session: <code>{session.id}</code>
              </p>
              <p>
                State: <strong data-testid="operator-state">{session.currentState}</strong>
              </p>
              {session.context.authorizedAmountMinor !== undefined ? (
                <p>
                  Authorized Hold:{' '}
                  {formatMinorUnits(
                    Number(session.context.authorizedAmountMinor),
                    String(session.context.currency ?? 'USD'),
                  )}
                </p>
              ) : null}
              {capturedMinor !== null ? (
                <p data-testid="operator-captured">
                  Final Captured:{' '}
                  {formatMinorUnits(capturedMinor, String(session.context.currency ?? 'USD'))}
                </p>
              ) : null}
              {lastCoords ? (
                <p data-testid="operator-coords">
                  Last GPS: {lastCoords.lat.toFixed(4)}, {lastCoords.lng.toFixed(4)}
                </p>
              ) : null}

              <div className="btn-row">
                {session.currentState === 'PreAuthHold' ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void sendOrQueueTransition('OPERATOR_ASSIGNED', { operatorId: 'drv_42' })
                    }
                  >
                    Accept Dispatch
                  </button>
                ) : null}

                {session.currentState === 'DispatchMatch' ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void sendOrQueueTransition('TRIP_STARTED')}
                  >
                    Start Trip
                  </button>
                ) : null}

                {session.currentState === 'DispatchMatch' ||
                session.currentState === 'InProgressMetering' ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void sendOrQueueTelemetry({ lat: 37.7812, lng: -122.4112 })}
                    >
                      Send GPS Ping
                    </button>
                    <button type="button" onClick={() => setWatchingGps((prev) => !prev)}>
                      {watchingGps ? 'Stop GPS Watch' : 'Start GPS Watch'}
                    </button>
                  </>
                ) : null}

                {session.status === 'completed' && env ? (
                  <button type="button" onClick={() => void spawnOffer(env)}>
                    Spawn New Ride Offer
                  </button>
                ) : null}
              </div>

              {session.currentState === 'InProgressMetering' ? (
                <div>
                  <div className="meter-grid">
                    <label>
                      Actual Distance (mi)
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={actualDistanceMiles}
                        onChange={(e) => setActualDistanceMiles(Number(e.target.value))}
                      />
                    </label>
                    <label>
                      Actual Duration (min)
                      <input
                        type="number"
                        step="1"
                        min="0"
                        value={actualDurationMinutes}
                        onChange={(e) => setActualDurationMinutes(Number(e.target.value))}
                      />
                    </label>
                    <label>
                      Tip (cents)
                      <input
                        type="number"
                        step="50"
                        min="0"
                        value={tipMinor}
                        onChange={(e) => setTipMinor(Number(e.target.value))}
                      />
                    </label>
                  </div>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="success"
                      disabled={busy}
                      onClick={() =>
                        void sendOrQueueTransition('TRIP_COMPLETED', {
                          actualDistanceMiles,
                          actualDurationMinutes,
                          tipMinor,
                        })
                      }
                    >
                      Complete Trip
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>

        <section className="card" data-testid="offline-queue-panel">
          <h3>
            Offline Command Queue (<span data-testid="queue-count">{pendingQueue.length}</span>)
          </h3>
          {pendingQueue.length === 0 ? (
            <p style={{ color: '#94a3b8', fontSize: '0.85rem', margin: 0 }}>
              Queue empty — all commands synced.
            </p>
          ) : (
            <ul className="queue-list">
              {pendingQueue.map((cmd) => (
                <li key={cmd.idempotencyKey}>
                  <code>{cmd.kind === 'transition' ? cmd.event : 'TELEMETRY'}</code> ·{' '}
                  {cmd.idempotencyKey.slice(0, 8)}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h3>Activity Log</h3>
          <ul className="event-log">
            {eventLog.map((entry, idx) => (
              <li key={`${idx}-${entry}`}>{entry}</li>
            ))}
          </ul>
        </section>
      </main>
    </KinetikTargetProvider>
  );
}
