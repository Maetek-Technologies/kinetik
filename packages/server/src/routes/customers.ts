import {
  type Customer,
  CustomerIdentitySchema,
  CustomerProfileSchema,
  CustomerStatusSchema,
  KinetikValidationError,
  SavedAddressSchema,
  decodeKeysetCursor,
  validateCustomer,
} from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireAdmin, requireAdminRead, requireNotAuditor } from '../http/guards';
import { readJsonBody, readOptionalJsonBody, success } from '../http/request-parsing';

/** Customer self-service and admin customer routes. */
export function registerCustomerRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Customer self-service routes
  app.get('/v1/customers/me', async (c) => {
    const auth = c.get('auth');
    const customerId = auth.customerId ?? auth.userId;
    let customer = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    if (!customer && auth.role === 'customer') {
      const timestamp = deps.now();
      customer = await deps.config.storage.saveCustomer(auth.tenantId, {
        id: customerId,
        tenantId: auth.tenantId,
        status: 'active',
        profile: {},
        identities: auth.identity
          ? [
              {
                provider: auth.identity.provider,
                subject: auth.identity.subject,
                linkedAt: timestamp,
              },
            ]
          : [],
        attributes: {},
        paymentCustomers: {},
        savedAddresses: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
    if (!customer) {
      throw new HttpError(404, 'CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }
    return c.json(success({ customer }));
  });

  app.patch('/v1/customers/me', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    const body = await readJsonBody(c);
    const forbiddenFields = [
      'attributes',
      'status',
      'paymentCustomers',
      'identities',
      'tenantId',
      'id',
    ];
    const attempted = forbiddenFields.filter((field) => Object.hasOwn(body, field));
    if (attempted.length > 0) {
      throw new HttpError(
        403,
        'FORBIDDEN_FIELD',
        `Customers cannot modify server-managed fields: ${attempted.join(', ')}`,
      );
    }

    const customerId = auth.customerId ?? auth.userId;
    const existing = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    const timestamp = deps.now();
    const base: Customer = existing ?? {
      id: customerId,
      tenantId: auth.tenantId,
      status: 'active',
      profile: {},
      identities: auth.identity
        ? [
            {
              provider: auth.identity.provider,
              subject: auth.identity.subject,
              linkedAt: timestamp,
            },
          ]
        : [],
      attributes: {},
      paymentCustomers: {},
      savedAddresses: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const nextProfile = Object.hasOwn(body, 'profile')
      ? CustomerProfileSchema.safeParse(body.profile)
      : null;
    if (nextProfile && !nextProfile.success) {
      throw new KinetikValidationError(
        'Invalid customer profile',
        nextProfile.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      );
    }

    const nextAddresses = Object.hasOwn(body, 'savedAddresses')
      ? SavedAddressSchema.array().safeParse(body.savedAddresses)
      : null;
    if (nextAddresses && !nextAddresses.success) {
      throw new KinetikValidationError(
        'Invalid saved addresses',
        nextAddresses.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      );
    }

    const updated: Customer = {
      ...base,
      profile: nextProfile ? nextProfile.data : base.profile,
      savedAddresses: nextAddresses ? nextAddresses.data : base.savedAddresses,
      updatedAt: timestamp,
    };
    const saved = await deps.config.storage.saveCustomer(auth.tenantId, updated);
    return c.json(success({ customer: saved }));
  });

  app.post('/v1/customers/me/payment-customer', async (c) => {
    const auth = c.get('auth');
    requireNotAuditor(auth);
    await readOptionalJsonBody(c);
    const customerId = auth.customerId ?? auth.userId;
    const existing = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    if (!existing && auth.role !== 'customer') {
      throw new HttpError(404, 'CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }
    if (existing?.status === 'suspended') {
      throw new HttpError(403, 'CUSTOMER_SUSPENDED', `Customer "${customerId}" is suspended`);
    }
    const ensured = await deps.catalog.ensureCustomerPaymentProfile(
      auth.tenantId,
      customerId,
      existing,
      {
        createIfMissing: auth.role === 'customer',
        defaultIdentities: auth.identity
          ? [
              {
                provider: auth.identity.provider,
                subject: auth.identity.subject,
                linkedAt: deps.now(),
              },
            ]
          : [],
        idempotencyKey: c.req.header('Idempotency-Key'),
      },
    );
    return c.json(success(ensured));
  });

  // Admin customer & multi-IdP identity linking routes
  app.get('/v1/admin/customers', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);

    const statusRaw = c.req.query('status')?.trim() || undefined;
    if (statusRaw !== undefined) {
      const parsedStatus = CustomerStatusSchema.safeParse(statusRaw);
      if (!parsedStatus.success) {
        throw new HttpError(
          400,
          'INVALID_QUERY',
          'Query parameter "status" must be "active" or "suspended"',
        );
      }
    }

    const limitRaw = c.req.query('limit')?.trim() || undefined;
    let limit = 50;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new HttpError(
          400,
          'INVALID_QUERY',
          'Query parameter "limit" must be a positive integer',
        );
      }
      limit = Math.min(parsed, 100);
    }

    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor !== undefined && rawCursor !== '' ? rawCursor : undefined;
    if (cursor !== undefined) {
      decodeKeysetCursor(cursor);
    }

    const page = await deps.config.storage.listCustomersPage(auth.tenantId, {
      status: statusRaw as Customer['status'] | undefined,
      email: c.req.query('email')?.trim() || undefined,
      provider: c.req.query('provider')?.trim() || undefined,
      query: c.req.query('query')?.trim() || undefined,
      limit,
      cursor,
    });
    return c.json(success({ customers: page.customers, nextCursor: page.nextCursor }));
  });

  app.post('/v1/admin/customers', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readJsonBody(c);
    const timestamp = deps.now();

    const customer = validateCustomer({
      id: typeof body.id === 'string' ? body.id : deps.generateId('cust'),
      tenantId: auth.tenantId,
      status: body.status ?? 'active',
      profile: body.profile ?? {},
      identities: body.identities ?? [],
      attributes: body.attributes ?? {},
      paymentCustomers: body.paymentCustomers ?? {},
      savedAddresses: body.savedAddresses ?? [],
      createdAt: typeof body.createdAt === 'string' ? body.createdAt : timestamp,
      updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : timestamp,
    });
    const saved = await deps.config.storage.saveCustomer(auth.tenantId, customer);
    return c.json(success({ customer: saved }), 201);
  });

  app.get('/v1/admin/customers/:customerId', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const customerId = c.req.param('customerId');
    const customer = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    if (!customer) {
      throw new HttpError(404, 'CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }
    return c.json(success({ customer }));
  });

  app.patch('/v1/admin/customers/:customerId', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const customerId = c.req.param('customerId');
    const existing = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    if (!existing) {
      throw new HttpError(404, 'CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }
    const body = await readJsonBody(c);
    const customer = validateCustomer({
      ...existing,
      ...(Object.hasOwn(body, 'status') ? { status: body.status } : {}),
      ...(Object.hasOwn(body, 'profile') ? { profile: body.profile } : {}),
      ...(Object.hasOwn(body, 'attributes') ? { attributes: body.attributes } : {}),
      ...(Object.hasOwn(body, 'paymentCustomers')
        ? { paymentCustomers: body.paymentCustomers }
        : {}),
      ...(Object.hasOwn(body, 'savedAddresses') ? { savedAddresses: body.savedAddresses } : {}),
      id: existing.id,
      tenantId: auth.tenantId,
      createdAt: existing.createdAt,
      updatedAt: deps.now(),
    });
    const saved = await deps.config.storage.saveCustomer(auth.tenantId, customer);
    return c.json(success({ customer: saved }));
  });

  app.post('/v1/admin/customers/:customerId/identities', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const customerId = c.req.param('customerId');
    const body = await readJsonBody(c);
    const parsed = CustomerIdentitySchema.safeParse({
      ...body,
      linkedAt: typeof body.linkedAt === 'string' ? body.linkedAt : deps.now(),
    });
    if (!parsed.success) {
      throw new KinetikValidationError(
        'Invalid customer identity',
        parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      );
    }
    const customer = await deps.config.storage.linkCustomerIdentity(
      auth.tenantId,
      customerId,
      parsed.data,
    );
    return c.json(success({ customer }));
  });

  app.delete('/v1/admin/customers/:customerId/identities/:provider/:subject', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const customerId = c.req.param('customerId');
    const provider = c.req.param('provider');
    const subject = c.req.param('subject');
    const customer = await deps.config.storage.unlinkCustomerIdentity(
      auth.tenantId,
      customerId,
      provider,
      subject,
    );
    return c.json(success({ customer }));
  });

  app.post('/v1/admin/customers/:customerId/payment-customer', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    await readOptionalJsonBody(c);
    const customerId = c.req.param('customerId');
    const existing = await deps.config.storage.getCustomerById(auth.tenantId, customerId);
    if (!existing) {
      throw new HttpError(404, 'CUSTOMER_NOT_FOUND', `Customer "${customerId}" not found`);
    }
    const ensured = await deps.catalog.ensureCustomerPaymentProfile(
      auth.tenantId,
      customerId,
      existing,
      {
        createIfMissing: false,
        idempotencyKey: c.req.header('Idempotency-Key'),
      },
    );
    return c.json(success(ensured));
  });
}
