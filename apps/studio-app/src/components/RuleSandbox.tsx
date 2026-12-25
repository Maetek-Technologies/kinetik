import {
  type CommerceRule,
  type PricingAction,
  type PricingPhase,
  type Product,
  type RuleSet,
  evaluatePricing,
} from '@maetek/kinetik-core';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
} from '@maetek/kinetik-example-rideshare';
import { QuoteReceiptCard } from '@maetek/kinetik-ui';
import { useEffect, useMemo, useRef, useState } from 'react';

const OUTSIDE_GEOFENCE = { lat: 37.6213, lng: -122.379 };
const PHASES: readonly PricingPhase[] = ['eligibility', 'base_rate', 'modifiers', 'fees_and_taxes'];

export interface RuleSandboxProps {
  product: Product;
  ruleSet: RuleSet;
  onChange: (next: RuleSet) => void;
}

function buildGenericDefaults(product: Product): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(product.inputSchema.properties)) {
    if (prop.default !== undefined) {
      values[key] = prop.default;
    } else if (prop.enum && prop.enum.length > 0) {
      values[key] = prop.enum[0];
    } else if (prop.type === 'boolean') {
      values[key] = false;
    } else if (prop.type === 'integer' || prop.type === 'number') {
      values[key] = prop.minimum ?? 1;
    } else {
      values[key] = '';
    }
  }
  return values;
}

function formatActionSummary(action: PricingAction): string {
  switch (action.type) {
    case 'add_fixed':
      return `${action.code}: $${(action.amountMinor / 100).toFixed(2)}`;
    case 'add_per_unit':
      return `${action.code}: $${(action.rateMinor / 100).toFixed(2)} × ${action.fact}`;
    case 'multiply_subtotal':
      return `${action.code}: ×${action.factor}`;
    case 'add_percentage':
      return `${action.code}: +${(action.rate * 100).toFixed(1)}%`;
    case 'enforce_minimum':
      return `${action.code}: min $${(action.minAmountMinor / 100).toFixed(2)}`;
    case 'enforce_maximum':
      return `${action.code}: max $${(action.maxAmountMinor / 100).toFixed(2)}`;
    case 'reject':
      return `reject (${action.code})`;
  }
}

function getVehicleTierOptions(product: Product): string[] {
  const schemaEnum = product.inputSchema.properties.vehicleTier?.enum;
  if (Array.isArray(schemaEnum) && schemaEnum.length > 0) {
    return schemaEnum.map(String);
  }
  if (product.archetype === 'on_demand_service' && product.fulfillmentConfig.serviceTiers?.length) {
    return product.fulfillmentConfig.serviceTiers.map((tier) => tier.code);
  }
  return ['standard', 'xl'];
}

function getDefaultVehicleTier(product: Product, options: string[]): string {
  const schemaDefault = product.inputSchema.properties.vehicleTier?.default;
  if (typeof schemaDefault === 'string' && options.includes(schemaDefault)) {
    return schemaDefault;
  }
  if (product.slug.endsWith('-xl') && options.includes('xl')) {
    return 'xl';
  }
  if (options.includes('standard')) {
    return 'standard';
  }
  return options[0] ?? 'standard';
}

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `${label} is invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function RuleSandbox({ product, ruleSet, onChange }: RuleSandboxProps) {
  const isMetroRide = product.slug.startsWith('metroride-');
  const vehicleTierOptions = useMemo(() => getVehicleTierOptions(product), [product]);

  const [vehicleTier, setVehicleTier] = useState<string>(() =>
    getDefaultVehicleTier(product, getVehicleTierOptions(product)),
  );
  const [hourOfDay, setHourOfDay] = useState(14);
  const [distanceMiles, setDistanceMiles] = useState(4);
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [passengerCount, setPassengerCount] = useState(2);
  const [inGeofence, setInGeofence] = useState(true);
  const [promoCodesText, setPromoCodesText] = useState('');
  const [demandRatioText, setDemandRatioText] = useState('');
  const [customerJsonText, setCustomerJsonText] = useState('{}');
  const [envJsonText, setEnvJsonText] = useState('{}');

  const [genericInputs, setGenericInputs] = useState<Record<string, unknown>>(() =>
    buildGenericDefaults(product),
  );
  const [rentalHours, setRentalHours] = useState(2);
  const [quantity, setQuantity] = useState(1);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const prevProductIdRef = useRef(product.id);

  useEffect(() => {
    const nextOptions = getVehicleTierOptions(product);
    if (prevProductIdRef.current !== product.id) {
      prevProductIdRef.current = product.id;
      setVehicleTier(getDefaultVehicleTier(product, nextOptions));
    } else {
      setVehicleTier((prev) =>
        nextOptions.includes(prev) ? prev : getDefaultVehicleTier(product, nextOptions),
      );
    }
    setGenericInputs(buildGenericDefaults(product));
    setEditingRuleId(null);
  }, [product]);

  const quoteResult = useMemo(() => {
    try {
      const promoCodes = promoCodesText
        .split(',')
        .map((code) => code.trim())
        .filter((code) => code.length > 0);
      const trimmedDemand = demandRatioText.trim();
      const parsedDemand = trimmedDemand.length > 0 ? Number(trimmedDemand) : undefined;
      if (parsedDemand !== undefined && (!Number.isFinite(parsedDemand) || parsedDemand < 0)) {
        throw new Error('Demand ratio must be a non-negative number.');
      }
      const parsedCustomer = parseJsonObject(customerJsonText, 'Customer attributes JSON');
      const parsedEnv = parseJsonObject(envJsonText, 'Environment facts JSON');

      const result = evaluatePricing(
        product,
        {
          quantity,
          inputs: isMetroRide
            ? {
                origin: inGeofence ? DOWNTOWN_PICKUP : OUTSIDE_GEOFENCE,
                destination: DOWNTOWN_DROPOFF,
                vehicleTier,
                passengerCount,
              }
            : genericInputs,
          metrics: isMetroRide
            ? { distanceMiles, durationMinutes }
            : { rentalHours, distanceMiles, durationMinutes },
          ...(promoCodes.length > 0 ? { promoCodes } : {}),
          ...(Object.keys(parsedCustomer).length > 0 ? { customer: parsedCustomer } : {}),
        },
        {
          ...parsedEnv,
          timestamp:
            typeof parsedEnv.timestamp === 'string' && parsedEnv.timestamp.length > 0
              ? parsedEnv.timestamp
              : '2026-12-22T12:00:00Z',
          hourOfDay:
            typeof parsedEnv.hourOfDay === 'number' && Number.isFinite(parsedEnv.hourOfDay)
              ? parsedEnv.hourOfDay
              : hourOfDay,
          geofences:
            parsedEnv.geofences !== null &&
            typeof parsedEnv.geofences === 'object' &&
            !Array.isArray(parsedEnv.geofences)
              ? (parsedEnv.geofences as Record<string, unknown>)
              : { downtown: METRORIDE_GEOFENCE },
          ...(parsedDemand !== undefined ? { demandRatio: parsedDemand } : {}),
        },
        ruleSet,
      );
      return { result, error: null as string | null };
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : String(err) };
    }
  }, [
    product,
    ruleSet,
    isMetroRide,
    quantity,
    vehicleTier,
    hourOfDay,
    distanceMiles,
    durationMinutes,
    passengerCount,
    inGeofence,
    promoCodesText,
    demandRatioText,
    customerJsonText,
    envJsonText,
    genericInputs,
    rentalHours,
  ]);

  const toggleRule = (ruleId: string) => {
    onChange({
      ...ruleSet,
      rules: ruleSet.rules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    });
  };

  const updateRule = (ruleId: string, updater: (rule: CommerceRule) => CommerceRule) => {
    onChange({
      ...ruleSet,
      rules: ruleSet.rules.map((r) => (r.id === ruleId ? updater(r) : r)),
    });
  };

  const deleteRule = (ruleId: string) => {
    onChange({
      ...ruleSet,
      rules: ruleSet.rules.filter((r) => r.id !== ruleId),
    });
    if (editingRuleId === ruleId) {
      setEditingRuleId(null);
    }
  };

  const addCustomRule = () => {
    let idx = ruleSet.rules.length + 1;
    let id = `rule_custom_${idx}`;
    const existingIds = new Set(ruleSet.rules.map((r) => r.id));
    while (existingIds.has(id)) {
      idx += 1;
      id = `rule_custom_${idx}`;
    }
    const newRule: CommerceRule = {
      id,
      name: `Custom Fee ${idx}`,
      phase: 'fees_and_taxes',
      priority: 50,
      enabled: true,
      conditions: {},
      actions: [
        {
          type: 'add_fixed',
          code: `CUSTOM_FEE_${idx}`,
          label: `Custom fee #${idx}`,
          amountMinor: 250,
        },
      ],
    };
    onChange({
      ...ruleSet,
      rules: [...ruleSet.rules, newRule],
    });
    setEditingRuleId(id);
  };

  const updateSurgeFactor = (factor: number) => {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    updateRule('mod_peak_surge', (r) => ({
      ...r,
      actions: r.actions.map((action) =>
        action.type === 'multiply_subtotal'
          ? { ...action, factor, label: `Peak-hour surge (${factor}x)` }
          : action,
      ),
    }));
  };

  const surgeRule = ruleSet.rules.find((r) => r.id === 'mod_peak_surge');
  const currentSurge =
    surgeRule?.actions.find((a) => a.type === 'multiply_subtotal')?.factor ?? 1.35;

  return (
    <div className="split-grid" data-testid="rule-sandbox">
      <section className="panel">
        <div className="panel-header">
          <h2 style={{ margin: 0 }}>Scenario Inputs</h2>
          <a
            className="learn-more-link"
            href="https://docs.kinetik.build/docs/recipes/surge-pricing"
            target="_blank"
            rel="noreferrer"
          >
            Learn more ↗
          </a>
        </div>

        <div className="field-grid">
          {isMetroRide ? (
            <>
              <label>
                Vehicle Tier
                <select value={vehicleTier} onChange={(e) => setVehicleTier(e.target.value)}>
                  {vehicleTierOptions.map((tier) => (
                    <option key={tier} value={tier}>
                      {tier}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Hour of Day (0-23)
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={hourOfDay}
                  onChange={(e) => setHourOfDay(Number(e.target.value))}
                />
              </label>
              <label>
                Distance (mi)
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={distanceMiles}
                  onChange={(e) => setDistanceMiles(Number(e.target.value))}
                />
              </label>
              <label>
                Duration (min)
                <input
                  type="number"
                  min={0}
                  step="1"
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                />
              </label>
              <label>
                Passengers
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={passengerCount}
                  onChange={(e) => setPassengerCount(Number(e.target.value))}
                />
              </label>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={inGeofence}
                  onChange={(e) => setInGeofence(e.target.checked)}
                />
                Inside Geofence
              </label>
            </>
          ) : (
            <>
              {Object.entries(product.inputSchema.properties).map(([key, prop]) => {
                const serviceTierEnum =
                  key === 'vehicleTier' &&
                  product.archetype === 'on_demand_service' &&
                  product.fulfillmentConfig.serviceTiers?.length
                    ? product.fulfillmentConfig.serviceTiers.map((tier) => tier.code)
                    : undefined;
                const enumOptions = prop.enum && prop.enum.length > 0 ? prop.enum : serviceTierEnum;
                if (enumOptions && enumOptions.length > 0) {
                  return (
                    <label key={key}>
                      {prop.title ?? key}
                      <select
                        value={String(genericInputs[key] ?? enumOptions[0])}
                        onChange={(e) =>
                          setGenericInputs((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                      >
                        {enumOptions.map((opt) => (
                          <option key={String(opt)} value={String(opt)}>
                            {String(opt)}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                }
                if (prop.type === 'boolean') {
                  return (
                    <label key={key} className="inline-check">
                      <input
                        type="checkbox"
                        checked={Boolean(genericInputs[key])}
                        onChange={(e) =>
                          setGenericInputs((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                      />
                      {prop.title ?? key}
                    </label>
                  );
                }
                if (prop.type === 'integer' || prop.type === 'number') {
                  return (
                    <label key={key}>
                      {prop.title ?? key}
                      <input
                        type="number"
                        min={prop.minimum}
                        max={prop.maximum}
                        value={Number(genericInputs[key] ?? prop.minimum ?? 1)}
                        onChange={(e) =>
                          setGenericInputs((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                        }
                      />
                    </label>
                  );
                }
                return (
                  <label key={key}>
                    {prop.title ?? key}
                    <input
                      type="text"
                      value={String(genericInputs[key] ?? '')}
                      onChange={(e) =>
                        setGenericInputs((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                    />
                  </label>
                );
              })}
              <label>
                Hour of Day (0-23)
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={hourOfDay}
                  onChange={(e) => setHourOfDay(Number(e.target.value))}
                />
              </label>
              <label>
                Rental Hours
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={rentalHours}
                  onChange={(e) => setRentalHours(Number(e.target.value))}
                />
              </label>
              <label>
                Quantity
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
                />
              </label>
            </>
          )}
        </div>

        <div className="facts-section" data-testid="sandbox-facts-section">
          <h3 style={{ marginBottom: '0.5rem' }}>Pricing Facts &amp; Context</h3>
          <div className="field-grid">
            <label>
              Promo Codes
              <input
                type="text"
                aria-label="Promo Codes"
                placeholder="e.g. SAVE10, VIP"
                value={promoCodesText}
                onChange={(e) => setPromoCodesText(e.target.value)}
              />
            </label>
            <label>
              Demand Ratio
              <input
                type="number"
                aria-label="Demand Ratio"
                min={0}
                step="0.1"
                placeholder="e.g. 1.5"
                value={demandRatioText}
                onChange={(e) => setDemandRatioText(e.target.value)}
              />
            </label>
          </div>
          <div className="field-grid">
            <label>
              Customer Attributes (JSON)
              <textarea
                aria-label="Customer Attributes (JSON)"
                rows={2}
                placeholder='{"loyaltyTier": "gold"}'
                value={customerJsonText}
                onChange={(e) => setCustomerJsonText(e.target.value)}
              />
            </label>
            <label>
              Environment Facts (JSON)
              <textarea
                aria-label="Environment Facts (JSON)"
                rows={2}
                placeholder='{"region": "sf-downtown", "metadata": {"weather": "rain"}}'
                value={envJsonText}
                onChange={(e) => setEnvJsonText(e.target.value)}
              />
            </label>
          </div>
        </div>

        <div className="panel-header" style={{ marginTop: '0.75rem' }}>
          <h3 style={{ margin: 0 }}>Rules ({ruleSet.rules.length})</h3>
          <button type="button" className="primary" onClick={addCustomRule}>
            + Add Rule
          </button>
        </div>

        {surgeRule ? (
          <label className="field-inline" style={{ marginBottom: '0.65rem' }}>
            Peak Surge Factor
            <input
              type="number"
              step="0.05"
              min="0.5"
              max="5"
              value={currentSurge}
              onChange={(e) => updateSurgeFactor(Number(e.target.value))}
            />
          </label>
        ) : null}

        <ul className="item-list rule-list">
          {ruleSet.rules.map((rule) => {
            const isEditing = editingRuleId === rule.id;
            return (
              <li key={rule.id} className="rule-row">
                <div className="rule-row-top">
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={() => toggleRule(rule.id)}
                    />
                    <span>
                      <code>[{rule.phase}]</code> {rule.name}
                    </span>
                  </label>
                  <button
                    type="button"
                    aria-label={`Edit ${rule.id}`}
                    onClick={() => setEditingRuleId(isEditing ? null : rule.id)}
                  >
                    {isEditing ? 'Done' : 'Edit'}
                  </button>
                </div>

                {!isEditing && rule.actions.length > 0 ? (
                  <div className="rule-summary muted">
                    {rule.actions.map((a) => formatActionSummary(a)).join(' · ')}
                  </div>
                ) : null}

                {isEditing ? (
                  <div className="rule-editor" data-testid={`rule-editor-${rule.id}`}>
                    <div className="field-grid">
                      <label>
                        Rule Name
                        <input
                          type="text"
                          value={rule.name}
                          onChange={(e) =>
                            updateRule(rule.id, (r) => ({ ...r, name: e.target.value }))
                          }
                        />
                      </label>
                      <label>
                        Phase
                        <select
                          value={rule.phase}
                          onChange={(e) =>
                            updateRule(rule.id, (r) => ({
                              ...r,
                              phase: e.target.value as PricingPhase,
                            }))
                          }
                        >
                          {PHASES.map((phase) => (
                            <option key={phase} value={phase}>
                              {phase}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Priority
                        <input
                          type="number"
                          value={rule.priority}
                          onChange={(e) =>
                            updateRule(rule.id, (r) => ({ ...r, priority: Number(e.target.value) }))
                          }
                        />
                      </label>
                    </div>

                    {rule.actions.map((action, actionIdx) => (
                      <div key={`${action.code}-${actionIdx}`} className="action-editor">
                        <span className="meta-label">
                          Action {actionIdx + 1} · <code>{action.type}</code>
                        </span>
                        <div className="field-grid">
                          {'label' in action ? (
                            <label>
                              Label
                              <input
                                type="text"
                                value={action.label}
                                onChange={(e) =>
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && 'label' in a
                                        ? { ...a, label: e.target.value }
                                        : a,
                                    ),
                                  }))
                                }
                              />
                            </label>
                          ) : null}

                          {action.type === 'add_fixed' ? (
                            <label>
                              Amount (cents)
                              <input
                                type="number"
                                value={action.amountMinor}
                                onChange={(e) => {
                                  const next = Math.round(Number(e.target.value));
                                  if (!Number.isFinite(next)) return;
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'add_fixed'
                                        ? { ...a, amountMinor: next }
                                        : a,
                                    ),
                                  }));
                                }}
                              />
                            </label>
                          ) : null}

                          {action.type === 'add_per_unit' ? (
                            <>
                              <label>
                                Rate (cents)
                                <input
                                  type="number"
                                  value={action.rateMinor}
                                  onChange={(e) => {
                                    const next = Math.round(Number(e.target.value));
                                    if (!Number.isFinite(next)) return;
                                    updateRule(rule.id, (r) => ({
                                      ...r,
                                      actions: r.actions.map((a, i) =>
                                        i === actionIdx && a.type === 'add_per_unit'
                                          ? { ...a, rateMinor: next }
                                          : a,
                                      ),
                                    }));
                                  }}
                                />
                              </label>
                              <label>
                                Fact Path
                                <input
                                  type="text"
                                  value={action.fact}
                                  onChange={(e) =>
                                    updateRule(rule.id, (r) => ({
                                      ...r,
                                      actions: r.actions.map((a, i) =>
                                        i === actionIdx && a.type === 'add_per_unit'
                                          ? { ...a, fact: e.target.value }
                                          : a,
                                      ),
                                    }))
                                  }
                                />
                              </label>
                            </>
                          ) : null}

                          {action.type === 'multiply_subtotal' ? (
                            <label>
                              Factor
                              <input
                                type="number"
                                step="0.05"
                                min="0.05"
                                value={action.factor}
                                onChange={(e) => {
                                  const next = Number(e.target.value);
                                  if (!Number.isFinite(next) || next <= 0) return;
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'multiply_subtotal'
                                        ? { ...a, factor: next }
                                        : a,
                                    ),
                                  }));
                                }}
                              />
                            </label>
                          ) : null}

                          {action.type === 'add_percentage' ? (
                            <label>
                              Rate (e.g. 0.08 = 8%)
                              <input
                                type="number"
                                step="0.01"
                                value={action.rate}
                                onChange={(e) => {
                                  const next = Number(e.target.value);
                                  if (!Number.isFinite(next)) return;
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'add_percentage'
                                        ? { ...a, rate: next }
                                        : a,
                                    ),
                                  }));
                                }}
                              />
                            </label>
                          ) : null}

                          {action.type === 'enforce_minimum' ? (
                            <label>
                              Minimum (cents)
                              <input
                                type="number"
                                value={action.minAmountMinor}
                                onChange={(e) => {
                                  const next = Math.round(Number(e.target.value));
                                  if (!Number.isFinite(next)) return;
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'enforce_minimum'
                                        ? { ...a, minAmountMinor: next }
                                        : a,
                                    ),
                                  }));
                                }}
                              />
                            </label>
                          ) : null}

                          {action.type === 'enforce_maximum' ? (
                            <label>
                              Maximum (cents)
                              <input
                                type="number"
                                value={action.maxAmountMinor}
                                onChange={(e) => {
                                  const next = Math.round(Number(e.target.value));
                                  if (!Number.isFinite(next)) return;
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'enforce_maximum'
                                        ? { ...a, maxAmountMinor: next }
                                        : a,
                                    ),
                                  }));
                                }}
                              />
                            </label>
                          ) : null}

                          {action.type === 'reject' ? (
                            <label>
                              Message
                              <input
                                type="text"
                                value={action.message}
                                onChange={(e) =>
                                  updateRule(rule.id, (r) => ({
                                    ...r,
                                    actions: r.actions.map((a, i) =>
                                      i === actionIdx && a.type === 'reject'
                                        ? { ...a, message: e.target.value }
                                        : a,
                                    ),
                                  }))
                                }
                              />
                            </label>
                          ) : null}
                        </div>
                      </div>
                    ))}

                    <div className="rule-editor-footer">
                      <button
                        type="button"
                        className="danger-btn"
                        aria-label={`Delete ${rule.id}`}
                        onClick={() => deleteRule(rule.id)}
                      >
                        Delete Rule
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel">
        <h2>Local Quote Evaluation (@maetek/kinetik-core)</h2>
        {quoteResult.error ? <p role="alert">{quoteResult.error}</p> : null}
        <QuoteReceiptCard
          breakdown={quoteResult.result?.eligible ? quoteResult.result : null}
          rejections={quoteResult.result?.rejections ?? []}
          showRejectionCodes
        />

        {quoteResult.result ? (
          <>
            <h3>Rule Execution Trace</h3>
            <table className="trace-table" data-testid="rule-trace-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Phase</th>
                  <th>Matched</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {quoteResult.result.trace.map((entry) => (
                  <tr key={`${entry.phase}-${entry.ruleId}`}>
                    <td>
                      <code>{entry.ruleId}</code>
                    </td>
                    <td>{entry.phase}</td>
                    <td>{entry.matched ? 'Yes' : 'No'}</td>
                    <td>{entry.subtotalBeforeMinor}</td>
                    <td>{entry.subtotalAfterMinor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
      </section>
    </div>
  );
}
