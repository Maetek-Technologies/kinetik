import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type FetchLike, type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import {
  type CheckoutWorkflow,
  type Product,
  type RuleSet,
  type WorkflowActorRole,
  type WorkflowTransition,
  validateProductInputs,
} from '@maetek/kinetik-core';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
} from '@maetek/kinetik-example-rideshare';
import { KinetikProvider } from '@maetek/kinetik-react';
import { createKinetikServer } from '@maetek/kinetik-server';
import {
  CheckoutOrchestrator,
  type CheckoutStepComponentProps,
  DynamicProductConfigurator,
  formatMinorUnits,
} from '@maetek/kinetik-ui';
import { useEffect, useMemo, useRef, useState } from 'react';

export interface MobileSimulatorProps {
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
}

type SimulatorActorRole = WorkflowActorRole;

const ACTOR_OPTIONS: readonly { role: SimulatorActorRole; label: string; userId: string }[] = [
  { role: 'customer', label: 'Customer', userId: 'sim_user' },
  { role: 'operator', label: 'Driver', userId: 'drv_42' },
  { role: 'system', label: 'System', userId: 'sys_sim' },
  { role: 'admin', label: 'Admin', userId: 'adm_sim' },
];

const INITIAL_SIM_CLOCK_MS = Date.parse('2026-12-22T18:00:00Z');

function collectCustomEffectNames(workflow: CheckoutWorkflow): string[] {
  const names = new Set<string>();
  const visit = (effects: CheckoutWorkflow['states'][string]['onEnterEffects']) => {
    if (!effects) return;
    for (const effect of effects) {
      if (
        effect.type === 'CUSTOM' &&
        typeof effect.params?.name === 'string' &&
        effect.params.name.length > 0
      ) {
        names.add(effect.params.name);
      }
    }
  };
  for (const node of Object.values(workflow.states)) {
    visit(node.onEnterEffects);
    visit(node.onExitEffects);
    for (const transition of node.transitions) {
      visit(transition.effects);
    }
  }
  return [...names];
}

function buildDefaultInputsForProduct(product: Product): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(product.inputSchema.properties)) {
    if (key === 'origin' && prop.format === 'coordinates') {
      defaults[key] = DOWNTOWN_PICKUP;
    } else if (key === 'destination' && prop.format === 'coordinates') {
      defaults[key] = DOWNTOWN_DROPOFF;
    } else if (key === 'vehicleTier' && prop.enum?.includes('standard')) {
      defaults[key] = 'standard';
    } else if (key === 'passengerCount' && (prop.type === 'integer' || prop.type === 'number')) {
      defaults[key] = 2;
    } else if (prop.default !== undefined) {
      defaults[key] = prop.default;
    } else if (prop.enum && prop.enum.length > 0) {
      defaults[key] = prop.enum[0];
    } else if (prop.format === 'coordinates') {
      defaults[key] = DOWNTOWN_PICKUP;
    } else if (prop.format === 'email') {
      defaults[key] = 'dev@kinetik.build';
    } else if (prop.format === 'date-time') {
      defaults[key] = '2026-12-22T18:00';
    } else if (prop.format === 'date') {
      defaults[key] = '2026-12-22';
    } else if (prop.type === 'boolean') {
      defaults[key] = false;
    } else if (prop.type === 'integer' || prop.type === 'number') {
      defaults[key] = prop.minimum ?? 1;
    } else {
      defaults[key] = 'sample';
    }
  }
  return defaults;
}

function buildDefaultTransitionPayload(transition: WorkflowTransition): Record<string, unknown> {
  const schema = transition.payloadSchema;
  if (!schema || !schema.properties) {
    return {};
  }
  const payload: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (key === 'paymentMethodId') {
      payload[key] = 'pm_default_card';
    } else if (key === 'operatorId') {
      payload[key] = 'drv_42';
    } else if (key === 'actualDistanceMiles') {
      payload[key] = 5.5;
    } else if (key === 'actualDurationMinutes') {
      payload[key] = 16;
    } else if (key === 'tipMinor') {
      payload[key] = 500;
    } else if (prop.default !== undefined) {
      payload[key] = prop.default;
    } else if (prop.enum && prop.enum.length > 0) {
      payload[key] = prop.enum[0];
    } else if (prop.type === 'integer' || prop.type === 'number') {
      payload[key] = prop.minimum ?? 1;
    } else if (prop.type === 'boolean') {
      payload[key] = false;
    } else {
      payload[key] = 'sample';
    }
  }
  return payload;
}

function SimulatorStepView({
  actorRole,
  session,
  currentStep,
  availableTransitions,
  isTransitioning,
  dispatchEvent,
}: CheckoutStepComponentProps & { actorRole: SimulatorActorRole }) {
  const [draftPayloads, setDraftPayloads] = useState<Record<string, Record<string, unknown>>>({});

  const getPayload = (transition: WorkflowTransition): Record<string, unknown> => {
    return draftPayloads[transition.event] ?? buildDefaultTransitionPayload(transition);
  };

  const updateField = (transition: WorkflowTransition, key: string, value: unknown) => {
    setDraftPayloads((prev) => ({
      ...prev,
      [transition.event]: { ...getPayload(transition), [key]: value },
    }));
  };

  const finalCharge =
    typeof session.context.finalChargeMinor === 'number'
      ? session.context.finalChargeMinor
      : typeof session.context.capturedAmountMinor === 'number'
        ? session.context.capturedAmountMinor
        : null;
  const currency = typeof session.context.currency === 'string' ? session.context.currency : 'USD';

  return (
    <div data-testid={`sim-step-${session.currentState}`} className="sim-step">
      <h3>{currentStep.title ?? session.currentState}</h3>
      {currentStep.description ? <p className="muted">{currentStep.description}</p> : null}
      <p>
        State: <strong data-testid="sim-current-state">{session.currentState}</strong>
      </p>
      <p className="muted">Acting as: {actorRole}</p>
      {session.stateTimeoutAt ? (
        <p className="muted" data-testid="sim-state-timeout">
          Timeout at: <code>{session.stateTimeoutAt}</code>
        </p>
      ) : null}

      {finalCharge !== null ? (
        <p data-kinetik-final-charge="true">
          <strong>Total charged: {formatMinorUnits(finalCharge, currency)}</strong>
        </p>
      ) : null}

      {availableTransitions.length > 0 ? (
        <div className="sim-transitions">
          {availableTransitions.map((transition) => {
            const props = transition.payloadSchema?.properties;
            const entries = props ? Object.entries(props) : [];
            const payload = getPayload(transition);

            return (
              <div key={transition.event} className="sim-transition-card">
                {entries.length > 0 ? (
                  <div className="sim-payload-grid">
                    {entries.map(([key, prop]) => {
                      const isNumeric = prop.type === 'integer' || prop.type === 'number';
                      const inputId = `sim-payload-${transition.event}-${key}`;
                      return (
                        <label key={key} htmlFor={inputId}>
                          {prop.title ?? key}
                          <input
                            id={inputId}
                            type={isNumeric ? 'number' : 'text'}
                            step={prop.type === 'integer' ? '1' : 'any'}
                            value={payload[key] === undefined ? '' : String(payload[key])}
                            onChange={(e) =>
                              updateField(
                                transition,
                                key,
                                isNumeric ? Number(e.target.value) : e.target.value,
                              )
                            }
                          />
                        </label>
                      );
                    })}
                  </div>
                ) : null}
                <button
                  type="button"
                  className={transition.event === 'CANCEL' ? undefined : 'primary'}
                  disabled={isTransitioning}
                  onClick={() => {
                    dispatchEvent(
                      transition.event,
                      transition.event === 'CANCEL' ? undefined : payload,
                    ).catch(() => {});
                  }}
                >
                  {transition.event}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {session.status === 'active' && !availableTransitions.some((t) => t.event !== 'CANCEL') ? (
        <p className="muted" data-testid="sim-actor-hint">
          {availableTransitions.length === 0
            ? `No actions available for ${actorRole} in this state`
            : `Only CANCEL is available for ${actorRole} here`}{' '}
          — switch <strong>Act as</strong> above to Driver, System, or Admin to advance the
          workflow.
        </p>
      ) : null}
    </div>
  );
}

export function MobileSimulator({ product, ruleSet, workflow }: MobileSimulatorProps) {
  const [client, setClient] = useState<KinetikClient | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [actorRole, setActorRole] = useState<SimulatorActorRole>('customer');
  const [simInputs, setSimInputs] = useState<Record<string, unknown>>(() =>
    buildDefaultInputsForProduct(product),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [stubbedEffectWarnings, setStubbedEffectWarnings] = useState<
    Array<{ id: number; message: string }>
  >([]);
  const [sweepResult, setSweepResult] = useState<string | null>(null);

  const actorRoleRef = useRef<SimulatorActorRole>(actorRole);
  actorRoleRef.current = actorRole;
  const serverRef = useRef<ReturnType<typeof createKinetikServer> | null>(null);
  const storageRef = useRef<MemoryStorageAdapter | null>(null);
  const simClockMsRef = useRef<number>(INITIAL_SIM_CLOCK_MS);
  const warningSeqRef = useRef<number>(0);

  const schemaKey = useMemo(() => JSON.stringify(product.inputSchema), [product.inputSchema]);
  const workflowCustomEffects = useMemo(() => collectCustomEffectNames(workflow), [workflow]);
  const unregisteredCustomEffects = useMemo(
    () => workflowCustomEffects.filter((name) => name !== 'metroride_cancel_with_policy'),
    [workflowCustomEffects],
  );
  const prevProductIdentityRef = useRef(`${product.tenantId}:${product.id}`);

  useEffect(() => {
    const nextIdentity = `${product.tenantId}:${product.id}`;
    if (prevProductIdentityRef.current !== nextIdentity) {
      prevProductIdentityRef.current = nextIdentity;
      serverRef.current = null;
      storageRef.current = null;
      setClient(null);
      setSessionId(null);
      setStubbedEffectWarnings([]);
      setSweepResult(null);
      setError(null);
    }
  }, [product.id, product.tenantId]);

  useEffect(() => {
    const defaults = buildDefaultInputsForProduct(product);
    setSimInputs((prev) => {
      const merged: Record<string, unknown> = {};
      for (const key of Object.keys(product.inputSchema.properties)) {
        merged[key] = Object.hasOwn(prev, key) ? prev[key] : defaults[key];
      }
      return merged;
    });
  }, [product]);

  const handleLaunch = async () => {
    setBusy(true);
    setError(null);
    setStubbedEffectWarnings([]);
    setSweepResult(null);
    try {
      const inputCheck = validateProductInputs(product, simInputs);
      if (!inputCheck.success) {
        const details = inputCheck.error.issues
          .map((issue) => `${issue.path || 'input'}: ${issue.message}`)
          .join('; ');
        setError(`Invalid inputs — ${details}`);
        return;
      }

      simClockMsRef.current = INITIAL_SIM_CLOCK_MS;
      const nowIso = () => new Date(simClockMsRef.current).toISOString();

      const storage = new MemoryStorageAdapter();
      const payments = new MemoryPaymentAdapter({ now: nowIso });
      const eventBus = new MemoryEventBusAdapter();

      await storage.saveProduct(product.tenantId, product);
      await storage.saveRuleSet(product.tenantId, ruleSet);
      await storage.saveWorkflow(product.tenantId, workflow);
      if (
        product.archetype === 'physical' &&
        product.fulfillmentConfig.inventoryTracking &&
        product.fulfillmentConfig.sku
      ) {
        await storage.setStockOnHand(product.tenantId, product.fulfillmentConfig.sku, 12);
      }

      const customEffectHandlers: NonNullable<
        Parameters<typeof createKinetikServer>[0]['customEffectHandlers']
      > = {
        metroride_cancel_with_policy: async ({
          tenantId,
          session: activeSession,
          payments: activePayments,
          idempotencyKey,
        }) => {
          const paymentIntentId =
            typeof activeSession.context.paymentIntentId === 'string' &&
            activeSession.context.paymentIntentId.length > 0
              ? activeSession.context.paymentIntentId
              : undefined;
          if (!paymentIntentId) {
            return { feeApplied: false, feeMinor: 0 };
          }
          const released = await activePayments.releaseHold({
            tenantId,
            sessionId: activeSession.id,
            paymentIntentId,
            idempotencyKey: idempotencyKey ? `${idempotencyKey}:cancel_release` : undefined,
          });
          activeSession.context.cancellationFeeMinor = 0;
          activeSession.context.paymentStatus = released.status;
          return { feeApplied: false, feeMinor: 0 };
        },
      };

      for (const handlerName of unregisteredCustomEffects) {
        customEffectHandlers[handlerName] = async ({ session: activeSession }) => {
          warningSeqRef.current += 1;
          const id = warningSeqRef.current;
          setStubbedEffectWarnings((prev) => [
            ...prev,
            {
              id,
              message: `Stubbed custom effect: ${handlerName} (state: ${activeSession.currentState})`,
            },
          ]);
          return { stubbed: true, handlerName };
        };
      }

      const server = createKinetikServer({
        storage,
        payments,
        eventBus,
        now: nowIso,
        // In-browser sandbox: the author switches actors and sets trip facts.
        allowClientPricingContext: true,
        customEffectHandlers,
        auth: {
          verifyRequest: () => {
            const currentRole = actorRoleRef.current;
            const match = ACTOR_OPTIONS.find((opt) => opt.role === currentRole) ?? ACTOR_OPTIONS[0];
            return {
              userId: match?.userId ?? 'sim_user',
              role: currentRole,
              tenantId: product.tenantId,
            };
          },
        },
      });
      serverRef.current = server;
      storageRef.current = storage;

      const inProcessFetch: FetchLike = async (input, init) => {
        const { signal: _signal, ...rest } = init ?? {};
        return server.fetch(new Request(input, rest));
      };
      const simClient = createKinetikClient({
        baseUrl: 'http://studio-sim.local',
        tenantId: product.tenantId,
        fetch: inProcessFetch,
      });

      const previousRole = actorRoleRef.current;
      actorRoleRef.current = 'customer';
      const { quote } = await simClient.createQuote({
        productSlug: product.slug,
        inputs: inputCheck.data,
        metrics: { distanceMiles: 4, durationMinutes: 12, rentalHours: 2 },
        environment: { hourOfDay: 18, geofences: { downtown: METRORIDE_GEOFENCE } },
      });
      const { session } = await simClient.createSession({ quoteId: quote.id });
      actorRoleRef.current = previousRole;

      setActorRole('customer');
      actorRoleRef.current = 'customer';
      setClient(simClient);
      setSessionId(session.id);
      setRefreshNonce(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerSweep = async () => {
    const server = serverRef.current;
    const storage = storageRef.current;
    if (!server || !storage || !sessionId) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const currentSession = await storage.getSessionById(product.tenantId, sessionId);
      if (currentSession?.stateTimeoutAt) {
        const timeoutMs = Date.parse(currentSession.stateTimeoutAt);
        if (Number.isFinite(timeoutMs) && timeoutMs >= simClockMsRef.current) {
          simClockMsRef.current = timeoutMs + 1000;
        }
      }
      const report = await server.sweep(product.tenantId);
      setSweepResult(
        `Sweep at ${report.sweptAt}: fired ${report.summary.firedTimeoutCount}, skipped ${report.summary.skippedTimeoutCount}, failed ${report.summary.failedTimeoutCount}`,
      );
      setRefreshNonce((prev) => prev + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const renderStep = (props: CheckoutStepComponentProps) => (
    <SimulatorStepView {...props} actorRole={actorRole} />
  );

  return (
    <div className="split-grid" data-testid="mobile-simulator">
      <section className="panel">
        <div className="panel-header">
          <h2>Simulation Inputs</h2>
        </div>
        <p className="muted">
          Generated from <code>{product.slug}</code>&apos;s live <code>inputSchema</code>.
        </p>
        <DynamicProductConfigurator
          key={`${product.slug}-${schemaKey}`}
          product={product}
          initialValues={simInputs}
          onChange={setSimInputs}
          onSubmit={() => void handleLaunch()}
          submitLabel={sessionId ? 'Restart with These Inputs' : 'Launch with These Inputs'}
        />
      </section>

      <section className="panel simulator-stage">
        <div className="panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0 }}>Mobile Checkout Simulator</h2>
            <a
              className="learn-more-link"
              href="https://docs.kinetik.build/docs/tutorials/studio-and-demo"
              target="_blank"
              rel="noreferrer"
            >
              Learn more ↗
            </a>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={!sessionId || busy}
              onClick={() => void handleTriggerSweep()}
            >
              Trigger Timeout / Sweep
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void handleLaunch()}
            >
              {sessionId ? 'Restart Simulation' : 'Launch Simulated Session'}
            </button>
          </div>
        </div>

        <fieldset className="actor-switch" aria-label="Simulated Actor Role">
          <legend className="muted">Act as:</legend>
          {ACTOR_OPTIONS.map((opt) => (
            <button
              key={opt.role}
              type="button"
              className={actorRole === opt.role ? 'active' : undefined}
              onClick={() => {
                actorRoleRef.current = opt.role;
                setActorRole(opt.role);
              }}
            >
              {opt.label}
            </button>
          ))}
        </fieldset>

        {error ? <p role="alert">{error}</p> : null}
        {sweepResult ? (
          <p
            className="badge ok"
            data-testid="sim-sweep-result"
            style={{ marginBottom: '0.75rem' }}
          >
            {sweepResult}
          </p>
        ) : null}
        {unregisteredCustomEffects.length > 0 && stubbedEffectWarnings.length === 0 ? (
          <p className="muted" style={{ marginTop: 0 }}>
            Unregistered custom effects will be stubbed in simulator:{' '}
            <code>{unregisteredCustomEffects.join(', ')}</code>
          </p>
        ) : null}
        {stubbedEffectWarnings.length > 0 ? (
          <output
            className="warning-banner"
            data-testid="sim-custom-effect-warnings"
            style={{ marginBottom: '0.75rem' }}
          >
            <strong>Warning — simulated stub handlers executed:</strong>
            <ul>
              {stubbedEffectWarnings.map((warning) => (
                <li key={warning.id}>{warning.message}</li>
              ))}
            </ul>
          </output>
        ) : null}
        <div className="phone-frame">
          {client && sessionId ? (
            <KinetikProvider client={client} tenantId={product.tenantId}>
              <CheckoutOrchestrator
                key={`${sessionId}-${actorRole}-${refreshNonce}`}
                sessionId={sessionId}
                customStepComponents={{
                  collect_inputs: renderStep,
                  payment_authorization: renderStep,
                  awaiting_assignment: renderStep,
                  live_fulfillment: renderStep,
                  post_fulfillment: renderStep,
                  receipt: renderStep,
                  cancelled: renderStep,
                  custom: renderStep,
                }}
              />
            </KinetikProvider>
          ) : (
            <p className="muted">
              Click <strong>Launch Simulated Session</strong> to run your live Product, RuleSet, and
              Workflow inside an embedded mobile preview.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
