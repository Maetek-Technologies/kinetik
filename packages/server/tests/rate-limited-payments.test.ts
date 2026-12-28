import { KinetikError, type WorkflowEffect } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const CARD = { paymentMethodId: 'pm_1' };
const HOLD: WorkflowEffect = { type: 'CREATE_PAYMENT_HOLD' };
const CAPTURE: WorkflowEffect = { type: 'CAPTURE_PAYMENT' };

type Operation = 'createHold' | 'capture' | 'refund';

/** `busy` operations answer like an adapter that knows the provider refused the request. */
async function setupBusy(effects: WorkflowEffect[]) {
  const busy = new Set<Operation>();
  const keys: Record<Operation, (string | undefined)[]> = {
    createHold: [],
    capture: [],
    refund: [],
  };
  const t = await setup({
    effects,
    wrapPayments: (payments) => {
      for (const operation of ['createHold', 'capture', 'refund'] as const) {
        const real = payments[operation].bind(payments) as (input: never) => Promise<never>;
        payments[operation] = async (input: { idempotencyKey?: string }) => {
          keys[operation].push(input.idempotencyKey);
          if (busy.has(operation)) {
            throw new KinetikError('PAYMENT_INDETERMINATE', 'Please retry', { notProcessed: true });
          }
          return real(input as never);
        };
      }
      return payments;
    },
  });
  const pending = async (id: string) =>
    (await t.storage.getSessionById(TENANT, id))?.pendingTransition;
  return { ...t, busy, keys, pending };
}

describe('payments that the provider was too busy to process (rideshare-test-7 #167)', () => {
  it('forgets the transition, so that the session is free again', async () => {
    const t = await setupBusy([HOLD]);
    t.busy.add('createHold');
    const { id } = await t.session();
    const refused = await t.send(id, 'PAY', CARD);
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('PAYMENT_RATE_LIMITED');
    expect(refused.body.error.details).toBeUndefined();
    expect(await t.pending(id)).toBeUndefined();

    t.busy.clear();
    // Another card is accepted, which an unknown outcome would not allow.
    expect((await t.send(id, 'PAY', { paymentMethodId: 'pm_2' })).status).toBe(200);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    expect(t.payments.listIntents(TENANT)[0]?.paymentMethodId).toBe('pm_2');
  });

  it('keeps a transition whose earlier run may have paid', async () => {
    const t = await setupBusy([HOLD]);
    t.payments.injectFault({ operation: 'createHold', mode: 'indeterminate_after' });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    t.busy.add('createHold');
    const refused = await t.send(id, 'PAY', CARD);
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('PAYMENT_INDETERMINATE');
    expect(refused.body.error.details).toBeUndefined();
    expect(await t.pending(id)).toMatchObject({ lastFailure: 'indeterminate', attempt: 1 });

    t.busy.clear();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(new Set(t.keys.createHold).size).toBe(1);
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
  });

  it('keeps a transition that already moved money, and the sweeper finishes it', async () => {
    const t = await setupBusy([CAPTURE, { type: 'REFUND_PAYMENT', params: { amountMinor: 100 } }]);
    t.busy.add('refund');
    const { id } = await t.session();
    const refused = await t.send(id, 'PAY', CARD);
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('PAYMENT_INDETERMINATE');
    expect(refused.body.error.details).toBeUndefined();
    expect(await t.pending(id)).toMatchObject({ lastFailure: 'indeterminate', attempt: 1 });

    t.busy.clear();
    await t.server.sweep(TENANT);
    expect(await t.pending(id)).toBeUndefined();
    expect(t.payments.listIntents(TENANT)).toHaveLength(1);
    expect(t.payments.listIntents(TENANT)[0]?.refundedAmountMinor).toBe(100);
    expect(new Set(t.keys.refund).size).toBe(1);
  });

  // Servers up to 0.13.0 wrote the journal only after external effects, so after a crash it can still
  // point before one.
  it.each([
    ['is busy', { notProcessed: true }, 'PAYMENT_INDETERMINATE'],
    ['refuses the API key', { statusCode: 401 }, 'PAYMENT_CONFIGURATION_ERROR'],
  ])(
    'does not refund twice after a crash when the journal is behind and the provider %s',
    async (_name, details, code) => {
      const refusal = new KinetikError(code, 'Refused', details);
      let mode: 'ok' | 'refuse' = 'ok';
      let refunds = 0;
      const t = await setup({
        initialEffects: [CAPTURE],
        initialContextSchema: {
          type: 'object',
          properties: { paymentMethodId: { type: 'string' } },
        },
        effects: [
          { type: 'EMIT_DISPATCH_EVENT' },
          { type: 'REFUND_PAYMENT', params: { amountMinor: 100 } },
        ],
        wrapPayments: (payments) => {
          const refund = payments.refund.bind(payments);
          payments.refund = async (input) => {
            if (mode === 'refuse') {
              throw refusal;
            }
            refunds += 1;
            return refund(input);
          };
          return payments;
        },
      });
      const quote = (await t.quote()).body.data.quote;
      const created = await t.create({ quoteId: quote.id, initialContext: CARD });
      const { id } = created.body.data.session;
      const save = t.storage.compareAndSaveSession.bind(t.storage);
      t.storage.compareAndSaveSession = async (...args) => {
        if (refunds > 0) {
          throw new Error('database away');
        }
        return save(...args);
      };
      await t.send(id, 'PAY');
      expect(refunds).toBe(1);
      t.storage.compareAndSaveSession = save;
      const stored = await t.storage.getSessionById(TENANT, id);
      if (!stored?.pendingTransition) {
        throw new Error('The transition is not pending');
      }
      expect(stored.pendingTransition.nextEffectIndex).toBe(1);
      const revision = stored.revision ?? 0;
      const pendingTransition = {
        ...stored.pendingTransition,
        nextEffectIndex: 0,
        effectsExecuted: [],
      };
      await save(TENANT, { ...stored, revision: revision + 1, pendingTransition }, revision);
      t.advance(3600);

      mode = 'refuse';
      const refused = await t.send(id, 'PAY');
      expect(refused.body.error.code).toBe('PAYMENT_INDETERMINATE');
      expect(refused.body.error.details).toBeUndefined();
      mode = 'ok';
      expect((await t.send(id, 'PAY')).status).toBe(200);
      expect(t.payments.listIntents(TENANT)[0]?.refundedAmountMinor).toBe(100);
    },
  );

  it('does not refund twice after a crash when an earlier effect fails on the resume', async () => {
    let refunds = 0;
    let isQuoteBroken = false;
    const t = await setup({
      initialEffects: [CAPTURE],
      initialContextSchema: {
        type: 'object',
        properties: { paymentMethodId: { type: 'string' } },
      },
      effects: [
        { type: 'RECALCULATE_FINAL_QUOTE' },
        { type: 'REFUND_PAYMENT', params: { amountMinor: 100 } },
      ],
      config: {
        resolveFinalMetrics: () => {
          if (isQuoteBroken) {
            throw new KinetikError('NOT_FOUND', 'No metrics');
          }
          return {};
        },
      },
      wrapPayments: (payments) => {
        const refund = payments.refund.bind(payments);
        payments.refund = async (input) => {
          refunds += 1;
          return refund(input);
        };
        return payments;
      },
    });
    const quote = (await t.quote()).body.data.quote;
    const created = await t.create({ quoteId: quote.id, initialContext: CARD });
    const { id } = created.body.data.session;
    const save = t.storage.compareAndSaveSession.bind(t.storage);
    t.storage.compareAndSaveSession = async (...args) => {
      if (refunds > 0) {
        throw new Error('database away');
      }
      return save(...args);
    };
    await t.send(id, 'PAY');
    expect(refunds).toBe(1);
    t.storage.compareAndSaveSession = save;
    t.advance(3600);

    isQuoteBroken = true;
    await t.send(id, 'PAY');
    isQuoteBroken = false;
    await t.send(id, 'PAY');
    expect((await t.storage.getSessionById(TENANT, id))?.pendingTransition).toBeUndefined();
    expect(t.payments.listIntents(TENANT)[0]?.refundedAmountMinor).toBe(100);
  });

  it('keeps a custom effect, which may have paid something before it was refused', async () => {
    let busy = true;
    const t = await setup({
      effects: [{ type: 'CUSTOM', params: { name: 'splitCharge' } }],
      config: {
        customEffectHandlers: {
          splitCharge: async ({ tenantId, session, payments, idempotencyKey }) => {
            const charge = (part: string) =>
              payments.capture({
                tenantId,
                sessionId: session.id,
                paymentMethodId: 'pm_1',
                amountMinor: 500,
                currency: 'USD',
                idempotencyKey: `${idempotencyKey}:${part}`,
              });
            await charge('a');
            if (busy) {
              throw new KinetikError('PAYMENT_INDETERMINATE', 'Busy', { notProcessed: true });
            }
            await charge('b');
            return undefined;
          },
        },
      },
    });
    const { id } = await t.session();
    expect((await t.send(id, 'PAY')).body.error.code).toBe('PAYMENT_INDETERMINATE');
    busy = false;
    expect((await t.send(id, 'PAY')).status).toBe(200);
    expect(t.captured()).toBe(2);
  });
});
