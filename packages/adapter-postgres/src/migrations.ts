import { sql } from 'drizzle-orm';
import type { KinetikPostgresDb } from './storage';

export const KINETIK_POSTGIS_EXTENSION_SQL = 'CREATE EXTENSION IF NOT EXISTS postgis;';

export const KINETIK_POSTGRES_SCHEMA_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS kinetik_products (
    tenant_id text NOT NULL,
    id text NOT NULL,
    slug text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kinetik_products_tenant_slug_idx
    ON kinetik_products (tenant_id, slug);`,
  `CREATE TABLE IF NOT EXISTS kinetik_rulesets (
    tenant_id text NOT NULL,
    id text NOT NULL,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_ruleset_versions (
    tenant_id text NOT NULL,
    id text NOT NULL,
    version bigint NOT NULL,
    definition jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id, version)
  );`,
  // Rulesets saved before versions were kept.
  `INSERT INTO kinetik_ruleset_versions (tenant_id, id, version, definition)
    SELECT tenant_id, id, (definition->>'version')::bigint, definition FROM kinetik_rulesets
    ON CONFLICT DO NOTHING;`,
  `CREATE TABLE IF NOT EXISTS kinetik_workflows (
    tenant_id text NOT NULL,
    id text NOT NULL,
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_workflow_versions (
    tenant_id text NOT NULL,
    id text NOT NULL,
    version bigint NOT NULL,
    definition jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id, version)
  );`,
  // Workflows saved before versions were kept.
  `INSERT INTO kinetik_workflow_versions (tenant_id, id, version, definition)
    SELECT tenant_id, id, (definition->>'version')::bigint, definition FROM kinetik_workflows
    ON CONFLICT DO NOTHING;`,
  `CREATE TABLE IF NOT EXISTS kinetik_quotes (
    tenant_id text NOT NULL,
    id text NOT NULL,
    product_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_sessions (
    tenant_id text NOT NULL,
    id text NOT NULL,
    workflow_id text NOT NULL,
    product_id text NOT NULL,
    current_state text NOT NULL,
    status text NOT NULL,
    state_timeout_at timestamptz,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  'ALTER TABLE kinetik_sessions ADD COLUMN IF NOT EXISTS state_timeout_at timestamptz;',
  'ALTER TABLE kinetik_sessions ADD COLUMN IF NOT EXISTS created_at timestamptz;',
  `UPDATE kinetik_sessions
    SET created_at = coalesce((payload->>'createdAt')::timestamptz, updated_at, now())
    WHERE created_at IS NULL;`,
  'ALTER TABLE kinetik_sessions ALTER COLUMN created_at SET DEFAULT now();',
  'ALTER TABLE kinetik_sessions ALTER COLUMN created_at SET NOT NULL;',
  `CREATE INDEX IF NOT EXISTS kinetik_sessions_timeout_idx
    ON kinetik_sessions (tenant_id, state_timeout_at) WHERE state_timeout_at IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS kinetik_sessions_tenant_updated_id_idx
    ON kinetik_sessions (tenant_id, updated_at DESC, id DESC);`,
  `CREATE INDEX IF NOT EXISTS kinetik_sessions_tenant_created_id_idx
    ON kinetik_sessions (tenant_id, created_at DESC, id DESC);`,
  `CREATE INDEX IF NOT EXISTS kinetik_sessions_active_operator_idx
    ON kinetik_sessions (tenant_id, coalesce(payload->>'operatorId', payload->'context'->>'operatorId'))
    WHERE status = 'active' AND coalesce(payload->>'operatorId', payload->'context'->>'operatorId') IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS kinetik_sessions_active_claiming_operator_idx
    ON kinetik_sessions (tenant_id, (payload->'pendingTransition'->>'claimingOperatorId'))
    WHERE status = 'active' AND payload->'pendingTransition'->>'claimingOperatorId' IS NOT NULL;`,
  `CREATE TABLE IF NOT EXISTS kinetik_session_telemetry (
    tenant_id text NOT NULL,
    session_id text NOT NULL,
    payload jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, session_id)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_idempotency_keys (
    tenant_id text NOT NULL,
    scope text NOT NULL,
    key text NOT NULL,
    status_code integer NOT NULL,
    request_hash text,
    response_body jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, scope, key)
  );`,
  'ALTER TABLE kinetik_idempotency_keys ADD COLUMN IF NOT EXISTS request_hash text;',
  `CREATE TABLE IF NOT EXISTS kinetik_stock (
    tenant_id text NOT NULL,
    sku text NOT NULL,
    on_hand integer NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, sku)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_reservations (
    tenant_id text NOT NULL,
    id text NOT NULL,
    sku text NOT NULL,
    quantity integer NOT NULL,
    status text NOT NULL,
    expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE INDEX IF NOT EXISTS kinetik_reservations_active_idx
    ON kinetik_reservations (tenant_id, sku) WHERE status IN ('held', 'locked');`,
  `CREATE TABLE IF NOT EXISTS kinetik_geofences (
    tenant_id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    polygon jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, code)
  );`,
  `CREATE TABLE IF NOT EXISTS kinetik_customers (
    tenant_id text NOT NULL,
    id text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    email text,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
  );`,
  `CREATE INDEX IF NOT EXISTS kinetik_customers_tenant_email_idx
    ON kinetik_customers (tenant_id, lower(email));`,
  `CREATE INDEX IF NOT EXISTS kinetik_customers_tenant_updated_id_idx
    ON kinetik_customers (tenant_id, updated_at DESC, id DESC);`,
  `CREATE TABLE IF NOT EXISTS kinetik_customer_identities (
    tenant_id text NOT NULL,
    provider text NOT NULL,
    subject text NOT NULL,
    customer_id text NOT NULL,
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, provider, subject)
  );`,
  `CREATE INDEX IF NOT EXISTS kinetik_customer_identities_customer_idx
    ON kinetik_customer_identities (tenant_id, customer_id);`,
] as const;

export async function bootstrapKinetikSchema(db: KinetikPostgresDb): Promise<void> {
  for (const statement of KINETIK_POSTGRES_SCHEMA_SQL) {
    await db.execute(sql.raw(statement));
  }
}
