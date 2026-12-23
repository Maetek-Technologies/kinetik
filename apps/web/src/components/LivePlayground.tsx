import { evaluatePricing } from '@maetek/kinetik-core';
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

export function LivePlayground() {
  const [tier, setTier] = useState<'standard' | 'xl'>('standard');
  const [hourOfDay, setHourOfDay] = useState(14);
  const [distanceMiles, setDistanceMiles] = useState(4);
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [inGeofence, setInGeofence] = useState(true);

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
        metrorideRuleSet,
      ),
    [product, tier, hourOfDay, distanceMiles, durationMinutes, inGeofence],
  );

  return (
    <section className="playground" data-testid="live-playground">
      <div className="panel">
        <h2>Interactive Pricing Sandbox</h2>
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
      </div>

      <div className="panel">
        <QuoteReceiptCard
          breakdown={quote.eligible ? quote : null}
          rejections={quote.rejections}
          title="Live Itemized Quote"
        />
      </div>
    </section>
  );
}
