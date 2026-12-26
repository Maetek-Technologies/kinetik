import { type CheckoutSession, KinetikError, type Product } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { MemoryEventBusAdapter, MemoryPaymentAdapter, MemoryStorageAdapter } from '../src/index';

const sampleProduct: Product = {
  id: 'prod_1',
  tenantId: 'tnt_a',
  slug: 'city-ride',
  name: 'City Ride',
  version: 1,
  archetype: 'digital',
  baseCurrency: 'USD',
  active: true,
  inputSchema: { type: 'object', properties: {} },
  fulfillmentConfig: { deliveryMethod: 'api_entitlement' },
};

describe('MemoryStorageAdapter', () => {
  it('enforces tenant isolation and deep-clone immutability', async () => {
    const storage = new MemoryStorageAdapter();
    const saved = await storage.saveProduct('tnt_a', sampleProduct);
    saved.name = 'Mutated Name';

    const loadedA = await storage.getProductBySlug('tnt_a', 'city-ride');
    const loadedB = await storage.getProductBySlug('tnt_b', 'city-ride');

    expect(loadedA?.name).toBe('City Ride');
    expect(loadedB).toBeNull();
    expect(await storage.listProducts('tnt_a')).toHaveLength(1);
    expect(await storage.listProducts('tnt_b')).toHaveLength(0);
  });

  it('prevents duplicate slugs across different product IDs and cleans up renamed slugs', async () => {
    const storage = new MemoryStorageAdapter();
    await storage.saveProduct('tnt_a', sampleProduct);

    await expect(storage.saveProduct('tnt_a', { ...sampleProduct, id: 'prod_2' })).rejects.toThrow(
      KinetikError,
    );

    const renamed = await storage.saveProduct(
      'tnt_a',
      { ...sampleProduct, slug: 'metro-ride' },
      { expectedVersion: 1 },
    );
    expect(renamed.version).toBe(2);
    expect(await storage.getProductBySlug('tnt_a', 'city-ride')).toBeNull();
    expect((await storage.getProductBySlug('tnt_a', 'metro-ride'))?.id).toBe('prod_1');
  });

  it('aggregates non-negative finite context.tipMinor in summarizeSessions and ignores negative or non-numeric values', async () => {
    const storage = new MemoryStorageAdapter();
    const makeTipSession = (id: string, tipMinor: unknown): CheckoutSession => ({
      id,
      tenantId: 'tnt_tip',
      workflowId: 'wf_1',
      workflowVersion: 1,
      productId: 'prod_ride',
      operatorId: 'op_tip',
      currentState: 'Completed',
      status: 'completed',
      context: {
        currency: 'USD',
        quotedTotalMinor: 1000,
        finalTotalMinor: 1000,
        capturedAmountMinor: 1000,
        refundedAmountMinor: 0,
        paymentStatus: 'captured',
        ...(tipMinor !== undefined ? { tipMinor } : {}),
      },
      history: [],
      processedIdempotencyKeys: [],
      createdAt: '2026-12-25T10:00:00.000Z',
      updatedAt: '2026-12-25T10:00:00.000Z',
    });

    await storage.saveSession('tnt_tip', makeTipSession('tip_pos_1', 250));
    await storage.saveSession('tnt_tip', makeTipSession('tip_pos_2', 150));
    await storage.saveSession('tnt_tip', makeTipSession('tip_zero', 0));
    await storage.saveSession('tnt_tip', makeTipSession('tip_missing', undefined));
    await storage.saveSession('tnt_tip', makeTipSession('tip_neg', -300));
    await storage.saveSession('tnt_tip', makeTipSession('tip_nan', Number.NaN));
    await storage.saveSession('tnt_tip', makeTipSession('tip_inf', Number.POSITIVE_INFINITY));
    await storage.saveSession('tnt_tip', makeTipSession('tip_str', '500'));
    await storage.saveSession('tnt_tip', makeTipSession('tip_null', null));

    const summary = await storage.summarizeSessions('tnt_tip', { groupBy: 'operatorId' });
    expect(summary.count).toBe(9);
    expect(summary.byCurrency.USD).toEqual({
      sessionCount: 9,
      quotedTotalMinor: 9000,
      finalTotalMinor: 9000,
      capturedMinor: 9000,
      refundedMinor: 0,
      shortfallMinor: 0,
      tipMinor: 400,
      netCapturedMinor: 9000,
    });
    expect(summary.groups?.op_tip?.byCurrency.USD?.tipMinor).toBe(400);
  });
});

describe('MemoryPaymentAdapter', () => {
  it('supports pre-auth hold, adjusted capture, partial/full refund, and idempotency', async () => {
    let clock = 0;
    const payments = new MemoryPaymentAdapter({
      autoIncrementAuthorization: true,
      now: () => `2026-12-22T12:00:0${clock++}Z`,
    });

    const hold1 = await payments.createHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card',
      idempotencyKey: 'hold_key',
    });
    const hold2 = await payments.createHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      amountMinor: 2000,
      currency: 'USD',
      paymentMethodId: 'pm_card',
      idempotencyKey: 'hold_key',
    });
    expect(hold1.id).toBe('pi_mem_1');
    expect(hold2).toEqual(hold1);
    expect(payments.listIntents('tnt_a')).toHaveLength(1);

    const captured = await payments.capture({
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      paymentIntentId: hold1.id,
      amountMinor: 2450,
      currency: 'USD',
    });
    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(2450);

    const partial = await payments.refund({
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      paymentIntentId: hold1.id,
      amountMinor: 450,
    });
    expect(partial.status).toBe('captured');
    expect(partial.refundedAmountMinor).toBe(450);

    const full = await payments.refund({
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      paymentIntentId: hold1.id,
    });
    expect(full.status).toBe('refunded');
    expect(full.refundedAmountMinor).toBe(2450);
  });

  it('supports immediate capture, release hold, invalid state checks, and failure injection', async () => {
    const payments = new MemoryPaymentAdapter();
    const direct = await payments.capture({
      tenantId: 'tnt_a',
      sessionId: 'sess_2',
      paymentMethodId: 'pm_instant',
      amountMinor: 1500,
      currency: 'USD',
    });
    expect(direct.status).toBe('captured');

    const hold = await payments.createHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_3',
      paymentMethodId: 'pm_card',
      amountMinor: 1000,
      currency: 'USD',
    });
    const released = await payments.releaseHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_3',
      paymentIntentId: hold.id,
      reason: 'customer_cancelled',
    });
    expect(released.status).toBe('released');

    await expect(
      payments.capture({
        tenantId: 'tnt_a',
        sessionId: 'sess_3',
        paymentIntentId: hold.id,
        amountMinor: 1000,
        currency: 'USD',
      }),
    ).rejects.toThrow(KinetikError);

    const failing = new MemoryPaymentAdapter({
      shouldFail: (op) => (op === 'createHold' ? 'Card declined' : null),
    });
    await expect(
      failing.createHold({
        tenantId: 'tnt_a',
        sessionId: 'sess_4',
        paymentMethodId: 'pm_bad',
        amountMinor: 500,
        currency: 'USD',
      }),
    ).rejects.toThrow('Card declined');
  });

  it('releases requires_action intents and returns captured status if already captured', async () => {
    const payments = new MemoryPaymentAdapter({
      requiresAction: (input) => input.paymentMethodId === 'pm_3ds',
    });

    const waiting = await payments.capture({
      tenantId: 'tnt_a',
      sessionId: 'sess_3ds_cancel',
      paymentMethodId: 'pm_3ds',
      amountMinor: 1200,
      currency: 'USD',
    });
    expect(waiting.status).toBe('requires_action');

    const canceled = await payments.releaseHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_3ds_cancel',
      paymentIntentId: waiting.id,
      reason: 'requires_action_timeout',
    });
    expect(canceled.status).toBe('released');
    expect(canceled.clientSecret).toBeUndefined();
    expect(() => payments.completeCustomerAction('tnt_a', waiting.id, 'succeeded')).toThrow(
      KinetikError,
    );

    const captured = await payments.capture({
      tenantId: 'tnt_a',
      sessionId: 'sess_already_captured',
      paymentMethodId: 'pm_ok',
      amountMinor: 900,
      currency: 'USD',
    });
    expect(captured.status).toBe('captured');

    const releaseResult = await payments.releaseHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_already_captured',
      paymentIntentId: captured.id,
      reason: 'requires_action_timeout',
    });
    expect(releaseResult.status).toBe('captured');
    expect((await payments.getPaymentIntent('tnt_a', captured.id))?.status).toBe('captured');
  });

  it('caps capture at authorized hold and reports shortfallMinor by default', async () => {
    const payments = new MemoryPaymentAdapter({
      now: () => '2026-12-24T12:00:00Z',
    });

    const hold = await payments.createHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_shortfall_default',
      amountMinor: 1000,
      currency: 'USD',
      paymentMethodId: 'pm_card',
    });

    const captured = await payments.capture({
      tenantId: 'tnt_a',
      sessionId: 'sess_shortfall_default',
      paymentIntentId: hold.id,
      amountMinor: 1500,
      currency: 'USD',
    });

    expect(captured.status).toBe('captured');
    expect(captured.capturedAmountMinor).toBe(1000);
    expect(captured.shortfallMinor).toBe(500);

    const strictPayments = new MemoryPaymentAdapter({
      onExceededHold: 'fail',
      now: () => '2026-12-24T12:00:00Z',
    });
    const holdStrict = await strictPayments.createHold({
      tenantId: 'tnt_a',
      sessionId: 'sess_strict_default',
      amountMinor: 1000,
      currency: 'USD',
      paymentMethodId: 'pm_card',
    });
    await expect(
      strictPayments.capture({
        tenantId: 'tnt_a',
        sessionId: 'sess_strict_default',
        paymentIntentId: holdStrict.id,
        amountMinor: 1500,
        currency: 'USD',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_INCREMENT_UNAVAILABLE' });
  });

  it('provisions deterministic payment customer id via ensureCustomer', async () => {
    const payments = new MemoryPaymentAdapter();
    const first = await payments.ensureCustomer({
      tenantId: 'tnt_a',
      customerId: 'cust_1',
      email: 'rider@example.com',
      name: 'Demo Rider',
      idempotencyKey: 'idem_cus_1',
    });
    const second = await payments.ensureCustomer({
      tenantId: 'tnt_a',
      customerId: 'cust_1',
      email: 'rider@example.com',
    });
    const otherTenant = await payments.ensureCustomer({
      tenantId: 'tnt_b',
      customerId: 'cust_1',
    });

    expect(first.provider).toBe('memory');
    expect(first.paymentCustomerId).toMatch(/^cus_mem_/);
    expect(second).toEqual(first);
    expect(otherTenant.paymentCustomerId).toMatch(/^cus_mem_/);
    expect(otherTenant.paymentCustomerId).not.toBe(first.paymentCustomerId);
  });
});

describe('MemoryEventBusAdapter', () => {
  it('delivers events per tenant/session, isolates listener errors, and unsubscribes cleanly', async () => {
    const bus = new MemoryEventBusAdapter();
    const received: string[] = [];

    bus.subscribe('tnt_a', 'sess_1', () => {
      throw new Error('listener boom');
    });
    const unsub = bus.subscribe('tnt_a', 'sess_1', (event) => {
      received.push(event.id);
    });
    bus.subscribe('tnt_b', 'sess_1', (event) => {
      received.push(`wrong:${event.id}`);
    });

    await bus.publish({
      id: 'evt_1',
      type: 'session.transitioned',
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      timestamp: '2026-12-22T12:00:00Z',
      data: { toState: 'PreAuthHold' },
    });

    unsub();
    unsub(); // idempotent unsubscribe

    await bus.publish({
      id: 'evt_2',
      type: 'session.telemetry',
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      timestamp: '2026-12-22T12:00:01Z',
      data: { lat: 37.77, lng: -122.41 },
    });

    expect(received).toEqual(['evt_1']);
    expect(bus.getPublishedEvents('tnt_a', 'sess_1')).toHaveLength(2);
    expect(bus.getPublishedEvents('tnt_b', 'sess_1')).toHaveLength(0);
  });

  it('delivers all tenant session events to subscribeTenant without leaking cross-tenant events', async () => {
    const bus = new MemoryEventBusAdapter();
    const tenantAReceived: string[] = [];
    const tenantBReceived: string[] = [];
    const sess1Received: string[] = [];

    bus.subscribeTenant('tnt_a', () => {
      throw new Error('tenant listener boom');
    });
    bus.subscribeTenant('tnt_a', (event) => {
      event.data.mutated = true;
    });
    const unsubTenantA = bus.subscribeTenant('tnt_a', (event) => {
      expect(event.data.mutated).toBeUndefined();
      tenantAReceived.push(`${event.sessionId}:${event.id}`);
    });
    bus.subscribeTenant('tnt_b', (event) => {
      tenantBReceived.push(`${event.sessionId}:${event.id}`);
    });
    bus.subscribe('tnt_a', 'sess_1', (event) => {
      sess1Received.push(event.id);
    });

    await bus.publish({
      id: 'evt_a1',
      type: 'session.created',
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      timestamp: '2026-12-24T12:00:00Z',
      data: { state: 'Quote' },
    });
    await bus.publish({
      id: 'evt_a2',
      type: 'dispatch.requested',
      tenantId: 'tnt_a',
      sessionId: 'sess_2',
      timestamp: '2026-12-24T12:00:01Z',
      data: { channel: 'drivers' },
    });
    await bus.publish({
      id: 'evt_b1',
      type: 'session.created',
      tenantId: 'tnt_b',
      sessionId: 'sess_1',
      timestamp: '2026-12-24T12:00:02Z',
      data: { state: 'Quote' },
    });

    unsubTenantA();
    unsubTenantA(); // idempotent

    await bus.publish({
      id: 'evt_a3',
      type: 'session.telemetry',
      tenantId: 'tnt_a',
      sessionId: 'sess_1',
      timestamp: '2026-12-24T12:00:03Z',
      data: { speedKmh: 35 },
    });

    expect(tenantAReceived).toEqual(['sess_1:evt_a1', 'sess_2:evt_a2']);
    expect(tenantBReceived).toEqual(['sess_1:evt_b1']);
    expect(sess1Received).toEqual(['evt_a1', 'evt_a3']);
  });

  it('bounds retained events per tenant with maxRetainedEvents and replays via listTenantEventsAfter', async () => {
    const bus = new MemoryEventBusAdapter({ maxRetainedEvents: 3 });

    for (let i = 1; i <= 5; i += 1) {
      await bus.publish({
        id: `evt_a_${i}`,
        type: 'session.telemetry',
        tenantId: 'tnt_a',
        sessionId: 'sess_1',
        timestamp: `2026-12-25T12:00:0${i}Z`,
        data: { seq: i },
      });
    }

    // Events in another tenant must not evict tnt_a's retained history.
    for (let i = 1; i <= 4; i += 1) {
      await bus.publish({
        id: `evt_b_${i}`,
        type: 'session.telemetry',
        tenantId: 'tnt_b',
        sessionId: 'sess_2',
        timestamp: `2026-12-25T12:01:0${i}Z`,
        data: { seq: i },
      });
    }

    expect(bus.getPublishedEvents('tnt_a').map((e) => e.id)).toEqual([
      'evt_a_3',
      'evt_a_4',
      'evt_a_5',
    ]);
    expect(bus.getPublishedEvents('tnt_b').map((e) => e.id)).toEqual([
      'evt_b_2',
      'evt_b_3',
      'evt_b_4',
    ]);

    // Evicted and unknown anchors report truncated: true
    expect(await bus.listTenantEventsAfter('tnt_a', 'evt_a_2')).toEqual({
      events: [],
      truncated: true,
    });
    expect(await bus.listTenantEventsAfter('tnt_a', 'evt_missing')).toEqual({
      events: [],
      truncated: true,
    });

    // Retained anchor replays strictly subsequent events
    const replay = await bus.listTenantEventsAfter('tnt_a', 'evt_a_3');
    expect(replay.truncated).toBe(false);
    expect(replay.events.map((e) => e.id)).toEqual(['evt_a_4', 'evt_a_5']);

    // Caught-up anchor returns empty non-truncated result
    expect(await bus.listTenantEventsAfter('tnt_a', 'evt_a_5')).toEqual({
      events: [],
      truncated: false,
    });

    // Limit marks truncated: true when more events follow
    const limited = await bus.listTenantEventsAfter('tnt_a', 'evt_a_3', { limit: 1 });
    expect(limited.truncated).toBe(true);
    expect(limited.events.map((e) => e.id)).toEqual(['evt_a_4']);

    // Zero retention disables history cleanly
    const zeroBus = new MemoryEventBusAdapter({ maxRetainedEvents: 0 });
    await zeroBus.publish({
      id: 'evt_z_1',
      type: 'session.created',
      tenantId: 'tnt_z',
      sessionId: 'sess_z',
      timestamp: '2026-12-25T12:02:00Z',
      data: {},
    });
    expect(zeroBus.getPublishedEvents('tnt_z')).toEqual([]);
    expect(await zeroBus.listTenantEventsAfter('tnt_z', 'evt_z_1')).toEqual({
      events: [],
      truncated: true,
    });
  });

  it('defaults maxRetainedEvents to 2000', async () => {
    const bus = new MemoryEventBusAdapter();
    for (let i = 1; i <= 2005; i += 1) {
      await bus.publish({
        id: `evt_${i}`,
        type: 'session.telemetry',
        tenantId: 'tnt_default',
        sessionId: 'sess_1',
        timestamp: '2026-12-25T12:00:00Z',
        data: { seq: i },
      });
    }
    const retained = bus.getPublishedEvents('tnt_default');
    expect(retained).toHaveLength(2000);
    expect(retained[0]?.id).toBe('evt_6');
    expect(retained[1999]?.id).toBe('evt_2005');
    expect(await bus.listTenantEventsAfter('tnt_default', 'evt_5')).toEqual({
      events: [],
      truncated: true,
    });
    const replay = await bus.listTenantEventsAfter('tnt_default', 'evt_2003');
    expect(replay.truncated).toBe(false);
    expect(replay.events.map((e) => e.id)).toEqual(['evt_2004', 'evt_2005']);
  });
});
