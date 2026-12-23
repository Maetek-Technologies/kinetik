import { type FetchLike, type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import type { GeoPoint, KinetikStreamEvent } from '@maetek/kinetik-core';
import {
  DEMO_TOKENS,
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
  METRORIDE_TENANT_ID,
  createMetroRideApp,
} from '@maetek/kinetik-example-rideshare';
import { KinetikProvider, useProduct, useQuote } from '@maetek/kinetik-react';
import {
  CheckoutOrchestrator,
  DynamicProductConfigurator,
  KinetikTargetProvider,
  QuoteReceiptCard,
  formatMinorUnits,
} from '@maetek/kinetik-ui';
import { useEffect, useMemo, useState } from 'react';
import { RouteCanvas } from './components/RouteCanvas';
import { type PlatformBridge, createPlatformBridge } from './platform/bridge';

const VAULT_TOKEN_KEY = 'kinetik_customer_token';

interface RuntimeContext {
  mode: 'demo' | 'live';
  riderClient: KinetikClient;
  driverClient: KinetikClient | null;
}

export interface AppProps {
  bridge?: PlatformBridge;
  initialMode?: 'demo' | 'live';
}

interface BookingWorkspaceProps {
  slug: string;
  bridge: PlatformBridge;
  riderClient: KinetikClient;
  driverClient: KinetikClient | null;
  sessionId: string | null;
  onSessionCreated: (id: string | null) => void;
}

function BookingWorkspace({
  slug,
  bridge,
  riderClient,
  driverClient,
  sessionId,
  onSessionCreated,
}: BookingWorkspaceProps) {
  const { product, isLoading: productLoading, error: productError } = useProduct(slug);
  const tierCode = slug === 'metroride-xl' ? 'xl' : 'standard';

  const [inputs, setInputs] = useState<Record<string, unknown>>({
    origin: DOWNTOWN_PICKUP,
    destination: DOWNTOWN_DROPOFF,
    vehicleTier: tierCode,
    passengerCount: tierCode === 'xl' ? 5 : 2,
  });
  const [driverLocation, setDriverLocation] = useState<GeoPoint | null>(null);
  const [activeState, setActiveState] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  useEffect(() => {
    setInputs((prev) => ({
      ...prev,
      vehicleTier: tierCode,
      passengerCount: tierCode === 'xl' ? 5 : 2,
    }));
  }, [tierCode]);

  const quoteState = useQuote(slug, inputs, {
    enabled: Boolean(product) && !sessionId,
    debounceMs: 60,
  });

  const handleLocatePickup = async () => {
    const pos = await bridge.location.getCurrentPosition();
    setInputs((prev) => ({ ...prev, origin: pos }));
  };

  const handleStartCheckout = async () => {
    if (!quoteState.quote) {
      return;
    }
    setActionError(null);
    try {
      const { session } = await riderClient.createSession({ quoteId: quoteState.quote.id });
      setActiveState(session.currentState);
      setDriverLocation(null);
      onSessionCreated(session.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStreamEvent = (event: KinetikStreamEvent) => {
    if (event.type === 'session.telemetry') {
      const coords = event.data.coordinates as GeoPoint | undefined;
      if (coords && typeof coords.lat === 'number' && typeof coords.lng === 'number') {
        setDriverLocation(coords);
      }
    }
    if (event.type === 'session.transitioned' && typeof event.data.toState === 'string') {
      setActiveState(event.data.toState);
    }
  };

  const runDriverAction = async (fn: () => Promise<void>) => {
    setSimBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSimBusy(false);
    }
  };

  const pickup = (inputs.origin as GeoPoint | undefined) ?? DOWNTOWN_PICKUP;
  const dropoff = (inputs.destination as GeoPoint | undefined) ?? DOWNTOWN_DROPOFF;

  return (
    <div className="workspace">
      <div className="card">
        <RouteCanvas
          geofence={METRORIDE_GEOFENCE}
          pickup={pickup}
          dropoff={dropoff}
          driverLocation={driverLocation}
        />
        <div className="toolbar">
          <button type="button" onClick={() => void handleLocatePickup()}>
            Use Current Location
          </button>
          {sessionId ? (
            <button
              type="button"
              onClick={() => {
                onSessionCreated(null);
                setActiveState(null);
                setDriverLocation(null);
              }}
            >
              Book Another Ride
            </button>
          ) : null}
        </div>
      </div>

      {actionError ? <p role="alert">{actionError}</p> : null}

      {!sessionId ? (
        <div className="panel-grid">
          <div className="card">
            {productLoading ? <p>Loading product schema...</p> : null}
            {productError ? <p role="alert">{productError.message}</p> : null}
            {product ? (
              <DynamicProductConfigurator
                key={product.slug}
                product={product}
                initialValues={inputs}
                onChange={(next) => setInputs(next)}
                onSubmit={() => void handleStartCheckout()}
                submitLabel="Validate Configuration"
              />
            ) : null}
          </div>

          <div className="card">
            <QuoteReceiptCard
              breakdown={quoteState.breakdown}
              rejections={quoteState.rejections}
              isLoading={quoteState.isLoading}
            />
            <div className="toolbar">
              <button
                type="button"
                className="primary"
                disabled={!quoteState.quote || quoteState.isLoading}
                onClick={() => void handleStartCheckout()}
              >
                Start Checkout
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="card">
          <CheckoutOrchestrator
            sessionId={sessionId}
            onEvent={handleStreamEvent}
            customStepComponents={{
              awaiting_assignment: ({ session, dispatchEvent, isTransitioning }) => (
                <div data-testid="radar-view">
                  <h3>Matching Nearby Driver</h3>
                  <p>
                    State: <strong>{session.currentState}</strong>
                  </p>
                  <p>
                    Pre-auth hold:{' '}
                    {formatMinorUnits(
                      Number(session.context.authorizedAmountMinor ?? 0),
                      String(session.context.currency ?? 'USD'),
                    )}
                  </p>
                  <button
                    type="button"
                    disabled={isTransitioning}
                    onClick={() => void dispatchEvent('CANCEL')}
                  >
                    Cancel Ride
                  </button>
                </div>
              ),
              live_fulfillment: ({ session, latestTelemetry }) => {
                const coords = latestTelemetry?.data.coordinates as GeoPoint | undefined;
                const eta = latestTelemetry?.data.etaSeconds;
                return (
                  <div data-testid="live-tracking-view">
                    <h3>
                      {session.currentState === 'DispatchMatch'
                        ? 'Driver En Route'
                        : 'Trip In Progress'}
                    </h3>
                    <p>
                      State: <strong>{session.currentState}</strong>
                    </p>
                    {coords ? (
                      <p data-testid="telemetry-readout">
                        Live GPS: {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
                        {typeof eta === 'number' ? ` · ETA ${Math.round(eta / 60)} min` : ''}
                      </p>
                    ) : (
                      <p>Waiting for driver GPS telemetry...</p>
                    )}
                  </div>
                );
              },
            }}
          />
        </div>
      )}

      {sessionId && driverClient ? (
        <div className="simulator-bar" data-testid="driver-simulator">
          <h4>Driver Simulator (Demo Mode)</h4>
          <div className="toolbar">
            <button
              type="button"
              disabled={simBusy || activeState !== 'PreAuthHold'}
              onClick={() =>
                void runDriverAction(async () => {
                  const res = await driverClient.dispatchEvent(sessionId, {
                    event: 'OPERATOR_ASSIGNED',
                    payload: { operatorId: 'drv_42' },
                  });
                  setActiveState(res.toState);
                })
              }
            >
              Assign Driver
            </button>
            <button
              type="button"
              disabled={
                simBusy || (activeState !== 'DispatchMatch' && activeState !== 'InProgressMetering')
              }
              onClick={() =>
                void runDriverAction(async () => {
                  await driverClient.publishTelemetry(sessionId, {
                    coordinates: { lat: 37.7812, lng: -122.4112 },
                    heading: 45,
                    speedKmh: 36,
                    etaSeconds: 180,
                  });
                })
              }
            >
              Send GPS Ping
            </button>
            <button
              type="button"
              disabled={simBusy || activeState !== 'DispatchMatch'}
              onClick={() =>
                void runDriverAction(async () => {
                  const res = await driverClient.dispatchEvent(sessionId, {
                    event: 'TRIP_STARTED',
                  });
                  setActiveState(res.toState);
                })
              }
            >
              Start Trip
            </button>
            <button
              type="button"
              disabled={simBusy || activeState !== 'InProgressMetering'}
              onClick={() =>
                void runDriverAction(async () => {
                  const res = await driverClient.dispatchEvent(sessionId, {
                    event: 'TRIP_COMPLETED',
                    payload: {
                      actualDistanceMiles: 5.5,
                      actualDurationMinutes: 16,
                      tipMinor: 500,
                    },
                  });
                  setActiveState(res.toState);
                })
              }
            >
              Complete Trip (+$5 Tip)
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function App({ bridge: providedBridge, initialMode = 'demo' }: AppProps) {
  const bridge = useMemo(() => providedBridge ?? createPlatformBridge(), [providedBridge]);
  const [mode, setMode] = useState<'demo' | 'live'>(initialMode);
  const [serverUrl, setServerUrl] = useState('http://localhost:4000');
  const [authToken, setAuthToken] = useState<string>(DEMO_TOKENS.rider);
  const [selectedSlug, setSelectedSlug] = useState<'metroride-standard' | 'metroride-xl'>(
    'metroride-standard',
  );
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [runtimeCtx, setRuntimeCtx] = useState<RuntimeContext | null>(null);

  useEffect(() => {
    let active = true;

    const init = async () => {
      if (mode === 'demo') {
        const { kinetik } = await createMetroRideApp({
          now: () => '2026-12-22T08:00:00Z',
        });
        const inProcessFetch: FetchLike = async (input, initReq) => {
          const { signal: _signal, ...rest } = initReq ?? {};
          return kinetik.fetch(new Request(input, rest));
        };
        const riderClient = createKinetikClient({
          baseUrl: 'http://metroride.local',
          tenantId: METRORIDE_TENANT_ID,
          getAuthToken: () => DEMO_TOKENS.rider,
          fetch: inProcessFetch,
        });
        const driverClient = createKinetikClient({
          baseUrl: 'http://metroride.local',
          tenantId: METRORIDE_TENANT_ID,
          getAuthToken: () => DEMO_TOKENS.driver,
          fetch: inProcessFetch,
        });
        if (active) {
          setRuntimeCtx({ mode: 'demo', riderClient, driverClient });
        }
        return;
      }

      const stored = (await bridge.vault.get(VAULT_TOKEN_KEY)) ?? authToken;
      const riderClient = createKinetikClient({
        baseUrl: serverUrl,
        tenantId: METRORIDE_TENANT_ID,
        getAuthToken: () => stored,
      });
      if (active) {
        setAuthToken(stored);
        setRuntimeCtx({ mode: 'live', riderClient, driverClient: null });
      }
    };

    void init();
    return () => {
      active = false;
    };
  }, [mode, serverUrl, authToken, bridge]);

  const handleSaveToken = async (nextToken: string) => {
    setAuthToken(nextToken);
    await bridge.vault.set(VAULT_TOKEN_KEY, nextToken);
  };

  return (
    <KinetikTargetProvider target="mobile" theme="light">
      <div className="app-shell" data-runtime={bridge.runtime}>
        <aside className="sidebar">
          <div className="brand">
            <img
              src="/logo-mark.png"
              alt="Kinetik logo"
              className="brand-logo"
              width={36}
              height={36}
            />
            <div>
              <h1>Kinetik Customer</h1>
              <p>Runtime: {bridge.runtime} · Schema-driven UI</p>
            </div>
          </div>

          <div className="mode-switch">
            <button
              type="button"
              className={mode === 'demo' ? 'active' : undefined}
              onClick={() => {
                setSessionId(null);
                setMode('demo');
              }}
            >
              Demo Mode
            </button>
            <button
              type="button"
              className={mode === 'live' ? 'active' : undefined}
              onClick={() => {
                setSessionId(null);
                setMode('live');
              }}
            >
              Live Server
            </button>
          </div>

          {mode === 'live' ? (
            <div className="server-settings">
              <label htmlFor="kinetik-server-url">Server URL</label>
              <input
                id="kinetik-server-url"
                type="url"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
              />
              <label htmlFor="kinetik-auth-token">Bearer Token</label>
              <input
                id="kinetik-auth-token"
                type="text"
                value={authToken}
                onChange={(e) => void handleSaveToken(e.target.value)}
              />
            </div>
          ) : null}

          <div>
            <p style={{ fontSize: '0.75rem', color: '#94a3b8', margin: '0 0 0.5rem' }}>
              Vehicle Tier
            </p>
            <div className="tier-list">
              <button
                type="button"
                className={selectedSlug === 'metroride-standard' ? 'active' : undefined}
                onClick={() => {
                  setSessionId(null);
                  setSelectedSlug('metroride-standard');
                }}
              >
                Standard
              </button>
              <button
                type="button"
                className={selectedSlug === 'metroride-xl' ? 'active' : undefined}
                onClick={() => {
                  setSessionId(null);
                  setSelectedSlug('metroride-xl');
                }}
              >
                XL
              </button>
            </div>
          </div>
        </aside>

        <main>
          {runtimeCtx ? (
            <KinetikProvider client={runtimeCtx.riderClient} tenantId={METRORIDE_TENANT_ID}>
              <BookingWorkspace
                slug={selectedSlug}
                bridge={bridge}
                riderClient={runtimeCtx.riderClient}
                driverClient={runtimeCtx.driverClient}
                sessionId={sessionId}
                onSessionCreated={setSessionId}
              />
            </KinetikProvider>
          ) : (
            <div className="workspace">
              <div className="card">Initializing Kinetik runtime...</div>
            </div>
          )}
        </main>
      </div>
    </KinetikTargetProvider>
  );
}
