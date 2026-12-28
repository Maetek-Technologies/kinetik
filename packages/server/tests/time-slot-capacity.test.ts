import {
  formatSlotSku,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { TENANT, setup } from './harness';

const SLOT_A = '2026-12-25T10:00:00Z';
const SLOT_B = '2026-12-25T11:00:00Z';

async function setupCoworking(options?: {
  capacityPerSlot?: number;
  minBookingSlots?: number;
  maxBookingSlots?: number;
}) {
  const t = await setup();
  await t.storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'room_alpha',
      tenantId: TENANT,
      slug: 'room-alpha',
      name: 'Conference Room Alpha',
      archetype: 'time_slot_resource',
      baseCurrency: 'USD',
      defaultRuleSetId: 'room_rules',
      defaultWorkflowId: 'room_wf',
      active: true,
      inputSchema: {
        type: 'object',
        properties: {
          slotStart: { type: 'string' },
        },
      },
      fulfillmentConfig: {
        slotDurationMinutes: 60,
        capacityPerSlot: options?.capacityPerSlot ?? 2,
        minBookingSlots: options?.minBookingSlots ?? 1,
        ...(options?.maxBookingSlots !== undefined
          ? { maxBookingSlots: options.maxBookingSlots }
          : {}),
      },
    }),
  );
  await t.storage.saveRuleSet(
    TENANT,
    validateRuleSet({
      id: 'room_rules',
      tenantId: TENANT,
      name: 'Room Hourly Rate',
      version: 1,
      currency: 'USD',
      roundingMode: 'half_even',
      rules: [
        {
          id: 'base',
          name: 'Hourly rate',
          phase: 'base_rate',
          priority: 1,
          enabled: true,
          conditions: {},
          actions: [{ type: 'add_fixed', code: 'ROOM', label: 'Room slot', amountMinor: 5000 }],
        },
      ],
    }),
  );
  await t.storage.saveWorkflow(
    TENANT,
    validateWorkflow({
      id: 'room_wf',
      tenantId: TENANT,
      name: 'Room Booking Flow',
      version: 1,
      initialState: 'Draft',
      states: {
        Draft: {
          id: 'Draft',
          label: 'Draft',
          uiStepSchema: { stepType: 'payment_authorization' },
          onEnterEffects: [{ type: 'RESERVE_INVENTORY' }],
          transitions: [
            {
              event: 'PAY',
              target: 'Confirmed',
              allowedActors: ['customer'],
              effects: [{ type: 'CAPTURE_PAYMENT' }],
            },
            {
              event: 'CANCEL',
              target: 'Cancelled',
              allowedActors: ['customer'],
              effects: [{ type: 'RELEASE_INVENTORY' }],
            },
          ],
        },
        Confirmed: {
          id: 'Confirmed',
          label: 'Confirmed',
          terminal: true,
          uiStepSchema: { stepType: 'receipt' },
        },
        Cancelled: {
          id: 'Cancelled',
          label: 'Cancelled',
          terminal: true,
          uiStepSchema: { stepType: 'cancelled' },
        },
      },
    }),
  );

  return {
    ...t,
    book: async (slotStart: string | undefined, quantity = 1, user = 'alice') => {
      const q = await t.call(user, 'POST', '/v1/quotes', {
        productSlug: 'room-alpha',
        quantity,
        inputs: slotStart ? { slotStart } : {},
      });
      expect(q.status).toBe(201);
      return t.create({ quoteId: q.body.data.quote.id }, user);
    },
  };
}

describe('time_slot_resource atomic slot capacity enforcement', () => {
  it('enforces capacityPerSlot per slotStart independently and exposes catalog availability', async () => {
    const t = await setupCoworking({ capacityPerSlot: 2 });

    // Before any booking, catalog reports full capacity
    const initialCat = await t.call(
      'alice',
      'GET',
      `/v1/catalog/products/room-alpha?slotStart=${encodeURIComponent(SLOT_A)}`,
    );
    expect(initialCat.status).toBe(200);
    expect((initialCat.body.data as unknown as { inventory: unknown }).inventory).toEqual({
      inStock: true,
      available: 2,
      capacity: 2,
      sku: formatSlotSku('room_alpha', SLOT_A),
    });

    // Two bookings for SLOT_A fill capacity
    const b1 = await t.book(SLOT_A, 1, 'alice');
    const b2 = await t.book(SLOT_A, 1, 'bob');
    expect(b1.status).toBe(201);
    expect(b2.status).toBe(201);

    // Third booking for SLOT_A fails with 409 OUT_OF_STOCK
    const b3 = await t.book(SLOT_A, 1, 'alice');
    expect(b3.status).toBe(409);
    expect(b3.body.error.code).toBe('OUT_OF_STOCK');

    // Catalog now reports 0 available for SLOT_A
    const fullCat = await t.call(
      'alice',
      'GET',
      `/v1/catalog/products/room-alpha?slotStart=${encodeURIComponent(SLOT_A)}`,
    );
    expect((fullCat.body.data as unknown as { inventory: unknown }).inventory).toEqual({
      inStock: false,
      available: 0,
      capacity: 2,
      sku: formatSlotSku('room_alpha', SLOT_A),
    });

    // Different slot SLOT_B is completely independent
    const bOther = await t.book(SLOT_B, 1, 'alice');
    expect(bOther.status).toBe(201);

    // Cancelling b1 releases capacity so a new booking succeeds
    const cancel = await t.send(b1.body.data.session.id, 'CANCEL', {}, 'alice');
    expect(cancel.status).toBe(200);
    const b4 = await t.book(SLOT_A, 1, 'alice');
    expect(b4.status).toBe(201);
  });

  it('rejects missing slotStart and quantities outside [minBookingSlots, maxBookingSlots] with 422', async () => {
    const t = await setupCoworking({ capacityPerSlot: 5, minBookingSlots: 2, maxBookingSlots: 3 });

    const missing = await t.book(undefined, 2);
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('INVALID_SLOT_BOOKING');

    const tooFew = await t.book(SLOT_A, 1);
    expect(tooFew.status).toBe(422);
    expect(tooFew.body.error.code).toBe('INVALID_SLOT_BOOKING');

    const tooMany = await t.book(SLOT_A, 4);
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.error.code).toBe('INVALID_SLOT_BOOKING');

    const ok = await t.book(SLOT_A, 2);
    expect(ok.status).toBe(201);
  });

  const SPELLINGS = [
    '2026-12-25T10:00:00Z',
    '2026-12-25T10:00:00.000Z',
    '2026-12-25T02:00:00-08:00',
    'Fri, 25 Dec 2026 10:00:00 GMT',
  ];

  it('shares one capacity between all spellings of a time', async () => {
    const t = await setupCoworking({ capacityPerSlot: 8 });
    const first = await t.book('2026-12-25T10:00:00Z', 6);
    expect(first.status).toBe(201);
    expect(
      (await t.send(first.body.data.session.id, 'PAY', { paymentMethodId: 'pm_card' })).status,
    ).toBe(200);

    for (const slotStart of SPELLINGS) {
      const refused = await t.book(slotStart, 6, 'bob');
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('OUT_OF_STOCK');
      const catalog = await t.call(
        'bob',
        'GET',
        `/v1/catalog/products/room-alpha?slotStart=${encodeURIComponent(slotStart)}`,
      );
      expect((catalog.body.data as unknown as { inventory: unknown }).inventory).toEqual({
        inStock: true,
        available: 2,
        capacity: 8,
        sku: 'slot:room_alpha:2026-12-25T10:00:00.000Z',
      });
    }
    expect((await t.book('2026-12-25T11:00:00+01:00', 2, 'bob')).status).toBe(201);
    expect((await t.book('2026-12-25T10:00:00Z', 1, 'bob')).status).toBe(409);
  });

  it('keeps slots sold that were stored under other spellings, wherever they are read', async () => {
    const sold = async (t: Awaited<ReturnType<typeof setupCoworking>>) => {
      for (const [id, slotStart] of SPELLINGS.slice(0, 3).entries()) {
        const sku = `slot:room_alpha:${slotStart}`;
        await t.storage.ensureStockOnHand(TENANT, sku, 8);
        const reservation = { id: `old_${id}`, sku, quantity: 2, expiresAt: null };
        await t.storage.applyReservation(
          TENANT,
          { ...reservation, status: 'committed' },
          '2026-12-22T08:00:00Z',
        );
      }
    };
    const adminPath = `/v1/admin/inventory/${encodeURIComponent(`slot:room_alpha:${SLOT_A}`)}`;

    const booking = await setupCoworking({ capacityPerSlot: 8 });
    await sold(booking);
    expect((await booking.book(SLOT_A, 3)).status).toBe(409);
    expect((await booking.book(SLOT_A, 2)).status).toBe(201);

    const catalog = await setupCoworking({ capacityPerSlot: 8 });
    await sold(catalog);
    const res = await catalog.call(
      'alice',
      'GET',
      `/v1/catalog/products/room-alpha?slotStart=${SLOT_A}`,
    );
    expect(res.body.data).toMatchObject({ inventory: { available: 2, capacity: 8 } });

    // Admins may use any spelling too, e.g. to close a slot.
    const admin = await setupCoworking({ capacityPerSlot: 8 });
    await sold(admin);
    const canonical = formatSlotSku('room_alpha', SLOT_A);
    expect((await admin.call('admin', 'GET', adminPath)).body.data).toMatchObject({
      stock: { sku: canonical, onHand: 2 },
    });
    expect((await admin.call('admin', 'PUT', adminPath, { onHand: 0 })).status).toBe(200);
    expect((await admin.book('2026-12-25T02:00:00-08:00', 1)).status).toBe(409);
    expect((await admin.call('admin', 'POST', `${adminPath}/adjust`, { delta: 1 })).status).toBe(
      200,
    );
    expect((await admin.book('2026-12-25T02:00:00-08:00', 1)).status).toBe(201);
  });

  it.each(['PAY', 'CANCEL'])('finishes a booking held under an old key: %s', async (event) => {
    const t = await setupCoworking({ capacityPerSlot: 8 });
    const { id } = (await t.book(SLOT_A, 3)).body.data.session;
    const held = await t.storage.getReservation(TENANT, id);
    const now = '2026-12-22T08:00:00Z';
    if (!held) {
      throw new Error('Expected a reservation');
    }
    await t.storage.applyReservation(TENANT, { ...held, status: 'released' }, now);
    const oldSku = `slot:room_alpha:${SLOT_A}`;
    await t.storage.ensureStockOnHand(TENANT, oldSku, 8);
    await t.storage.applyReservation(TENANT, { ...held, sku: oldSku }, now);

    expect((await t.send(id, event, { paymentMethodId: 'pm_card' })).status).toBe(200);
    const levels = await t.storage.listStockLevels(TENANT, now);
    expect(levels.filter((level) => level.sku.startsWith('slot:'))).toEqual([
      {
        sku: formatSlotSku('room_alpha', SLOT_A),
        onHand: event === 'PAY' ? 5 : 8,
        reserved: 0,
        available: event === 'PAY' ? 5 : 8,
      },
    ]);
  });

  it('keeps slot IDs that are not times apart', async () => {
    const t = await setupCoworking({ capacityPerSlot: 1 });
    expect((await t.book('morning')).status).toBe(201);
    expect((await t.book('morning')).status).toBe(409);
    expect((await t.book('evening')).status).toBe(201);
  });
});
