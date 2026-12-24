import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  type MemoryPaymentAdapterOptions,
  type MemoryPaymentOperation,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutSession,
  type JsonSchemaObject,
  type KinetikError,
  type PaymentAdapter,
  type PaymentWebhookEvent,
  type WorkflowEffect,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import {
  type KinetikAuthContext,
  type KinetikServerConfig,
  type PendingPayment,
  createKinetikServer,
} from '../src';

export const TENANT = 'tnt_1';
export const PRICE = 12000;
const USERS: Record<string, KinetikAuthContext> = {
  admin: { userId: 'admin', role: 'admin', tenantId: TENANT },
  alice: { userId: 'alice', role: 'customer', tenantId: TENANT },
  bob: { userId: 'bob', role: 'customer', tenantId: TENANT },
  driver: { userId: 'driver', role: 'operator', tenantId: TENANT },
};

export interface Reply {
  status: number;
  replayed: boolean;
  body: {
    data: {
      session: CheckoutSession;
      quote: { id: string; expiresAt: string; result: { totalMinor: number } };
      replayed: boolean;
      pendingPayment: PendingPayment | null;
    };
    error: { code: string; details?: Record<string, unknown> };
  };
}

export function workflow(
  id: string,
  effects: WorkflowEffect[],
  initialEffects: WorkflowEffect[] = [],
  initialContextSchema?: JsonSchemaObject,
) {
  return validateWorkflow({
    id,
    tenantId: TENANT,
    name: id,
    version: 1,
    initialState: 'Cart',
    ...(initialContextSchema ? { initialContextSchema } : {}),
    states: {
      Cart: {
        id: 'Cart',
        label: 'Cart',
        uiStepSchema: { stepType: 'payment_authorization' },
        onEnterEffects: initialEffects,
        transitions: [
          { event: 'PAY', target: 'Paid', allowedActors: ['customer'], effects },
          { event: 'CANCEL', target: 'Cancelled', allowedActors: ['customer'] },
        ],
      },
      Paid: {
        id: 'Paid',
        label: 'Paid',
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
  });
}

export async function setup(
  options: {
    effects?: WorkflowEffect[];
    initialEffects?: WorkflowEffect[];
    initialContextSchema?: JsonSchemaObject;
    fail?: (operation: MemoryPaymentOperation) => KinetikError | Error | null;
    requiresAction?: MemoryPaymentAdapterOptions['requiresAction'];
    paymentOptions?: Omit<MemoryPaymentAdapterOptions, 'requiresAction' | 'shouldFail'>;
    wrapPayments?: (payments: MemoryPaymentAdapter) => PaymentAdapter;
    config?: Partial<KinetikServerConfig>;
  } = {},
) {
  let now = Date.parse('2026-12-22T08:00:00Z');
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({
    ...options.paymentOptions,
    requiresAction: options.requiresAction,
    shouldFail: (operation) => {
      const error = options.fail?.(operation);
      if (error) {
        throw error;
      }
      return null;
    },
  });

  for (const [id, rule] of Object.entries({
    default: { type: 'add_fixed', code: 'ITEM', label: 'Item', amountMinor: PRICE },
    staff: { type: 'add_fixed', code: 'ITEM', label: 'Item', amountMinor: 1 },
    metered: {
      type: 'add_per_unit',
      code: 'KM',
      label: 'Km',
      fact: 'metrics.km',
      rateMinor: 100,
    },
    negative: { type: 'add_fixed', code: 'ITEM', label: 'Item', amountMinor: -5 },
  })) {
    await storage.saveRuleSet(
      TENANT,
      validateRuleSet({
        id,
        tenantId: TENANT,
        name: id,
        version: 1,
        currency: 'USD',
        roundingMode: 'half_even',
        rules: [
          {
            id: 'r',
            name: 'r',
            phase: 'base_rate',
            priority: 1,
            enabled: true,
            conditions: {},
            actions: [rule],
          },
        ],
      }),
    );
  }
  await storage.saveProduct(
    TENANT,
    validateProduct({
      id: 'shoe',
      tenantId: TENANT,
      slug: 'shoe',
      name: 'Shoe',
      archetype: 'physical',
      baseCurrency: 'USD',
      defaultRuleSetId: 'default',
      defaultWorkflowId: 'checkout',
      active: true,
      inputSchema: { type: 'object', properties: {} },
      fulfillmentConfig: { requiresShipping: true, inventoryTracking: true, sku: 'SHOE-1' },
    }),
  );
  for (const id of ['default', 'metered', 'negative']) {
    await storage.saveProduct(
      TENANT,
      validateProduct({
        id,
        tenantId: TENANT,
        slug: id,
        name: id,
        archetype: 'digital',
        baseCurrency: 'USD',
        defaultRuleSetId: id,
        defaultWorkflowId: 'checkout',
        active: true,
        inputSchema: { type: 'object', properties: {} },
        fulfillmentConfig: { deliveryMethod: 'download' },
      }),
    );
  }
  await storage.saveWorkflow(
    TENANT,
    workflow(
      'checkout',
      options.effects ?? [{ type: 'CAPTURE_PAYMENT' }],
      options.initialEffects,
      options.initialContextSchema,
    ),
  );
  await storage.saveWorkflow(TENANT, workflow('free', []));

  const server = createKinetikServer({
    storage,
    payments: options.wrapPayments?.(payments) ?? payments,
    eventBus: new MemoryEventBusAdapter(),
    now: () => new Date(now).toISOString(),
    auth: { verifyRequest: (req) => USERS[req.headers.get('Authorization') ?? ''] ?? null },
    ...options.config,
  });

  async function call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<Reply> {
    const res = await server.app.request(path, {
      method,
      headers: {
        Authorization: user,
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      replayed: res.headers.get('X-Idempotency-Replayed') === 'true',
      body: (await res.json()) as Reply['body'],
    };
  }

  const quote = (body: Record<string, unknown> = {}, user = 'alice') =>
    call(user, 'POST', '/v1/quotes', { productId: 'default', ...body });
  const create = (body: Record<string, unknown>, user = 'alice', key?: string) =>
    call(user, 'POST', '/v1/checkout/sessions', body, key);
  const send = (
    id: string,
    event: string,
    payload: Record<string, unknown> = {},
    user = 'alice',
    key?: string,
  ) => call(user, 'POST', `/v1/checkout/sessions/${id}/events`, { event, payload }, key);
  const get = (id: string, user = 'alice') => call(user, 'GET', `/v1/checkout/sessions/${id}`);
  const confirm = (id: string, user = 'alice') =>
    call(user, 'POST', `/v1/checkout/sessions/${id}/payment/confirm`);
  const webhook = (event: Partial<PaymentWebhookEvent>) =>
    call('', 'POST', '/v1/webhooks/payments', event);
  const session = async () => {
    const quoted = await quote();
    return (await create({ quoteId: quoted.body.data.quote.id })).body.data.session;
  };

  return {
    server,
    storage,
    payments,
    call,
    quote,
    create,
    send,
    session,
    get,
    confirm,
    webhook,
    advance: (seconds: number) => {
      now += seconds * 1000;
    },
    captured: () =>
      payments.listIntents(TENANT).filter((intent) => intent.status === 'captured').length,
  };
}
