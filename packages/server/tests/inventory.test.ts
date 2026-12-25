import { KinetikError, type WorkflowEffect } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup, workflow } from './harness';

const RESERVE_AND_PAY: WorkflowEffect[] = [
  { type: 'RESERVE_INVENTORY' },
  { type: 'CAPTURE_PAYMENT' },
];
const CARD = { paymentMethodId: 'pm_1' };
const CARD_3DS = { paymentMethodId: 'pm_3ds' };

async function setupShop(stock: number, options: Parameters<typeof setup>[0] = {}) {
  const t = await setup({
    effects: RESERVE_AND_PAY,
    requiresAction: (input) => input.paymentMethodId === 'pm_3ds',
    ...options,
  });
  await t.storage.setStockOnHand(TENANT, 'SHOE-1', stock);
  return {
    ...t,
    shoe: async (quantity = 1, user = 'alice') => {
      const quoted = await t.quote({ productId: 'shoe', quantity }, user);
      const created = await t.create({ quoteId: quoted.body.data.quote.id }, user);
      expect(created.body.error).toBeUndefined();
      return created.body.data.session.id;
    },
    /** [on hand, reserved] */
    stock: async () => {
      const res = await t.call('admin', 'GET', '/v1/admin/inventory/SHOE-1');
      const { onHand, reserved } = (
        res.body.data as unknown as { stock: { onHand: number; reserved: number } }
      ).stock;
      return [onHand, reserved];
    },
  };
}

describe('inventory reservations', () => {
  it('sells the last units once, and charges nobody else', async () => {
    const t = await setupShop(3);
    const ids = await Promise.all([1, 2, 3, 4, 5].map(() => t.shoe()));
    const replies = await Promise.all(ids.map((id) => t.send(id, 'PAY', CARD)));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 200, 200, 409, 409]);
    expect(replies.find((r) => r.status === 409)?.body.error.code).toBe('OUT_OF_STOCK');
    expect(t.payments.listIntents(TENANT)).toHaveLength(3);
    expect(await t.stock()).toEqual([0, 0]);
  });

  it('reserves the quoted quantity', async () => {
    const t = await setupShop(5);
    expect((await t.send(await t.shoe(4), 'PAY', CARD)).status).toBe(200);
    expect((await t.send(await t.shoe(2), 'PAY', CARD)).body.error.code).toBe('OUT_OF_STOCK');
    expect(await t.stock()).toEqual([1, 0]);
  });

  it('gives the stock back when the card is declined', async () => {
    let declined = true;
    const t = await setupShop(1, {
      fail: () => (declined ? new KinetikError('PAYMENT_FAILED', 'declined') : null),
    });
    const id = await t.shoe();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(402);
    expect(await t.stock()).toEqual([1, 0]);
    declined = false;
    expect((await t.send(await t.shoe(), 'PAY', CARD)).status).toBe(200);
    expect((await t.send(id, 'PAY', CARD)).body.error.code).toBe('OUT_OF_STOCK');
  });

  it('sells one unit when a payment is resumed after an unknown outcome', async () => {
    let lost = true;
    const t = await setupShop(2, {
      wrapPayments: (payments) => {
        const capture = payments.capture.bind(payments);
        payments.capture = async (input) => {
          const intent = await capture(input);
          if (lost) {
            lost = false;
            throw new KinetikError('PAYMENT_INDETERMINATE', 'timeout');
          }
          return intent;
        };
        return payments;
      },
    });
    const id = await t.shoe();
    expect((await t.send(id, 'PAY', CARD)).status).toBe(503);
    t.advance(10_000);
    expect(await t.stock()).toEqual([2, 1]);
    expect((await t.send(id, 'PAY', CARD)).status).toBe(200);
    expect(await t.stock()).toEqual([1, 0]);
  });

  it('lets an unpaid reservation lapse, and checks the stock again before charging', async () => {
    const t = await setupShop(1, {
      effects: [{ type: 'CAPTURE_PAYMENT' }],
      initialEffects: [{ type: 'RESERVE_INVENTORY' }],
    });
    const first = await t.shoe();
    const reserved = (await t.get(first)).body.data.session.context;
    expect(reserved.inventoryReservedUntil).toBe('2026-12-22T08:15:00.000Z');

    const quoteId = (await t.quote({ productId: 'shoe' })).body.data.quote.id;
    expect((await t.create({ quoteId })).body.error.code).toBe('OUT_OF_STOCK');

    t.advance(901);
    const second = await t.shoe();
    expect((await t.send(first, 'PAY', CARD)).body.error.code).toBe('OUT_OF_STOCK');
    expect(t.payments.listIntents(TENANT)).toHaveLength(0);
    // Nobody else took it this time, so the lapsed reservation is simply taken again.
    t.advance(901);
    expect((await t.send(second, 'PAY', CARD)).status).toBe(200);
    expect(await t.stock()).toEqual([0, 0]);
  });

  it('keeps an authorized order in stock until it is captured, released, or refunded', async () => {
    const t = await setupShop(2);
    await t.storage.saveWorkflow(
      TENANT,
      {
        ...workflow('checkout', []),
        states: {
          Cancelled: {
            id: 'Cancelled',
            label: 'Cancelled',
            terminal: true,
            uiStepSchema: { stepType: 'cancelled' },
            transitions: [],
          },
          Cart: {
            id: 'Cart',
            label: 'Cart',
            terminal: false,
            uiStepSchema: { stepType: 'payment_authorization' },
            transitions: [
              {
                event: 'PAY',
                target: 'Held',
                allowedActors: ['customer'],
                effects: [{ type: 'RESERVE_INVENTORY' }, { type: 'CREATE_PAYMENT_HOLD' }],
              },
            ],
          },
          Held: {
            id: 'Held',
            label: 'Held',
            terminal: false,
            uiStepSchema: { stepType: 'awaiting_assignment' },
            transitions: [
              {
                event: 'SHIP',
                target: 'Shipped',
                allowedActors: ['operator'],
                effects: [{ type: 'ASSIGN_OPERATOR' }, { type: 'CAPTURE_PAYMENT' }],
              },
              {
                event: 'CANCEL',
                target: 'Cancelled',
                allowedActors: ['customer'],
                effects: [{ type: 'RELEASE_PAYMENT_HOLD' }],
              },
            ],
          },
          Shipped: {
            id: 'Shipped',
            label: 'Shipped',
            terminal: false,
            uiStepSchema: { stepType: 'receipt' },
            transitions: [
              {
                event: 'RETURN',
                target: 'Cancelled',
                allowedActors: ['operator'],
                effects: [{ type: 'REFUND_PAYMENT' }, { type: 'RELEASE_INVENTORY' }],
              },
            ],
          },
        },
      },
      { allowAutoIncrement: true },
    );
    const shipped = await t.shoe();
    const cancelled = await t.shoe();
    await t.send(shipped, 'PAY', CARD);
    await t.send(cancelled, 'PAY', CARD);
    t.advance(7 * 86_400);
    expect(await t.stock()).toEqual([2, 2]);

    expect((await t.send(shipped, 'SHIP', {}, 'driver')).status).toBe(200);
    expect(await t.stock()).toEqual([1, 1]);
    // This workflow forgets RELEASE_INVENTORY, so the stock lapses by itself.
    expect((await t.send(cancelled, 'CANCEL')).status).toBe(200);
    t.advance(901);
    expect(await t.stock()).toEqual([1, 0]);
    expect((await t.send(shipped, 'RETURN', {}, 'driver')).status).toBe(200);
    expect(await t.stock()).toEqual([2, 0]);
  });

  it('takes stock back from a 3-D Secure payment the customer abandoned', async () => {
    const t = await setupShop(1);
    const slow = await t.shoe();
    const waiting = await t.send(slow, 'PAY', CARD_3DS);
    const intentId = waiting.body.error.details?.paymentIntentId as string;

    // Polling must not extend the deadline.
    t.advance(600);
    expect((await t.confirm(slow)).status).toBe(402);
    expect((await t.send(await t.shoe(), 'PAY', CARD)).body.error.code).toBe('OUT_OF_STOCK');

    t.advance(301);
    expect((await t.send(await t.shoe(), 'PAY', CARD)).status).toBe(200);
    expect((await t.payments.getPaymentIntent(TENANT, intentId))?.status).toBe('released');
    const after = (await t.get(slow)).body.data;
    expect(after.pendingPayment).toBeNull();
    expect(after.session.currentState).toBe('Cart');
    expect(await t.stock()).toEqual([0, 0]);
  });

  it('keeps the stock of a customer who authenticated but did not return', async () => {
    const t = await setupShop(1);
    const paid = await t.shoe();
    const waiting = await t.send(paid, 'PAY', CARD_3DS);
    t.payments.completeCustomerAction(
      TENANT,
      waiting.body.error.details?.paymentIntentId as string,
    );
    t.advance(5000);
    expect((await t.send(await t.shoe(), 'PAY', CARD)).body.error.code).toBe('OUT_OF_STOCK');
    expect((await t.confirm(paid)).body.data.session.currentState).toBe('Paid');
    expect(await t.stock()).toEqual([0, 0]);
    expect(t.captured()).toBe(1);
  });

  it('commits stock without a payment, and skips products that are not tracked', async () => {
    const t = await setupShop(1, {
      effects: [{ type: 'RESERVE_INVENTORY' }, { type: 'COMMIT_INVENTORY' }],
    });
    expect((await t.send(await t.shoe(), 'PAY')).status).toBe(200);
    expect(await t.stock()).toEqual([0, 0]);

    const digital = await t.send((await t.session()).id, 'PAY');
    expect(digital.status).toBe(200);
    expect(digital.body.data.session.context).not.toHaveProperty('inventoryReserved');
  });

  it('shows customers whether a product is in stock, but not how many', async () => {
    const t = await setupShop(1);
    const read = async (slug: string) =>
      (await t.call('alice', 'GET', `/v1/catalog/products/${slug}`)).body.data as unknown as {
        inventory: unknown;
      };
    expect((await read('shoe')).inventory).toEqual({ inStock: true });
    await t.send(await t.shoe(), 'PAY', CARD);
    expect((await read('shoe')).inventory).toEqual({ inStock: false });
    expect((await read('default')).inventory).toBeNull();
    expect((await t.call('alice', 'GET', '/v1/admin/inventory')).status).toBe(403);
  });

  it('reclaims overdue stock on the first try from a non-rollbackable 3-D Secure session creation', async () => {
    const t = await setupShop(1, {
      initialEffects: RESERVE_AND_PAY,
      effects: [],
      initialContextSchema: {
        type: 'object',
        properties: { paymentMethodId: { type: 'string' } },
      },
    });
    const q1 = (await t.quote({ productId: 'shoe' }, 'alice')).body.data.quote.id;
    const waiting = await t.create(
      { quoteId: q1, initialContext: { paymentMethodId: 'pm_3ds' } },
      'alice',
    );
    expect(waiting.status).toBe(402);
    expect(waiting.body.error.code).toBe('PAYMENT_ACTION_REQUIRED');
    const intentId = waiting.body.error.details?.paymentIntentId as string;

    t.advance(901);

    const q2 = (await t.quote({ productId: 'shoe' }, 'bob')).body.data.quote.id;
    const bob = await t.create({ quoteId: q2, initialContext: { paymentMethodId: 'pm_1' } }, 'bob');
    expect(bob.status).toBe(201);
    expect((await t.payments.getPaymentIntent(TENANT, intentId))?.status).toBe('released');
    expect(await t.stock()).toEqual([0, 0]);
  });
});
