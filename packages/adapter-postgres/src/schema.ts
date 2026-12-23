import type {
  CheckoutSession,
  CheckoutWorkflow,
  GeoPolygon,
  Product,
  ReservationStatus,
  RuleSet,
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

export const kinetixProducts = pgTable(
  'kinetix_products',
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
    uniqueIndex('kinetix_products_tenant_slug_idx').on(table.tenantId, table.slug),
  ],
);

export const kinetixRuleSets = pgTable(
  'kinetix_rulesets',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    definition: jsonb('definition').$type<RuleSet>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

/** The latest version of each workflow. */
export const kinetixWorkflows = pgTable(
  'kinetix_workflows',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    definition: jsonb('definition').$type<CheckoutWorkflow>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

/** Every version of each workflow. Rows are never changed, since running sessions use them. */
export const kinetixWorkflowVersions = pgTable(
  'kinetix_workflow_versions',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    version: bigint('version', { mode: 'number' }).notNull(),
    definition: jsonb('definition').$type<CheckoutWorkflow>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id, table.version] })],
);

export const kinetixQuotes = pgTable(
  'kinetix_quotes',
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

export const kinetixSessions = pgTable(
  'kinetix_sessions',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    workflowId: text('workflow_id').notNull(),
    productId: text('product_id').notNull(),
    currentState: text('current_state').notNull(),
    status: text('status').notNull(),
    payload: jsonb('payload').$type<CheckoutSession>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.id] })],
);

export const kinetixIdempotencyKeys = pgTable(
  'kinetix_idempotency_keys',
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

export const kinetixStock = pgTable(
  'kinetix_stock',
  {
    tenantId: text('tenant_id').notNull(),
    sku: text('sku').notNull(),
    onHand: integer('on_hand').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.sku] })],
);

export const kinetixReservations = pgTable(
  'kinetix_reservations',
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
    index('kinetix_reservations_active_idx')
      .on(table.tenantId, table.sku)
      .where(sql`status IN ('held', 'locked')`),
  ],
);

export const kinetixGeofences = pgTable(
  'kinetix_geofences',
  {
    tenantId: text('tenant_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    polygon: jsonb('polygon').$type<GeoPolygon>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.code] })],
);

export const kinetixSchema = {
  kinetixProducts,
  kinetixRuleSets,
  kinetixWorkflows,
  kinetixWorkflowVersions,
  kinetixQuotes,
  kinetixSessions,
  kinetixIdempotencyKeys,
  kinetixStock,
  kinetixReservations,
  kinetixGeofences,
} as const;
