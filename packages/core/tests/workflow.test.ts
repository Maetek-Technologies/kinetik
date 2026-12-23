import { describe, expect, it } from 'vitest';
import {
  KinetikWorkflowError,
  canTransition,
  createCheckoutSession,
  getAvailableTransitions,
  safeValidateWorkflow,
  transitionSession,
  validateWorkflow,
} from '../src/index';
import {
  linearRetailWorkflow,
  metrorideCheckoutWorkflow,
  metrorideStandardProduct,
  sneakerProduct,
} from './fixtures/metroride';

const customer = { id: 'usr_cust_1', role: 'customer' as const };
const operator = { id: 'usr_drv_1', role: 'operator' as const };

describe('checkout workflow state machine', () => {
  it('executes linear retail flow (Cart -> Pay -> Receipt)', () => {
    expect(validateWorkflow(linearRetailWorkflow).id).toBe('wf_linear_retail');

    const init = createCheckoutSession(linearRetailWorkflow, {
      id: 'sess_retail_1',
      productId: sneakerProduct.id,
      timestamp: '2026-12-22T10:00:00Z',
    });
    expect(init.session.currentState).toBe('Cart');
    expect(init.session.status).toBe('active');

    const step1 = transitionSession(linearRetailWorkflow, init.session, {
      event: 'PROCEED_TO_PAY',
      actor: customer,
      timestamp: '2026-12-22T10:01:00Z',
    });
    expect(step1.session.currentState).toBe('Pay');

    const step2 = transitionSession(linearRetailWorkflow, step1.session, {
      event: 'SUBMIT_PAYMENT',
      actor: customer,
      payload: { paymentMethodId: 'pm_card_visa' },
      idempotencyKey: 'idem_pay_1',
      timestamp: '2026-12-22T10:02:00Z',
    });
    expect(step2.session.currentState).toBe('Receipt');
    expect(step2.session.status).toBe('completed');
    expect(step2.effectsToExecute.map((e) => e.type)).toEqual([
      'RESERVE_INVENTORY',
      'CAPTURE_PAYMENT',
    ]);
    expect(step2.session.history).toHaveLength(2);
  });

  it('executes the full 5-stage MetroRide flow with ordered effects', () => {
    expect(validateWorkflow(metrorideCheckoutWorkflow).id).toBe('wf_metroride_trip');

    let { session } = createCheckoutSession(metrorideCheckoutWorkflow, {
      id: 'sess_ride_1',
      productId: metrorideStandardProduct.id,
      quoteId: 'qt_123',
      timestamp: '2026-12-22T08:00:00Z',
    });
    expect(session.currentState).toBe('Quote');

    // Stage 1 -> 2: Quote -> PreAuthHold
    const s1 = transitionSession(metrorideCheckoutWorkflow, session, {
      event: 'AUTHORIZE_PAYMENT',
      actor: customer,
      payload: { paymentMethodId: 'pm_apple_pay' },
      idempotencyKey: 'idem_auth_1',
      timestamp: '2026-12-22T08:00:10Z',
    });
    expect(s1.session.currentState).toBe('PreAuthHold');
    // Transition effect comes before target onEnterEffect.
    expect(s1.effectsToExecute.map((e) => e.type)).toEqual([
      'CREATE_PAYMENT_HOLD',
      'EMIT_DISPATCH_EVENT',
    ]);
    session = s1.session;

    // Stage 2 -> 3: PreAuthHold -> DispatchMatch
    const s2 = transitionSession(metrorideCheckoutWorkflow, session, {
      event: 'OPERATOR_ASSIGNED',
      actor: operator,
      payload: { operatorId: 'drv_42' },
      timestamp: '2026-12-22T08:00:45Z',
    });
    expect(s2.session.currentState).toBe('DispatchMatch');
    expect(s2.session.context.operatorId).toBe('drv_42');
    expect(s2.effectsToExecute.map((e) => e.type)).toEqual(['SEND_NOTIFICATION']);
    session = s2.session;

    // Stage 3 -> 4: DispatchMatch -> InProgressMetering
    const s3 = transitionSession(metrorideCheckoutWorkflow, session, {
      event: 'TRIP_STARTED',
      actor: operator,
      timestamp: '2026-12-22T08:05:00Z',
    });
    expect(s3.session.currentState).toBe('InProgressMetering');
    session = s3.session;

    // Stage 4 -> 5: InProgressMetering -> FinalCaptureAndTip
    const s4 = transitionSession(metrorideCheckoutWorkflow, session, {
      event: 'TRIP_COMPLETED',
      actor: operator,
      payload: { actualDistanceMiles: 4.2, actualDurationMinutes: 13, tipMinor: 300 },
      timestamp: '2026-12-22T08:18:00Z',
    });
    expect(s4.session.currentState).toBe('FinalCaptureAndTip');
    expect(s4.session.status).toBe('completed');
    expect(s4.effectsToExecute.map((e) => e.type)).toEqual([
      'RECALCULATE_FINAL_QUOTE',
      'CAPTURE_PAYMENT',
    ]);
    expect(s4.session.history).toHaveLength(4);
  });

  it('supports cancellation from PreAuthHold and releases the payment hold', () => {
    const init = createCheckoutSession(metrorideCheckoutWorkflow, {
      id: 'sess_ride_cancel',
      productId: metrorideStandardProduct.id,
      timestamp: '2026-12-22T09:00:00Z',
    });
    const held = transitionSession(metrorideCheckoutWorkflow, init.session, {
      event: 'AUTHORIZE_PAYMENT',
      actor: customer,
      payload: { paymentMethodId: 'pm_card' },
      timestamp: '2026-12-22T09:00:10Z',
    });
    const cancelled = transitionSession(metrorideCheckoutWorkflow, held.session, {
      event: 'CANCEL',
      actor: customer,
      timestamp: '2026-12-22T09:00:30Z',
    });
    expect(cancelled.session.currentState).toBe('Cancelled');
    expect(cancelled.session.status).toBe('completed');
    expect(cancelled.effectsToExecute.map((e) => e.type)).toEqual(['RELEASE_PAYMENT_HOLD']);
  });

  it('blocks illegal jumps, terminal transitions, unauthorized actors, guard failures, and bad payloads', () => {
    const init = createCheckoutSession(metrorideCheckoutWorkflow, {
      id: 'sess_guards',
      productId: metrorideStandardProduct.id,
      timestamp: '2026-12-22T11:00:00Z',
    });

    // Illegal jump: Quote -> InProgressMetering
    expect(() =>
      transitionSession(metrorideCheckoutWorkflow, init.session, {
        event: 'TRIP_STARTED',
        actor: operator,
        timestamp: '2026-12-22T11:00:05Z',
      }),
    ).toThrow(KinetikWorkflowError);
    expect(
      canTransition(metrorideCheckoutWorkflow, init.session, {
        event: 'TRIP_STARTED',
        actor: operator,
      }),
    ).toMatchObject({ allowed: false, code: 'ILLEGAL_TRANSITION' });

    // Unauthorized actor: operator cannot AUTHORIZE_PAYMENT
    expect(
      canTransition(metrorideCheckoutWorkflow, init.session, {
        event: 'AUTHORIZE_PAYMENT',
        actor: operator,
        payload: { paymentMethodId: 'pm_1' },
      }),
    ).toMatchObject({ allowed: false, code: 'UNAUTHORIZED_ACTOR' });

    // Invalid payload: missing paymentMethodId
    expect(
      canTransition(metrorideCheckoutWorkflow, init.session, {
        event: 'AUTHORIZE_PAYMENT',
        actor: customer,
        payload: {},
      }),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION_PAYLOAD' });

    // Guard failure: TRIP_STARTED without operatorId in session.context
    const dispatchNoOperator = {
      ...init.session,
      currentState: 'DispatchMatch',
      context: {},
    };
    expect(
      canTransition(metrorideCheckoutWorkflow, dispatchNoOperator, {
        event: 'TRIP_STARTED',
        actor: operator,
      }),
    ).toMatchObject({ allowed: false, code: 'GUARD_FAILED' });

    // Terminal state transition blocked
    const finished = {
      ...init.session,
      currentState: 'FinalCaptureAndTip',
      status: 'completed' as const,
    };
    expect(
      canTransition(metrorideCheckoutWorkflow, finished, {
        event: 'CANCEL',
        actor: customer,
      }),
    ).toMatchObject({ allowed: false, code: 'TRANSITION_FROM_TERMINAL_STATE' });
  });

  it('replays duplicate idempotency keys without re-emitting effects', () => {
    const init = createCheckoutSession(metrorideCheckoutWorkflow, {
      id: 'sess_idem',
      productId: metrorideStandardProduct.id,
      timestamp: '2026-12-22T12:00:00Z',
    });

    const first = transitionSession(metrorideCheckoutWorkflow, init.session, {
      event: 'AUTHORIZE_PAYMENT',
      actor: customer,
      payload: { paymentMethodId: 'pm_123' },
      idempotencyKey: 'idem_xyz',
      timestamp: '2026-12-22T12:00:05Z',
    });
    expect(first.replayed).toBe(false);
    expect(first.effectsToExecute).toHaveLength(2);

    const retry = transitionSession(metrorideCheckoutWorkflow, first.session, {
      event: 'AUTHORIZE_PAYMENT',
      actor: customer,
      payload: { paymentMethodId: 'pm_123' },
      idempotencyKey: 'idem_xyz',
      timestamp: '2026-12-22T12:00:15Z',
    });
    expect(retry.replayed).toBe(true);
    expect(retry.effectsToExecute).toEqual([]);
    expect(retry.session).toBe(first.session);
  });

  it('returns available transitions filtered by actor role', () => {
    const init = createCheckoutSession(metrorideCheckoutWorkflow, {
      id: 'sess_avail',
      productId: metrorideStandardProduct.id,
      timestamp: '2026-12-22T12:00:00Z',
    });
    const custEvents = getAvailableTransitions(
      metrorideCheckoutWorkflow,
      init.session,
      customer,
    ).map((t) => t.event);
    const opEvents = getAvailableTransitions(metrorideCheckoutWorkflow, init.session, operator).map(
      (t) => t.event,
    );
    expect(custEvents).toEqual(['AUTHORIZE_PAYMENT', 'CANCEL']);
    expect(opEvents).toEqual([]);
  });

  it('rejects malformed workflow graphs (missing initial, dangling target, orphan, terminal edge, inescapable loop)', () => {
    const missingInitial = safeValidateWorkflow({
      ...linearRetailWorkflow,
      initialState: 'NonExistent',
    });
    expect(missingInitial.success).toBe(false);

    const danglingTarget = safeValidateWorkflow({
      id: 'wf_dangling',
      tenantId: 'tnt',
      name: 'Dangling',
      initialState: 'Start',
      states: {
        Start: {
          id: 'Start',
          label: 'Start',
          uiStepSchema: { stepType: 'collect_inputs' },
          transitions: [{ event: 'GO', target: 'Ghost', allowedActors: ['customer'] }],
        },
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [],
        },
      },
    });
    expect(danglingTarget.success).toBe(false);

    const terminalWithOutgoing = safeValidateWorkflow({
      id: 'wf_bad_term',
      tenantId: 'tnt',
      name: 'Bad Terminal',
      initialState: 'Done',
      states: {
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [{ event: 'RESTART', target: 'Done', allowedActors: ['system'] }],
        },
      },
    });
    expect(terminalWithOutgoing.success).toBe(false);

    const inescapableLoop = safeValidateWorkflow({
      id: 'wf_loop',
      tenantId: 'tnt',
      name: 'Loop',
      initialState: 'Start',
      states: {
        Start: {
          id: 'Start',
          label: 'Start',
          uiStepSchema: { stepType: 'collect_inputs' },
          transitions: [
            { event: 'FINISH', target: 'Done', allowedActors: ['customer'] },
            { event: 'TRAP', target: 'LoopA', allowedActors: ['customer'] },
          ],
        },
        LoopA: {
          id: 'LoopA',
          label: 'Loop A',
          uiStepSchema: { stepType: 'custom' },
          transitions: [{ event: 'NEXT', target: 'LoopB', allowedActors: ['system'] }],
        },
        LoopB: {
          id: 'LoopB',
          label: 'Loop B',
          uiStepSchema: { stepType: 'custom' },
          transitions: [{ event: 'BACK', target: 'LoopA', allowedActors: ['system'] }],
        },
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [],
        },
      },
    });
    expect(inescapableLoop.success).toBe(false);

    const orphanState = safeValidateWorkflow({
      id: 'wf_orphan',
      tenantId: 'tnt',
      name: 'Orphan',
      initialState: 'Start',
      states: {
        Start: {
          id: 'Start',
          label: 'Start',
          uiStepSchema: { stepType: 'collect_inputs' },
          transitions: [{ event: 'FINISH', target: 'Done', allowedActors: ['customer'] }],
        },
        Orphan: {
          id: 'Orphan',
          label: 'Orphan',
          uiStepSchema: { stepType: 'custom' },
          transitions: [{ event: 'FINISH', target: 'Done', allowedActors: ['system'] }],
        },
        Done: {
          id: 'Done',
          label: 'Done',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
          transitions: [],
        },
      },
    });
    expect(orphanState.success).toBe(false);
  });
});
