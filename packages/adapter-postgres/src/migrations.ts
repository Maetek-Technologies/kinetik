import { sql } from 'drizzle-orm';
import type { KinetixPostgresDb } from './storage';

export const KINETIX_POSTGIS_EXTENSION_SQL = 'CREATE EXTENSION IF NOT EXISTS postgis;';

export const KINETIX_POSTGRES_SCHEMA_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS kinetix_products (
    tenant_id text NOT NULL,
    id text NOT NULL,
    slug text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kinetix_products_tenant_slug_idx
    ON kinetix_products (tenant_id, slug);`,
  `CREATE TABLE IF NOT EXISTS kinetix_rulesets (
    tenant_id text NOT NULL,
    id text NOT NULL,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetix_workflows (
    tenant_id text NOT NULL,
    id text NOT NULL,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetix_workflow_versions (
    tenant_id text NOT NULL,
    id text NOT NULL,
    version bigint NOT NULL,
    definition jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id, version)
  );`,
  // Workflows saved before versions were kept.
  `INSERT INTO kinetix_workflow_versions (tenant_id, id, version, definition)
    SELECT tenant_id, id, (definition->>'version')::bigint, definition FROM kinetix_workflows
    ON CONFLICT DO NOTHING;`,
  `CREATE TABLE IF NOT EXISTS kinetix_quotes (
    tenant_id text NOT NULL,
    id text NOT NULL,
    product_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetix_sessions (
    tenant_id text NOT NULL,
    id text NOT NULL,
    workflow_id text NOT NULL,
    product_id text NOT NULL,
    current_state text NOT NULL,
    status text NOT NULL,
    payload jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetix_idempotency_keys (
    tenant_id text NOT NULL,
    scope text NOT NULL,
    key text NOT NULL,
    status_code integer NOT NULL,
    request_hash text,
    response_body jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, scope, key)
  );`,
  'ALTER TABLE kinetix_idempotency_keys ADD COLUMN IF NOT EXISTS request_hash text;',
  `CREATE TABLE IF NOT EXISTS kinetix_stock (
    tenant_id text NOT NULL,
    sku text NOT NULL,
    on_hand integer NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, sku)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetix_reservations (
    tenant_id text NOT NULL,
    id text NOT NULL,
    sku text NOT NULL,
    quantity integer NOT NULL,
    status text NOT NULL,
    expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE INDEX IF NOT EXISTS kinetix_reservations_active_idx
    ON kinetix_reservations (tenant_id, sku) WHERE status IN ('held', 'locked');`,
  `CREATE TABLE IF NOT EXISTS kinetix_geofences (
    tenant_id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    polygon jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, code)
  );`,
] as const;

export async function bootstrapKinetixSchema(db: KinetixPostgresDb): Promise<void> {
  for (const statement of KINETIX_POSTGRES_SCHEMA_SQL) {
    await db.execute(sql.raw(statement));
  }
}
