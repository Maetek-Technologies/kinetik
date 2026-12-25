import { useState } from 'react';

type DemoPhase = 'idle' | 'indeterminate' | 'committed';

interface DemoState {
  phase: DemoPhase;
  revision: number;
  pendingJournal: string;
  idempotencyKey: string;
  stripeCharges: number;
  httpStatus: string;
  log: string[];
}

const INITIAL_DEMO: DemoState = {
  phase: 'idle',
  revision: 4,
  pendingJournal: 'none',
  idempotencyKey: '—',
  stripeCharges: 0,
  httpStatus: 'Ready',
  log: ['Session sess_42 is active in InProgressMetering (hold: $28.42 authorized).'],
};

export function PaymentSafetyDemo() {
  const [state, setState] = useState<DemoState>(INITIAL_DEMO);

  const handleSimulateTimeout = () => {
    setState({
      phase: 'indeterminate',
      revision: 5,
      pendingJournal: 'sess_42:5 (CAPTURE_PAYMENT)',
      idempotencyKey: 'sess_42:5:a1:CAPTURE_PAYMENT:1',
      stripeCharges: 1,
      httpStatus: '503 PAYMENT_INDETERMINATE',
      log: [
        '1. CAS claim succeeded (revision 4 → 5) and journaled pendingTransition.',
        '2. RECALCULATE_FINAL_QUOTE completed ($34.84) and saved to journal outcome.',
        '3. Stripe captured $34.84 using key sess_42:5:a1:CAPTURE_PAYMENT:1 — but the HTTP response dropped.',
        '4. Server records lastFailure: "indeterminate" and returns 503. Unrelated events now return 409.',
      ],
    });
  };

  const handleRetryResume = () => {
    if (state.phase !== 'indeterminate') {
      return;
    }
    setState({
      phase: 'committed',
      revision: 6,
      pendingJournal: 'cleared',
      idempotencyKey: 'sess_42:5:a1:CAPTURE_PAYMENT:1',
      stripeCharges: 1,
      httpStatus: '200 OK (resumed)',
      log: [
        ...state.log,
        '5. Client retry or Stripe webhook resumes pendingTransition with the exact same key.',
        '6. Stripe replays the original $34.84 capture (no second charge).',
        '7. CAS commit (revision 5 → 6) moves session to FinalCaptureAndTip and clears the journal.',
      ],
    });
  };

  const handleReset = () => {
    setState(INITIAL_DEMO);
  };

  return (
    <section
      className="section-block"
      data-testid="payment-safety-demo"
      aria-labelledby="safety-heading"
    >
      <div className="section-head">
        <span className="tag">Transition Runner</span>
        <h2 id="safety-heading">See What Happens When Capture Times Out</h2>
        <p className="muted">
          Most payment bugs happen when a provider succeeds right as your network drops. Try
          triggering a timeout below, then retry or resume to watch how Kinetik avoids duplicate
          charges.
        </p>
      </div>

      <div className="panel safety-card">
        <div className="safety-actions">
          <button
            type="button"
            className="primary"
            disabled={state.phase !== 'idle'}
            onClick={handleSimulateTimeout}
          >
            Run Capture (Simulate Timeout)
          </button>
          <button
            type="button"
            disabled={state.phase !== 'indeterminate'}
            onClick={handleRetryResume}
          >
            Retry / Resume via Webhook
          </button>
          <button type="button" onClick={handleReset}>
            Reset
          </button>
        </div>

        <div className="safety-metrics">
          <div className="metric-box">
            <span className="meta-label">Session Revision</span>
            <strong data-testid="safety-revision">{state.revision}</strong>
          </div>
          <div className="metric-box">
            <span className="meta-label">Pending Journal</span>
            <code data-testid="safety-journal">{state.pendingJournal}</code>
          </div>
          <div className="metric-box">
            <span className="meta-label">Derived Idempotency Key</span>
            <code data-testid="safety-key">{state.idempotencyKey}</code>
          </div>
          <div className="metric-box">
            <span className="meta-label">Stripe Charges Created</span>
            <strong data-testid="safety-charges">{state.stripeCharges}</strong>
          </div>
        </div>

        <div
          className={`safety-status safety-${state.phase}`}
          data-testid="safety-status"
          aria-live="polite"
        >
          Status: <code>{state.httpStatus}</code>
        </div>

        <ol className="safety-log">
          {state.log.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ol>

        <p className="muted safety-note">
          <strong>Important limit:</strong> Interrupted transitions resume via client retry, Stripe
          webhooks, <code>kinetik.sweep()</code> / <code>POST /v1/admin/sweep</code>, or the opt-in{' '}
          <code>startSweeper()</code> timer. Because Stripe may expire stored idempotency keys after
          24 hours, transitions older than <code>maxAutoResumeAgeHours</code> (default 20 hours) are
          flagged for manual reconciliation rather than auto-resumed. Timed-out 3-D Secure shortfall
          challenges (default 900 seconds when <code>onFailure: &apos;record_shortfall&apos;</code>)
          are cancelled under a CAS lease before verifying provider status.
        </p>
      </div>
    </section>
  );
}
