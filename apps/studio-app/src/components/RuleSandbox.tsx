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
import { useEffect, useMemo, useState } from 'react';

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

export function RuleSandbox({ product, ruleSet, onChange }: RuleSandboxProps) {
  const isMetroRide = product.slug.startsWith('metroride-');

  const [vehicleTier, setVehicleTier] = useState<'standard' | 'xl'>('standard');
  const [hourOfDay, setHourOfDay] = useState(14);
  const [distanceMiles, setDistanceMiles] = useState(4);
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [passengerCount, setPassengerCount] = useState(2);
  const [inGeofence, setInGeofence] = useState(true);

  const [genericInputs, setGenericInputs] = useState<Record<string, unknown>>(() =>
    buildGenericDefaults(product),
  );
  const [rentalHours, setRentalHours] = useState(2);
  const [quantity, setQuantity] = useState(1);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);

  useEffect(() => {
    setGenericInputs(buildGenericDefaults(product));
    setEditingRuleId(null);
  }, [product]);

  const quoteResult = useMemo(() => {
    try {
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
        },
        {
          timestamp: '2026-12-22T12:00:00Z',
          hourOfDay,
          geofences: { downtown: METRORIDE_GEOFENCE },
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
                <select
                  value={vehicleTier}
                  onChange={(e) => setVehicleTier(e.target.value as 'standard' | 'xl')}
                >
                  <option value="standard">standard</option>
                  <option value="xl">xl</option>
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
                if (prop.enum && prop.enum.length > 0) {
                  return (
                    <label key={key}>
                      {prop.title ?? key}
                      <select
                        value={String(genericInputs[key] ?? prop.enum[0])}
                        onChange={(e) =>
                          setGenericInputs((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                      >
                        {prop.enum.map((opt) => (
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
