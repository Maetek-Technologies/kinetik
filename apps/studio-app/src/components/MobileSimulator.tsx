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

type SimulatorActorRole = Extract<WorkflowActorRole, 'customer' | 'operator' | 'system'>;

const ACTOR_OPTIONS: readonly { role: SimulatorActorRole; label: string; userId: string }[] = [
  { role: 'customer', label: 'Customer', userId: 'sim_user' },
  { role: 'operator', label: 'Driver', userId: 'drv_42' },
  { role: 'system', label: 'System', userId: 'sys_sim' },
];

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
          — switch <strong>Act as</strong> above to Driver or System to advance the workflow.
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

  const actorRoleRef = useRef<SimulatorActorRole>(actorRole);
  actorRoleRef.current = actorRole;

  const schemaKey = useMemo(() => JSON.stringify(product.inputSchema), [product.inputSchema]);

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
    try {
      const inputCheck = validateProductInputs(product, simInputs);
      if (!inputCheck.success) {
        const details = inputCheck.error.issues
          .map((issue) => `${issue.path || 'input'}: ${issue.message}`)
          .join('; ');
        setError(`Invalid inputs — ${details}`);
        return;
      }

      const storage = new MemoryStorageAdapter();
      const payments = new MemoryPaymentAdapter({ now: () => '2026-12-22T18:00:00Z' });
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

      const server = createKinetikServer({
        storage,
        payments,
        eventBus,
        now: () => '2026-12-22T18:00:00Z',
        // In-browser sandbox: the author switches actors and sets trip facts.
        allowClientPricingContext: true,
        customEffectHandlers: {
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
        },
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
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handleLaunch()}
          >
            {sessionId ? 'Restart Simulation' : 'Launch Simulated Session'}
          </button>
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
        <div className="phone-frame">
          {client && sessionId ? (
            <KinetikProvider client={client} tenantId={product.tenantId}>
              <CheckoutOrchestrator
                key={`${sessionId}-${actorRole}`}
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
