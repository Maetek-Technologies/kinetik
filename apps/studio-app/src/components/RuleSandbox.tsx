import { type Product, type RuleSet, evaluatePricing } from '@maetek/kinetik-core';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
} from '@maetek/kinetik-example-rideshare';
import { QuoteReceiptCard } from '@maetek/kinetik-ui';
import { useMemo, useState } from 'react';

const OUTSIDE_GEOFENCE = { lat: 37.6213, lng: -122.379 };

export interface RuleSandboxProps {
  product: Product;
  ruleSet: RuleSet;
  onChange: (next: RuleSet) => void;
}

export function RuleSandbox({ product, ruleSet, onChange }: RuleSandboxProps) {
  const [vehicleTier, setVehicleTier] = useState<'standard' | 'xl'>('standard');
  const [hourOfDay, setHourOfDay] = useState(14);
  const [distanceMiles, setDistanceMiles] = useState(4);
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [passengerCount, setPassengerCount] = useState(2);
  const [inGeofence, setInGeofence] = useState(true);

  const quoteResult = useMemo(() => {
    try {
      const result = evaluatePricing(
        product,
        {
          quantity: 1,
          inputs: {
            origin: inGeofence ? DOWNTOWN_PICKUP : OUTSIDE_GEOFENCE,
            destination: DOWNTOWN_DROPOFF,
            vehicleTier,
            passengerCount,
          },
          metrics: { distanceMiles, durationMinutes },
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
    vehicleTier,
    hourOfDay,
    distanceMiles,
    durationMinutes,
    passengerCount,
    inGeofence,
  ]);

  const toggleRule = (ruleId: string) => {
    onChange({
      ...ruleSet,
      rules: ruleSet.rules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    });
  };

  const updateSurgeFactor = (factor: number) => {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    onChange({
      ...ruleSet,
      rules: ruleSet.rules.map((r) => {
        if (r.id !== 'mod_peak_surge') {
          return r;
        }
        return {
          ...r,
          actions: r.actions.map((action) =>
            action.type === 'multiply_subtotal'
              ? { ...action, factor, label: `Peak-hour surge (${factor}x)` }
              : action,
          ),
        };
      }),
    });
  };

  const surgeRule = ruleSet.rules.find((r) => r.id === 'mod_peak_surge');
  const currentSurge =
    surgeRule?.actions.find((a) => a.type === 'multiply_subtotal')?.factor ?? 1.35;

  return (
    <div className="split-grid" data-testid="rule-sandbox">
      <section className="panel">
        <h2>Scenario Inputs</h2>
        <div className="field-grid">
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
        </div>

        <h3>Rules ({ruleSet.rules.length})</h3>
        <label className="field-inline">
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
        <ul className="item-list">
          {ruleSet.rules.map((rule) => (
            <li key={rule.id}>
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
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>Local Quote Evaluation (@maetek/kinetik-core)</h2>
        {quoteResult.error ? <p role="alert">{quoteResult.error}</p> : null}
        <QuoteReceiptCard
          breakdown={quoteResult.result?.eligible ? quoteResult.result : null}
          rejections={quoteResult.result?.rejections ?? []}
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
