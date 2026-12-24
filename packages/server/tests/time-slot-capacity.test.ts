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
});
