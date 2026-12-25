import { useState } from 'react';

interface LifecycleStage {
  id: string;
  step: number;
  label: string;
  state: string;
  actor: string;
  effects: string[];
  summary: string;
  requestLabel: string;
  requestJson: string;
  snapshotLabel: string;
  snapshotJson: string;
}

const LIFECYCLE_STAGES: LifecycleStage[] = [
  {
    id: 'quote',
    step: 1,
    label: 'Quote',
    state: 'Quote',
    actor: 'customer',
    effects: ['evaluatePricing (pure, version-pinned)'],
    summary:
      'A rider requests a 4 mi / 12 min peak-hour Standard trip. Kinetik evaluates eligibility, base rate, 1.35x surge, fees, and taxes in integer cents and pins the quote to ruleset v1.',
    requestLabel: 'POST /v1/quotes',
    requestJson: JSON.stringify(
      {
        productSlug: 'metroride-standard',
        inputs: {
          origin: { lat: 37.7749, lng: -122.4194 },
          destination: { lat: 37.7897, lng: -122.4014 },
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
      },
      null,
      2,
    ),
    snapshotLabel: 'Quote Response (pinned ruleset v1)',
    snapshotJson: JSON.stringify(
      {
        id: 'qt_8f1c2a',
        ruleSetVersion: 1,
        currency: 'USD',
        subtotalMinor: 1984,
        totalMinor: 2368,
        summary: '$23.68 quoted (Base $3.50 + Dist $7.00 + Time $4.20 × 1.35 + Fees $3.84)',
      },
      null,
      2,
    ),
  },
  {
    id: 'hold',
    step: 2,
    label: 'Payment Hold',
    state: 'PreAuthHold',
    actor: 'customer',
    effects: ['CREATE_PAYMENT_HOLD (holdBufferPercent: 20)', 'EMIT_DISPATCH_EVENT'],
    summary:
      'Before matching a driver, Kinetik holds the quote plus a 20% temporary buffer ($28.42) so route variations capture within the buffer, and arms a 300s declarative PreAuthHold timeout so unclaimed holds release automatically.',
    requestLabel: 'POST /v1/checkout/sessions/sess_42/events',
    requestJson: JSON.stringify(
      {
        event: 'AUTHORIZE_PAYMENT',
        payload: { paymentMethodId: 'pm_card_visa' },
      },
      null,
      2,
    ),
    snapshotLabel: 'Session Context Snapshot',
    snapshotJson: JSON.stringify(
      {
        currentState: 'PreAuthHold',
        status: 'active',
        revision: 2,
        stateTimeoutAt: '2026-12-22T18:05:00.000Z',
        context: {
          quotedTotalMinor: 2368,
          authorizedAmountMinor: 2842,
          paymentStatus: 'authorized',
          paymentIntentId: 'pi_3Qx...',
        },
      },
      null,
      2,
    ),
  },
  {
    id: 'dispatch',
    step: 3,
    label: 'Driver Matched',
    state: 'DispatchMatch',
    actor: 'operator',
    effects: ['ASSIGN_OPERATOR', 'SEND_NOTIFICATION (driver_matched)'],
    summary:
      'An authenticated driver self-claims the ride via ASSIGN_OPERATOR (or central dispatch assigns one as system/admin). CAS locks the session to operatorId: drv_42 under default assigned_only isolation while the $28.42 hold stays authorized.',
    requestLabel: 'POST /v1/checkout/sessions/sess_42/events',
    requestJson: JSON.stringify(
      {
        event: 'OPERATOR_ASSIGNED',
      },
      null,
      2,
    ),
    snapshotLabel: 'Session Context Snapshot',
    snapshotJson: JSON.stringify(
      {
        currentState: 'DispatchMatch',
        status: 'active',
        operatorId: 'drv_42',
        revision: 3,
        context: {
          operatorId: 'drv_42',
          authorizedAmountMinor: 2842,
          paymentStatus: 'authorized',
        },
      },
      null,
      2,
    ),
  },
  {
    id: 'metering',
    step: 4,
    label: 'Trip Runs Long',
    state: 'InProgressMetering',
    actor: 'operator',
    effects: ['guard: actor.id == session.operatorId (valueFromFact)'],
    summary:
      'The trip takes a detour: 6 mi and 18 min instead of the quoted 4 mi and 12 min. Customers cannot submit metered distances, and valueFromFact guards ensure only the assigned driver (drv_42) or system can start and complete the ride.',
    requestLabel: 'POST /v1/checkout/sessions/sess_42/events',
    requestJson: JSON.stringify(
      {
        event: 'TRIP_STARTED',
      },
      null,
      2,
    ),
    snapshotLabel: 'In-Progress Telemetry & Meter',
    snapshotJson: JSON.stringify(
      {
        currentState: 'InProgressMetering',
        status: 'active',
        operatorId: 'drv_42',
        revision: 4,
        meteredSoFar: {
          distanceMiles: 6,
          durationMinutes: 18,
          quotedDistanceMiles: 4,
          quotedDurationMinutes: 12,
        },
      },
      null,
      2,
    ),
  },
  {
    id: 'capture',
    step: 5,
    label: 'Final Capture',
    state: 'FinalCaptureAndTip',
    actor: 'operator',
    effects: ['RECALCULATE_FINAL_QUOTE', 'CAPTURE_PAYMENT', 'COLLECT_PAYMENT_SHORTFALL'],
    summary:
      'Kinetik recalculates the fare using pinned ruleset v1 ($31.84) plus a $3.00 tip ($34.84 total). Because $34.84 exceeds the $28.42 hold, CAPTURE_PAYMENT captures $28.42 on the hold and COLLECT_PAYMENT_SHORTFALL collects the $6.42 difference in a multi-intent ledger.',
    requestLabel: 'POST /v1/checkout/sessions/sess_42/events',
    requestJson: JSON.stringify(
      {
        event: 'TRIP_COMPLETED',
        payload: {
          actualDistanceMiles: 6,
          actualDurationMinutes: 18,
          tipMinor: 300,
        },
      },
      null,
      2,
    ),
    snapshotLabel: 'Final Session Context (multi-intent ledger)',
    snapshotJson: JSON.stringify(
      {
        currentState: 'FinalCaptureAndTip',
        status: 'completed',
        revision: 6,
        context: {
          quotedTotalMinor: 2368,
          authorizedAmountMinor: 2842,
          finalTotalMinor: 3184,
          tipMinor: 300,
          finalChargeMinor: 3484,
          capturedAmountMinor: 3484,
          paymentShortfallMinor: 0,
          paymentStatus: 'captured',
        },
      },
      null,
      2,
    ),
  },
];

export function RideLifecycleWalkthrough() {
  const [activeIndex, setActiveIndex] = useState(0);
  const stage = LIFECYCLE_STAGES[activeIndex] ?? LIFECYCLE_STAGES[0];
  if (!stage) {
    return null;
  }

  return (
    <section
      className="section-block"
      data-testid="ride-lifecycle-walkthrough"
      aria-labelledby="lifecycle-heading"
    >
      <div className="section-head">
        <span className="tag">One Trip End to End</span>
        <h2 id="lifecycle-heading">Follow One Ride Through the System</h2>
        <p className="muted">
          Click any stage to inspect the exact HTTP event, allowed role, side effects, and state
          snapshot behind a ride whose final charge differs from its initial quote.
        </p>
      </div>

      <div className="step-strip" role="tablist" aria-label="Ride lifecycle stages">
        {LIFECYCLE_STAGES.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={idx === activeIndex}
            className={idx === activeIndex ? 'active step-btn' : 'step-btn'}
            onClick={() => setActiveIndex(idx)}
          >
            <span className="step-num">{item.step}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      <div className="panel walkthrough-card" data-testid={`lifecycle-stage-${stage.id}`}>
        <div className="walkthrough-meta">
          <div>
            <span className="meta-label">State</span>
            <code className="pill">{stage.state}</code>
          </div>
          <div>
            <span className="meta-label">Allowed Actor</span>
            <code className="pill">{stage.actor}</code>
          </div>
          <div>
            <span className="meta-label">Effects Executed</span>
            <div className="effects-row">
              {stage.effects.map((effect) => (
                <code className="pill pill-accent" key={effect}>
                  {effect}
                </code>
              ))}
            </div>
          </div>
        </div>

        <p className="walkthrough-summary">{stage.summary}</p>

        <div className="json-grid">
          <div className="json-pane">
            <div className="json-label">{stage.requestLabel}</div>
            <pre>
              <code>{stage.requestJson}</code>
            </pre>
          </div>
          <div className="json-pane">
            <div className="json-label">{stage.snapshotLabel}</div>
            <pre>
              <code>{stage.snapshotJson}</code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
