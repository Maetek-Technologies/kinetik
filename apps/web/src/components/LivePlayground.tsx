import { type RuleSet, RuleSetSchema, evaluatePricing } from '@maetek/kinetik-core';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
  metrorideRuleSet,
  metrorideStandardProduct,
  metrorideXlProduct,
} from '@maetek/kinetik-example-rideshare';
import { QuoteReceiptCard } from '@maetek/kinetik-ui';
import { useMemo, useState } from 'react';

const OUTSIDE_GEOFENCE = { lat: 37.6213, lng: -122.379 };

function cloneRuleSet(source: RuleSet): RuleSet {
  return JSON.parse(JSON.stringify(source)) as RuleSet;
}

function formatCents(minor: number): string {
  return (minor / 100).toFixed(2);
}

function buildRuleSet(options: {
  surgeEnabled: boolean;
  surgeFactor: number;
  geofenceEnabled: boolean;
  feesEnabled: boolean;
  standardBaseMinor: number;
  xlBaseMinor: number;
  bookingFeeMinor: number;
}): RuleSet {
  const next = cloneRuleSet(metrorideRuleSet);
  for (const rule of next.rules) {
    if (rule.id === 'elig_pickup_geofence' || rule.id === 'elig_dropoff_geofence') {
      rule.enabled = options.geofenceEnabled;
    } else if (rule.id === 'mod_peak_surge') {
      rule.enabled = options.surgeEnabled;
      const action = rule.actions[0];
      if (action?.type === 'multiply_subtotal') {
        action.factor = options.surgeFactor;
        action.label = `Peak-hour surge (${options.surgeFactor.toFixed(2)}x)`;
      }
    } else if (rule.id === 'base_standard') {
      const action = rule.actions[0];
      if (action?.type === 'add_fixed') {
        action.amountMinor = options.standardBaseMinor;
      }
    } else if (rule.id === 'base_xl') {
      const action = rule.actions[0];
      if (action?.type === 'add_fixed') {
        action.amountMinor = options.xlBaseMinor;
      }
    } else if (rule.id === 'fee_booking') {
      rule.enabled = options.feesEnabled;
      const action = rule.actions[0];
      if (action?.type === 'add_fixed') {
        action.amountMinor = options.bookingFeeMinor;
      }
    } else if (rule.id === 'tax_transit') {
      rule.enabled = options.feesEnabled;
    }
  }
  return next;
}

export function LivePlayground() {
  const [tier, setTier] = useState<'standard' | 'xl'>('standard');
  const [hourOfDay, setHourOfDay] = useState(14);
  const [distanceMiles, setDistanceMiles] = useState(4);
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [inGeofence, setInGeofence] = useState(true);

  const [surgeEnabled, setSurgeEnabled] = useState(true);
  const [surgeFactor, setSurgeFactor] = useState(1.35);
  const [geofenceEnabled, setGeofenceEnabled] = useState(true);
  const [feesEnabled, setFeesEnabled] = useState(true);
  const [standardBaseMinor, setStandardBaseMinor] = useState(350);
  const [xlBaseMinor, setXlBaseMinor] = useState(550);
  const [bookingFeeMinor, setBookingFeeMinor] = useState(225);

  const [showJson, setShowJson] = useState(false);
  const [customJson, setCustomJson] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [customRuleSet, setCustomRuleSet] = useState<RuleSet | null>(null);

  const derivedRuleSet = useMemo(
    () =>
      buildRuleSet({
        surgeEnabled,
        surgeFactor,
        geofenceEnabled,
        feesEnabled,
        standardBaseMinor,
        xlBaseMinor,
        bookingFeeMinor,
      }),
    [
      surgeEnabled,
      surgeFactor,
      geofenceEnabled,
      feesEnabled,
      standardBaseMinor,
      xlBaseMinor,
      bookingFeeMinor,
    ],
  );

  const activeRuleSet = customRuleSet ?? derivedRuleSet;
  const displayedJson = customJson ?? JSON.stringify(activeRuleSet, null, 2);

  const product = tier === 'xl' ? metrorideXlProduct : metrorideStandardProduct;

  const quote = useMemo(
    () =>
      evaluatePricing(
        product,
        {
          quantity: 1,
          inputs: {
            origin: inGeofence ? DOWNTOWN_PICKUP : OUTSIDE_GEOFENCE,
            destination: DOWNTOWN_DROPOFF,
            vehicleTier: tier,
            passengerCount: tier === 'xl' ? 5 : 2,
          },
          metrics: { distanceMiles, durationMinutes },
        },
        {
          timestamp: '2026-12-22T12:00:00Z',
          hourOfDay,
          geofences: { downtown: METRORIDE_GEOFENCE },
        },
        activeRuleSet,
      ),
    [product, tier, hourOfDay, distanceMiles, durationMinutes, inGeofence, activeRuleSet],
  );

  const clearCustomJson = () => {
    setCustomJson(null);
    setCustomRuleSet(null);
    setJsonError(null);
  };

  const handleJsonChange = (raw: string) => {
    setCustomJson(raw);
    try {
      const parsed = JSON.parse(raw) as unknown;
      const result = RuleSetSchema.safeParse(parsed);
      if (!result.success) {
        const first = result.error.issues[0];
        setJsonError(
          `${first?.path.join('.') || 'ruleset'}: ${first?.message ?? 'Invalid schema'}`,
        );
        return;
      }
      setJsonError(null);
      setCustomRuleSet(result.data);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleResetRules = () => {
    setSurgeEnabled(true);
    setSurgeFactor(1.35);
    setGeofenceEnabled(true);
    setFeesEnabled(true);
    setStandardBaseMinor(350);
    setXlBaseMinor(550);
    setBookingFeeMinor(225);
    clearCustomJson();
  };

  const activeBaseMinor = tier === 'xl' ? xlBaseMinor : standardBaseMinor;

  return (
    <section className="playground-layout" data-testid="live-playground">
      <div className="playground">
        <div className="panel">
          <div className="rules-header">
            <h2 style={{ margin: 0 }}>Interactive Pricing Sandbox</h2>
            <a
              className="studio-jump-link"
              href="https://studio.kinetik.build/?template=rideshare"
              target="_blank"
              rel="noreferrer"
            >
              Open in Studio ↗
            </a>
          </div>
          <p className="muted">
            Running <code>@maetek/kinetik-core</code>&apos;s pure <code>evaluatePricing()</code>{' '}
            directly in your browser — zero server round-trips.
          </p>
          <div className="controls">
            <label>
              Vehicle Tier
              <select
                aria-label="Playground Vehicle Tier"
                value={tier}
                onChange={(e) => setTier(e.target.value as 'standard' | 'xl')}
              >
                <option value="standard">MetroRide Standard</option>
                <option value="xl">MetroRide XL</option>
              </select>
            </label>
            <label>
              Hour of Day (0–23)
              <input
                type="number"
                aria-label="Playground Hour"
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
                aria-label="Playground Distance"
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
                aria-label="Playground Duration"
                min={0}
                step="1"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={inGeofence}
                onChange={(e) => setInGeofence(e.target.checked)}
              />
              Pickup Inside Service Geofence
            </label>
          </div>

          <hr className="panel-divider" />

          <div className="rules-header">
            <h3>Editable Rules</h3>
            <button type="button" onClick={handleResetRules}>
              Reset Rules
            </button>
          </div>
          <div className="controls">
            <label className="check">
              <input
                type="checkbox"
                checked={surgeEnabled}
                onChange={(e) => {
                  clearCustomJson();
                  setSurgeEnabled(e.target.checked);
                }}
              />
              Peak-Hour Surge (hours 7–9, 17–19)
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={geofenceEnabled}
                onChange={(e) => {
                  clearCustomJson();
                  setGeofenceEnabled(e.target.checked);
                }}
              />
              Service Geofence Check
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={feesEnabled}
                onChange={(e) => {
                  clearCustomJson();
                  setFeesEnabled(e.target.checked);
                }}
              />
              Fees &amp; Taxes
            </label>
            <label>
              Surge Multiplier
              <input
                type="number"
                aria-label="Playground Surge Multiplier"
                min={1}
                max={5}
                step="0.05"
                value={surgeFactor}
                onChange={(e) => {
                  clearCustomJson();
                  const val = Number(e.target.value);
                  if (Number.isFinite(val) && val >= 0) {
                    setSurgeFactor(val);
                  }
                }}
              />
            </label>
            <label>
              Base Fare ($)
              <input
                type="number"
                aria-label="Playground Base Fare"
                min={0}
                step="0.25"
                value={formatCents(activeBaseMinor)}
                onChange={(e) => {
                  clearCustomJson();
                  const cents = Math.max(0, Math.round(Number(e.target.value) * 100));
                  if (Number.isFinite(cents)) {
                    if (tier === 'xl') {
                      setXlBaseMinor(cents);
                    } else {
                      setStandardBaseMinor(cents);
                    }
                  }
                }}
              />
            </label>
            <label>
              Booking Fee ($)
              <input
                type="number"
                aria-label="Playground Booking Fee"
                min={0}
                step="0.25"
                value={formatCents(bookingFeeMinor)}
                onChange={(e) => {
                  clearCustomJson();
                  const cents = Math.max(0, Math.round(Number(e.target.value) * 100));
                  if (Number.isFinite(cents)) {
                    setBookingFeeMinor(cents);
                  }
                }}
              />
            </label>
          </div>

          <div className="json-toggle-row">
            <button type="button" onClick={() => setShowJson((prev) => !prev)}>
              {showJson ? 'Hide RuleSet JSON' : 'Inspect / Edit RuleSet JSON'}
            </button>
          </div>
          {showJson ? (
            <div className="json-editor-wrap">
              <textarea
                aria-label="RuleSet JSON"
                className="json-textarea"
                rows={12}
                value={displayedJson}
                onChange={(e) => handleJsonChange(e.target.value)}
              />
              {jsonError ? (
                <p role="alert" className="json-error">
                  {jsonError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="playground-output">
          <div className="panel">
            <QuoteReceiptCard
              breakdown={quote.eligible ? quote : null}
              rejections={quote.rejections}
              title="Live Itemized Quote"
            />
          </div>

          <div className="panel" data-testid="rule-trace-panel">
            <h3>Rule Evaluation Trace</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Every rule evaluated across{' '}
              <code>eligibility → base_rate → modifiers → fees_and_taxes</code>.
            </p>
            <ul className="trace-list">
              {quote.trace.map((entry) => {
                const deltaMinor = entry.subtotalAfterMinor - entry.subtotalBeforeMinor;
                const detail =
                  entry.rejections.length > 0
                    ? `Rejected: ${entry.rejections.map((r) => r.message).join('; ')}`
                    : entry.lineItemsAdded.length > 0
                      ? entry.lineItemsAdded
                          .map(
                            (li) =>
                              `${li.label} (${li.amountMinor >= 0 ? '+' : ''}$${formatCents(li.amountMinor)})`,
                          )
                          .join(' · ')
                      : entry.matched
                        ? deltaMinor !== 0
                          ? `Delta: ${deltaMinor >= 0 ? '+' : ''}$${formatCents(deltaMinor)}`
                          : 'Matched (no price change)'
                        : 'Conditions not met';
                return (
                  <li
                    key={entry.ruleId}
                    className={
                      entry.matched ? 'trace-item trace-matched' : 'trace-item trace-skipped'
                    }
                  >
                    <div className="trace-head">
                      <span className="pill">{entry.phase}</span>
                      <strong>{entry.ruleName}</strong>
                      <span
                        className={entry.matched ? 'trace-badge matched' : 'trace-badge skipped'}
                      >
                        {entry.matched ? 'matched' : 'skipped'}
                      </span>
                    </div>
                    <p className="trace-detail muted">{detail}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
