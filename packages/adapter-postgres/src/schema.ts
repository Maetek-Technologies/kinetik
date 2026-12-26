import type {
  CheckoutSession,
  CheckoutWorkflow,
  Customer,
  GeoPolygon,
  Product,
  ReservationStatus,
  RuleSet,
  SessionTelemetrySnapshot,
  StoredQuote,
} from '@maetek/kinetik-core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const kinetikProducts = pgTable(
  'kinetik_products',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    slug: text('slug').notNull(),
    active: boolean('active').notNull().default(true),
    definition: jsonb('definition').$type<Product>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    uniqueIndex('kinetik_products_tenant_slug_idx').on(table.tenantId, table.slug),
  ],
);

/** The latest version of each ruleset. */
export const kinetikRuleSets = pgTable(
  'kinetik_rulesets',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    definition: jsonb('definition').$type<RuleSet>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

/** Every version of each ruleset. Rows are never changed, since quotes use them. */
export const kinetikRuleSetVersions = pgTable(
  'kinetik_ruleset_versions',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    version: bigint('version', { mode: 'number' }).notNull(),
    definition: jsonb('definition').$type<RuleSet>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id, table.version] })],
);

/** The latest version of each workflow. */
export const kinetikWorkflows = pgTable(
  'kinetik_workflows',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    definition: jsonb('definition').$type<CheckoutWorkflow>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

/** Every version of each workflow. Rows are never changed, since running sessions use them. */
export const kinetikWorkflowVersions = pgTable(
  'kinetik_workflow_versions',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    version: bigint('version', { mode: 'number' }).notNull(),
    definition: jsonb('definition').$type<CheckoutWorkflow>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id, table.version] })],
);

export const kinetikQuotes = pgTable(
  'kinetik_quotes',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    productId: text('product_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload').$type<StoredQuote>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

export const kinetikSessions = pgTable(
  'kinetik_sessions',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    workflowId: text('workflow_id').notNull(),
    productId: text('product_id').notNull(),
    currentState: text('current_state').notNull(),
    status: text('status').notNull(),
    stateTimeoutAt: timestamp('state_timeout_at', { withTimezone: true }),
    payload: jsonb('payload').$type<CheckoutSession>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('kinetik_sessions_timeout_idx')
      .on(table.tenantId, table.stateTimeoutAt)
      .where(sql`state_timeout_at IS NOT NULL`),
    index('kinetik_sessions_tenant_updated_id_idx').on(
      table.tenantId,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
    index('kinetik_sessions_tenant_created_id_idx').on(
      table.tenantId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('kinetik_sessions_active_operator_idx')
      .on(
        table.tenantId,
        sql`coalesce(${table.payload}->>'operatorId', ${table.payload}->'context'->>'operatorId')`,
      )
      .where(
        sql`${table.status} = 'active' AND coalesce(${table.payload}->>'operatorId', ${table.payload}->'context'->>'operatorId') IS NOT NULL`,
      ),
    index('kinetik_sessions_active_claiming_operator_idx')
      .on(table.tenantId, sql`(${table.payload}->'pendingTransition'->>'claimingOperatorId')`)
      .where(
        sql`${table.status} = 'active' AND ${table.payload}->'pendingTransition'->>'claimingOperatorId' IS NOT NULL`,
      ),
  ],
);

export const kinetikSessionTelemetry = pgTable(
  'kinetik_session_telemetry',
  {
    tenantId: text('tenant_id').notNull(),
    sessionId: text('session_id').notNull(),
    payload: jsonb('payload').$type<SessionTelemetrySnapshot>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.sessionId] })],
);

export const kinetikIdempotencyKeys = pgTable(
  'kinetik_idempotency_keys',
  {
    tenantId: text('tenant_id').notNull(),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    statusCode: integer('status_code').notNull(),
    requestHash: text('request_hash'),
    responseBody: jsonb('response_body').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.scope, table.key] })],
);

export const kinetikStock = pgTable(
  'kinetik_stock',
  {
    tenantId: text('tenant_id').notNull(),
    sku: text('sku').notNull(),
    onHand: integer('on_hand').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.sku] })],
);

export const kinetikReservations = pgTable(
  'kinetik_reservations',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    sku: text('sku').notNull(),
    quantity: integer('quantity').notNull(),
    status: text('status').$type<ReservationStatus>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('kinetik_reservations_active_idx')
      .on(table.tenantId, table.sku)
      .where(sql`status IN ('held', 'locked')`),
  ],
);

export const kinetikGeofences = pgTable(
  'kinetik_geofences',
  {
    tenantId: text('tenant_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    polygon: jsonb('polygon').$type<GeoPolygon>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.code] })],
);

export const kinetikCustomers = pgTable(
  'kinetik_customers',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    status: text('status').notNull().default('active'),
    email: text('email'),
    payload: jsonb('payload').$type<Customer>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('kinetik_customers_tenant_email_idx').on(table.tenantId, sql`lower(${table.email})`),
    index('kinetik_customers_tenant_updated_id_idx').on(
      table.tenantId,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
  ],
);

export const kinetikCustomerIdentities = pgTable(
  'kinetik_customer_identities',
  {
    tenantId: text('tenant_id').notNull(),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    customerId: text('customer_id').notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.provider, table.subject] }),
    index('kinetik_customer_identities_customer_idx').on(table.tenantId, table.customerId),
  ],
);

export const kinetikSchema = {
  kinetikProducts,
  kinetikRuleSets,
  kinetikRuleSetVersions,
  kinetikWorkflows,
  kinetikWorkflowVersions,
  kinetikQuotes,
  kinetikSessions,
  kinetikSessionTelemetry,
  kinetikIdempotencyKeys,
  kinetikStock,
  kinetikReservations,
  kinetikGeofences,
  kinetikCustomers,
  kinetikCustomerIdentities,
} as const;
