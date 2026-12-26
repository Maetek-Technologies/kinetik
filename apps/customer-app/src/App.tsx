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
import {
  KinetikProvider,
  useCheckoutSessions,
  useCustomer,
  useProduct,
  useQuote,
} from '@maetek/kinetik-react';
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
const DEFAULT_LIVE_SERVER_URL = 'https://api.kinetik.build';
const LOCAL_SERVER_URL = 'http://localhost:4000';

const ROUTE_PRESETS = [
  {
    id: 'downtown',
    label: 'Downtown → Financial District',
    origin: DOWNTOWN_PICKUP,
    destination: DOWNTOWN_DROPOFF,
  },
  {
    id: 'mission',
    label: 'Mission → Ferry Building',
    origin: { lat: 37.7599, lng: -122.4148 },
    destination: { lat: 37.7955, lng: -122.3937 },
  },
  {
    id: 'sfo',
    label: 'SFO Airport (Outside Geofence)',
    origin: { lat: 37.6213, lng: -122.379 },
    destination: DOWNTOWN_DROPOFF,
  },
] as const;

interface RuntimeContext {
  mode: 'demo' | 'live';
  riderClient: KinetikClient;
  driverClient: KinetikClient | null;
}

export interface AppProps {
  bridge?: PlatformBridge;
  initialMode?: 'demo' | 'live';
  liveClient?: KinetikClient;
  initialServerUrl?: string;
}

interface BookingWorkspaceProps {
  slug: string;
  bridge: PlatformBridge;
  riderClient: KinetikClient;
  driverClient: KinetikClient | null;
  sessionId: string | null;
  onSessionCreated: (id: string | null) => void;
}

function formatSignedDelta(deltaMinor: number, currency: string): string {
  if (deltaMinor === 0) {
    return formatMinorUnits(0, currency);
  }
  const sign = deltaMinor > 0 ? '+' : '-';
  return `${sign}${formatMinorUnits(Math.abs(deltaMinor), currency)}`;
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
  const customerState = useCustomer();
  const history = useCheckoutSessions({ limit: 10 });
  const tierCode = slug === 'metroride-xl' ? 'xl' : 'standard';

  const [inputs, setInputs] = useState<Record<string, unknown>>({
    origin: DOWNTOWN_PICKUP,
    destination: DOWNTOWN_DROPOFF,
    vehicleTier: tierCode,
    passengerCount: tierCode === 'xl' ? 5 : 2,
  });
  const [pinMode, setPinMode] = useState<'pickup' | 'dropoff'>('pickup');
  const [formRevision, setFormRevision] = useState(0);
  const [driverLocation, setDriverLocation] = useState<GeoPoint | null>(null);
  const [activeState, setActiveState] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [defaultPaymentMethodId, setDefaultPaymentMethodId] = useState<string | undefined>(
    undefined,
  );

  useEffect(() => {
    let active = true;
    bridge.payments
      .selectPaymentMethod()
      .then((result) => {
        if (!active) return;
        const trimmed = result.paymentMethodId.trim();
        setDefaultPaymentMethodId(trimmed.length > 0 ? trimmed : undefined);
      })
      .catch(() => {
        if (active) {
          setDefaultPaymentMethodId(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [bridge]);

  useEffect(() => {
    setInputs((prev) => ({
      ...prev,
      vehicleTier: tierCode,
      passengerCount: tierCode === 'xl' ? 5 : 2,
    }));
    setFormRevision((r) => r + 1);
  }, [tierCode]);

  const quoteState = useQuote(slug, inputs, {
    enabled: Boolean(product) && !sessionId,
    debounceMs: 60,
  });

  const handleLocatePickup = async () => {
    const pos = await bridge.location.getCurrentPosition();
    setInputs((prev) => ({ ...prev, origin: pos }));
    setFormRevision((r) => r + 1);
  };

  const handleMapSelectPoint = (point: GeoPoint) => {
    setInputs((prev) => ({
      ...prev,
      [pinMode === 'dropoff' ? 'destination' : 'origin']: point,
    }));
    setFormRevision((r) => r + 1);
  };

  const handleApplyPreset = (preset: (typeof ROUTE_PRESETS)[number]) => {
    setInputs((prev) => ({
      ...prev,
      origin: preset.origin,
      destination: preset.destination,
    }));
    setFormRevision((r) => r + 1);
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
      void history.refresh();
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
      void history.refresh();
    }
  };

  const runDriverAction = async (fn: () => Promise<void>) => {
    setSimBusy(true);
    setActionError(null);
    try {
      await fn();
      void history.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSimBusy(false);
    }
  };

  const pickup = (inputs.origin as GeoPoint | undefined) ?? DOWNTOWN_PICKUP;
  const dropoff = (inputs.destination as GeoPoint | undefined) ?? DOWNTOWN_DROPOFF;

  const handleApplySavedAddress = (coords: GeoPoint) => {
    setInputs((prev) => ({
      ...prev,
      [pinMode === 'dropoff' ? 'destination' : 'origin']: coords,
    }));
    setFormRevision((r) => r + 1);
  };

  const handleSaveCurrentPickup = async () => {
    if (!customerState.customer) return;
    const nextAddress = {
      id: `saved_${Date.now()}`,
      label: `Saved (${pickup.lat.toFixed(3)}, ${pickup.lng.toFixed(3)})`,
      coordinates: pickup,
    };
    await customerState.updateProfile({
      profile: customerState.customer.profile,
      savedAddresses: [...customerState.customer.savedAddresses, nextAddress],
    });
  };

  return (
    <div className="workspace">
      {customerState.customer ? (
        <section className="card customer-bar" data-testid="customer-profile-panel">
          <div className="customer-info">
            <div>
              <strong>
                {customerState.customer.profile.displayName ?? customerState.customer.id}
              </strong>
              {customerState.customer.profile.email ? (
                <span className="customer-email"> · {customerState.customer.profile.email}</span>
              ) : null}
            </div>
            <div className="customer-badges">
              {typeof customerState.customer.attributes.loyaltyTier === 'string' ? (
                <span className="loyalty-badge">
                  {String(customerState.customer.attributes.loyaltyTier)}
                </span>
              ) : null}
              {customerState.customer.identities.map((identity) => (
                <span key={`${identity.provider}:${identity.subject}`} className="idp-badge">
                  IdP: {identity.provider}
                </span>
              ))}
            </div>
          </div>
          {!sessionId ? (
            <div className="preset-row">
              <span className="preset-label">Saved Places:</span>
              {customerState.customer.savedAddresses
                .filter((addr) => addr.coordinates !== undefined)
                .map((addr) => (
                  <button
                    key={addr.id}
                    type="button"
                    onClick={() => addr.coordinates && handleApplySavedAddress(addr.coordinates)}
                  >
                    {addr.label}
                  </button>
                ))}
              <button
                type="button"
                disabled={customerState.isUpdating}
                onClick={() => void handleSaveCurrentPickup()}
              >
                Save Current Pickup
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      <div className="card">
        <RouteCanvas
          geofence={METRORIDE_GEOFENCE}
          pickup={pickup}
          dropoff={dropoff}
          driverLocation={driverLocation}
          pinMode={pinMode}
          onSelectPoint={!sessionId ? handleMapSelectPoint : undefined}
        />
        <div className="toolbar">
          {!sessionId ? (
            <>
              <button
                type="button"
                className={pinMode === 'pickup' ? 'active' : undefined}
                onClick={() => setPinMode('pickup')}
              >
                Set Pickup Pin
              </button>
              <button
                type="button"
                className={pinMode === 'dropoff' ? 'active' : undefined}
                onClick={() => setPinMode('dropoff')}
              >
                Set Dropoff Pin
              </button>
            </>
          ) : null}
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
                void history.refresh();
              }}
            >
              Book Another Ride
            </button>
          ) : null}
        </div>
        {!sessionId ? (
          <div className="preset-row">
            <span className="preset-label">Route Presets:</span>
            {ROUTE_PRESETS.map((preset) => (
              <button key={preset.id} type="button" onClick={() => handleApplyPreset(preset)}>
                {preset.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {actionError ? <p role="alert">{actionError}</p> : null}

      {!sessionId ? (
        <div className="panel-grid">
          <div className="card">
            {productLoading ? <p>Loading product schema...</p> : null}
            {productError ? <p role="alert">{productError.message}</p> : null}
            {product ? (
              <DynamicProductConfigurator
                key={`${product.slug}-${formRevision}`}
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
            defaultPaymentMethodId={defaultPaymentMethodId}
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
                    {Number(session.context.authorizedAmountMinor ?? 0) >
                    Number(session.context.quotedTotalMinor ?? 0)
                      ? ' (includes temporary hold buffer)'
                      : ''}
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
              live_fulfillment: ({ session, latestTelemetry, dispatchEvent, isTransitioning }) => {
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
                    {session.currentState === 'DispatchMatch' ? (
                      <button
                        type="button"
                        disabled={isTransitioning}
                        onClick={() => void dispatchEvent('CANCEL')}
                      >
                        Cancel Ride
                      </button>
                    ) : null}
                  </div>
                );
              },
              post_fulfillment: ({ session }) => {
                const currency = String(session.context.currency ?? 'USD');
                const quotedTotal =
                  typeof session.context.quotedTotalMinor === 'number'
                    ? session.context.quotedTotalMinor
                    : 0;
                const tipMinor =
                  typeof session.context.tipMinor === 'number' ? session.context.tipMinor : 0;
                const finalCharge =
                  typeof session.context.finalChargeMinor === 'number'
                    ? session.context.finalChargeMinor
                    : typeof session.context.capturedAmountMinor === 'number'
                      ? session.context.capturedAmountMinor
                      : quotedTotal;
                const deltaMinor = finalCharge - quotedTotal;

                return (
                  <div data-testid="receipt-summary">
                    <h3>Trip Complete — Receipt</h3>
                    <p>
                      State: <strong>{session.currentState}</strong>
                    </p>
                    <dl className="receipt-grid">
                      <dt>Initial Quote</dt>
                      <dd>{formatMinorUnits(quotedTotal, currency)}</dd>
                      {tipMinor > 0 ? (
                        <>
                          <dt>Tip</dt>
                          <dd>{formatMinorUnits(tipMinor, currency)}</dd>
                        </>
                      ) : null}
                      <dt>Delta vs. Initial Quote</dt>
                      <dd data-testid="receipt-delta">{formatSignedDelta(deltaMinor, currency)}</dd>
                    </dl>
                    <p data-kinetik-final-charge="true">
                      <strong>Total charged: {formatMinorUnits(finalCharge, currency)}</strong>
                    </p>
                  </div>
                );
              },
              cancelled: ({ session }) => {
                const currency = String(session.context.currency ?? 'USD');
                const quotedTotal =
                  typeof session.context.quotedTotalMinor === 'number'
                    ? session.context.quotedTotalMinor
                    : null;
                const cancellationFee =
                  typeof session.context.cancellationFeeMinor === 'number'
                    ? session.context.cancellationFeeMinor
                    : 0;

                return (
                  <div data-testid="cancelled-summary">
                    <h3>Ride Cancelled</h3>
                    <p>
                      State: <strong>{session.currentState}</strong>
                    </p>
                    <dl className="receipt-grid">
                      <dt>Cancellation Fee</dt>
                      <dd>
                        {formatMinorUnits(cancellationFee, currency)}{' '}
                        {cancellationFee === 0
                          ? '(Free cancellation — hold released)'
                          : '(Cancellation fee charged)'}
                      </dd>
                      {quotedTotal !== null ? (
                        <>
                          <dt>Original Quoted Fare</dt>
                          <dd>{formatMinorUnits(quotedTotal, currency)}</dd>
                        </>
                      ) : null}
                    </dl>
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

      <section className="card" data-testid="trip-history-panel">
        <div className="history-header">
          <h3>Trip History &amp; Active Rides ({history.sessions.length})</h3>
          <button type="button" disabled={history.isLoading} onClick={() => void history.refresh()}>
            {history.isLoading ? 'Refreshing...' : 'Refresh History'}
          </button>
        </div>
        {history.error ? <p role="alert">{history.error.message}</p> : null}
        {history.sessions.length === 0 ? (
          <p className="history-empty">No rides yet — start checkout to record your first trip.</p>
        ) : (
          <ul className="history-list">
            {history.sessions.map((s) => {
              const currency = String(s.context.currency ?? 'USD');
              const amountMinor =
                s.currentState === 'Cancelled'
                  ? Number(s.context.cancellationFeeMinor ?? 0)
                  : s.currentState === 'Refunded'
                    ? Number(s.context.refundedAmountMinor ?? 0)
                    : Number(
                        s.context.finalChargeMinor ??
                          s.context.capturedAmountMinor ??
                          s.context.quotedTotalMinor ??
                          0,
                      );
              const amountLabel =
                s.currentState === 'Cancelled'
                  ? `Cancel fee ${formatMinorUnits(amountMinor, currency)}`
                  : s.currentState === 'Refunded'
                    ? `Refunded ${formatMinorUnits(amountMinor, currency)}`
                    : s.status === 'completed'
                      ? `Charged ${formatMinorUnits(amountMinor, currency)}`
                      : `Quoted ${formatMinorUnits(amountMinor, currency)}`;

              return (
                <li key={s.id} className="history-item">
                  <div>
                    <code>{s.id}</code>
                    <div className="history-meta">
                      <strong>{s.currentState}</strong> · {s.status} · {amountLabel}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onSessionCreated(s.id);
                      setActiveState(s.currentState);
                      setDriverLocation(null);
                    }}
                  >
                    View / Resume
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export function App({
  bridge: providedBridge,
  initialMode = 'demo',
  liveClient,
  initialServerUrl,
}: AppProps) {
  const bridge = useMemo(() => providedBridge ?? createPlatformBridge(), [providedBridge]);
  const [mode, setMode] = useState<'demo' | 'live'>(initialMode);
  const [serverUrl, setServerUrl] = useState(initialServerUrl ?? DEFAULT_LIVE_SERVER_URL);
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

      if (liveClient) {
        if (active) {
          setRuntimeCtx({ mode: 'live', riderClient: liveClient, driverClient: null });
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
  }, [mode, serverUrl, authToken, bridge, liveClient]);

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
              <div className="server-presets">
                <button type="button" onClick={() => setServerUrl(DEFAULT_LIVE_SERVER_URL)}>
                  api.kinetik.build
                </button>
                <button type="button" onClick={() => setServerUrl(LOCAL_SERVER_URL)}>
                  localhost:4000
                </button>
              </div>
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
