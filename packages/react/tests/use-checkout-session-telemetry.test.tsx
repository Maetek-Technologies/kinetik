import type {
  DispatchEventResponse,
  GetSessionResponse,
  KinetikClient,
  StreamSessionOptions,
} from '@maetek/kinetik-client';
import type {
  CheckoutSession,
  KinetikStreamEvent,
  KinetikStreamEventType,
} from '@maetek/kinetik-core';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KinetikProvider, useCheckoutSession } from '../src/index';

afterEach(() => {
  cleanup();
});

const SESSION_ID = 'sess_1';
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 27, 8, 0, seconds)).toISOString();

interface SessionFacts {
  revision: number;
  operatorId?: string;
  /** Time of the last transition. */
  transitionedAt?: number;
  telemetry?: { actorId: string; actorRole?: string; at: number };
}

function telemetryData(actorId: string, actorRole = 'operator') {
  return { coordinates: { lat: 37.1, lng: -122.1 }, actorId, actorRole };
}

function sessionOf({ revision, operatorId, transitionedAt = 0, telemetry }: SessionFacts) {
  return {
    id: SESSION_ID,
    tenantId: 'tnt',
    revision,
    currentState: 'Riding',
    status: 'active',
    ...(operatorId ? { operatorId } : {}),
    context: operatorId ? { operatorId } : {},
    history: [{ event: 'ANY', timestamp: at(transitionedAt) }],
    ...(telemetry
      ? {
          latestTelemetry: {
            timestamp: at(telemetry.at),
            data: telemetryData(telemetry.actorId, telemetry.actorRole),
          },
        }
      : {}),
  } as unknown as CheckoutSession;
}

function responseOf(facts: SessionFacts) {
  return {
    session: sessionOf(facts),
    currentStep: { stepType: 'live_fulfillment', title: 'Riding' },
    availableTransitions: [],
    pendingPayment: null,
  } as unknown as GetSessionResponse & DispatchEventResponse;
}

/** Mounts the hook on a client whose responses and stream frames the test sends by hand. */
async function mount(initial: SessionFacts, options: { stream?: boolean } = {}) {
  let handlers: StreamSessionOptions | undefined;
  let eventSeq = 0;
  const getSession = vi.fn(async () => responseOf(initial));
  const dispatchEvent = vi.fn();
  const confirmPayment = vi.fn();
  const client = {
    getSession,
    dispatchEvent,
    confirmPayment,
    subscribeSession: (_id: string, opts: StreamSessionOptions) => {
      handlers = opts;
      return { close: () => {}, done: Promise.resolve() };
    },
  } as unknown as KinetikClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <KinetikProvider client={client}>{children}</KinetikProvider>
  );
  const { result } = renderHook(() => useCheckoutSession(SESSION_ID, options), { wrapper });
  await act(async () => {});

  const send = (type: KinetikStreamEventType, seconds: number, data: Record<string, unknown>) =>
    act(async () => {
      eventSeq += 1;
      const event: KinetikStreamEvent = {
        id: `evt_${eventSeq}`,
        type,
        tenantId: 'tnt',
        sessionId: SESSION_ID,
        timestamp: at(seconds),
        data,
      };
      handlers?.onEvent(event);
    });

  return {
    result,
    getSession,
    dispatchEvent,
    confirmPayment,
    ping: (actorId: string, seconds: number, actorRole?: string) =>
      send('session.telemetry', seconds, telemetryData(actorId, actorRole)),
    snapshot: (facts: SessionFacts) => send('session.snapshot', 0, { session: sessionOf(facts) }),
    transitioned: (seconds: number, effectsExecuted: unknown[]) =>
      send('session.transitioned', seconds, { effectsExecuted }),
    shownActor: () => result.current.latestTelemetry?.data.actorId,
  };
}

const assign = (operatorId: string, previousOperatorId?: string) => ({
  type: 'ASSIGN_OPERATOR',
  status: 'executed',
  details: { operatorId, ...(previousOperatorId ? { previousOperatorId } : {}) },
});
const unassign = (previousOperatorId: string) => ({
  type: 'UNASSIGN_OPERATOR',
  status: 'executed',
  details: { previousOperatorId },
});
const never = () => new Promise<never>(() => {});

describe('useCheckoutSession latestTelemetry after a change of operator', () => {
  it('clears on the transition event, before the reload answers', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    await hook.ping('first', 1);
    expect(hook.shownActor()).toBe('first');

    hook.getSession.mockImplementation(never);
    await hook.transitioned(2, [assign('second', 'first')]);
    expect(hook.result.current.latestTelemetry).toBeNull();

    await hook.ping('first', 3);
    expect(hook.result.current.latestTelemetry).toBeNull();
    await hook.ping('second', 4);
    expect(hook.shownActor()).toBe('second');
  });

  it('clears when the operator is unassigned, and ignores their late positions', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    await hook.ping('first', 1);

    hook.getSession.mockImplementation(async () => responseOf({ revision: 3, transitionedAt: 2 }));
    await hook.transitioned(2, [unassign('first')]);
    expect(hook.result.current.latestTelemetry).toBeNull();
    await hook.ping('first', 3);
    expect(hook.result.current.latestTelemetry).toBeNull();

    // A `tenant_wide` server still stores what they report.
    hook.getSession.mockImplementation(async () =>
      responseOf({ revision: 3, transitionedAt: 2, telemetry: { actorId: 'first', at: 4 } }),
    );
    await act(async () => {
      await hook.result.current.refetch();
    });
    expect(hook.result.current.latestTelemetry).toBeNull();
  });

  it('shows the first operator again once the ride is given back to them', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    hook.getSession.mockImplementation(never);
    await hook.transitioned(2, [unassign('first')]);
    await hook.transitioned(3, [assign('first')]);
    await hook.ping('first', 4);
    expect(hook.shownActor()).toBe('first');
  });

  it('clears on a reconnect snapshot and on refetch()', async () => {
    const bySnapshot = await mount({ revision: 1, operatorId: 'first' });
    await bySnapshot.ping('first', 1);
    bySnapshot.getSession.mockImplementation(never);
    await bySnapshot.snapshot({ revision: 3, operatorId: 'second', transitionedAt: 2 });
    expect(bySnapshot.result.current.latestTelemetry).toBeNull();

    const byRefetch = await mount(
      { revision: 1, operatorId: 'first', telemetry: { actorId: 'first', at: 1 } },
      { stream: false },
    );
    expect(byRefetch.shownActor()).toBe('first');
    byRefetch.getSession.mockImplementation(async () =>
      responseOf({ revision: 3, transitionedAt: 2 }),
    );
    await act(async () => {
      await byRefetch.result.current.refetch();
    });
    expect(byRefetch.result.current.latestTelemetry).toBeNull();
  });

  it('clears on the answers of dispatchEvent() and confirmPayment()', async () => {
    const changed = { revision: 3, operatorId: 'second', transitionedAt: 2 };
    const byDispatch = await mount({ revision: 1, operatorId: 'first' });
    await byDispatch.ping('first', 1);
    byDispatch.dispatchEvent.mockResolvedValue(responseOf(changed));
    await act(async () => {
      await byDispatch.result.current.dispatchEvent('REPLACE', { operatorId: 'second' });
    });
    expect(byDispatch.result.current.latestTelemetry).toBeNull();

    const byConfirm = await mount({ revision: 1, operatorId: 'first' });
    await byConfirm.ping('first', 1);
    byConfirm.confirmPayment.mockResolvedValue(responseOf(changed));
    await act(async () => {
      await byConfirm.result.current.confirmPayment();
    });
    expect(byConfirm.result.current.latestTelemetry).toBeNull();
  });

  it('is not undone by an older snapshot or an older transition event', async () => {
    const hook = await mount({
      revision: 5,
      operatorId: 'third',
      transitionedAt: 10,
      telemetry: { actorId: 'third', at: 11 },
    });
    hook.getSession.mockImplementation(never);
    await hook.snapshot({
      revision: 3,
      operatorId: 'second',
      transitionedAt: 5,
      telemetry: { actorId: 'second', at: 6 },
    });
    expect(hook.shownActor()).toBe('third');
    await hook.transitioned(5, [assign('second', 'first')]);
    expect(hook.shownActor()).toBe('third');
    await hook.ping('second', 12);
    expect(hook.shownActor()).toBe('third');
  });

  it.each(['dispatchEvent', 'confirmPayment'] as const)(
    'is not undone by an answer of %s() from before the transition event',
    async (method) => {
      const hook = await mount({ revision: 1, operatorId: 'first' });
      let answer!: (response: ReturnType<typeof responseOf>) => void;
      hook[method].mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      let request: Promise<unknown> | undefined;
      await act(async () => {
        request =
          method === 'dispatchEvent'
            ? hook.result.current.dispatchEvent('TIP')
            : hook.result.current.confirmPayment();
      });

      hook.getSession.mockRejectedValue(new Error('offline'));
      await hook.transitioned(3, [assign('second', 'first')]);
      await hook.ping('second', 4);
      await act(async () => {
        answer(
          responseOf({
            revision: 2,
            operatorId: 'first',
            transitionedAt: 2,
            telemetry: { actorId: 'first', at: 1 },
          }),
        );
        await request;
      });
      expect(hook.shownActor()).toBe('second');
      await hook.ping('first', 5);
      expect(hook.shownActor()).toBe('second');
      await hook.ping('second', 6);
      expect(hook.result.current.latestTelemetry?.timestamp).toBe(at(6));
    },
  );

  it.each([
    ['the same transition', 2],
    ['a later transition', 3],
  ])(
    'ignores an operator removed before the first load, which showed %s',
    async (_name, transitionedAt) => {
      const hook = await mount({ revision: 3, transitionedAt });
      hook.getSession.mockImplementation(never);
      await hook.ping('first', 1);
      await hook.transitioned(2, [unassign('first')]);
      expect(hook.result.current.latestTelemetry).toBeNull();
      await hook.ping('first', 4);
      expect(hook.result.current.latestTelemetry).toBeNull();
    },
  );

  it('does not replace a position with an older one', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    await hook.ping('first', 5);
    await hook.ping('first', 4);
    expect(hook.result.current.latestTelemetry?.timestamp).toBe(at(5));
  });

  it('keeps a live position of the same operator when an older answer has none', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    await hook.ping('first', 5);
    await act(async () => {
      await hook.result.current.refetch();
    });
    expect(hook.shownActor()).toBe('first');

    // The transition that assigned them can also arrive after their first position.
    await hook.transitioned(5, [assign('first')]);
    expect(hook.shownActor()).toBe('first');
  });

  it('keeps showing positions on sessions without an operator', async () => {
    const hook = await mount({ revision: 1 });
    await hook.ping('dispatch', 1, 'system');
    expect(hook.shownActor()).toBe('dispatch');
    await act(async () => {
      await hook.result.current.refetch();
    });
    expect(hook.shownActor()).toBe('dispatch');

    // `operatorSessionAccess: 'tenant_wide'` lets operators report before they are assigned.
    await hook.ping('first', 2);
    expect(hook.shownActor()).toBe('first');
    hook.getSession.mockImplementation(never);
    await hook.transitioned(3, [assign('first')]);
    expect(hook.shownActor()).toBe('first');
  });

  it('shows positions sent by the back office, but not across a change of operator', async () => {
    const hook = await mount({ revision: 1, operatorId: 'first' });
    await hook.ping('fleet', 1, 'system');
    expect(hook.shownActor()).toBe('fleet');

    hook.getSession.mockImplementation(async () =>
      responseOf({ revision: 3, operatorId: 'second', transitionedAt: 2 }),
    );
    await hook.transitioned(2, [assign('second', 'first')]);
    expect(hook.result.current.latestTelemetry).toBeNull();
    await hook.ping('fleet', 3, 'system');
    expect(hook.shownActor()).toBe('fleet');
  });
});
