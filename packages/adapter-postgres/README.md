# `@maetek/kinetik-adapter-postgres`

Drizzle ORM + PostgreSQL storage adapter for Kinetik with tenant-scoped composite primary keys, JSONB domain payloads, keyset cursor pagination, optimistic concurrency version history, idempotency record persistence, schema bootstrap helpers, and PostGIS geospatial SQL utilities.

Works with any Drizzle `PgDatabase` driver (`node-postgres`, `postgres.js`, Neon WebSocket `neon-serverless`, or PGlite for local/CI tests).

## Capabilities

- **Keyset Cursor Pagination & Session Filtering:** Tenant-scoped CRUD plus `listSessions` and `listSessionsPage` filtering (`state`, `status`, `customerId`, `operatorId`, `hasPendingTransition`, `paymentStatus`, `dueTimeoutBefore`, `limit`, `cursor`) ordered deterministically by `(updated_at DESC, id DESC)` (or `state_timeout_at ASC` for due timeout sweeps) and returning `{ sessions, nextCursor }`.
- **Customer Profiles, Substring Search & Multi-IdP Linking:** `kinetik_customers` and `kinetik_customer_identities` (`PRIMARY KEY (tenant_id, provider, subject)`) with transactional `saveCustomer`, `getCustomerByIdentity`, `listCustomers` / `listCustomersPage` (`status`, case-insensitive `email`, `provider`, escaped `ILIKE` substring `query` across customer ID, email, `profile.displayName`, `profile.phone`, and linked identity emails, plus `limit` & `cursor` returning `{ customers, nextCursor }`), `linkCustomerIdentity` (`IDENTITY_CONFLICT` protection), and `unlinkCustomerIdentity`.
- **Atomic Payment & Inventory Concurrency:** `compareAndSaveSession`, `claimIdempotencyRecord`, `ensureStockOnHand`, and transactional `applyReservation` operations for multi-process payment, physical stock, and time-slot capacity safety.
- **Versioned Definitions & Optimistic Concurrency:** Immutable workflow and ruleset version history tables (`kinetik_workflow_versions`, `kinetik_ruleset_versions`) with `listWorkflowVersions`, `getWorkflowVersion`, `listRuleSetVersions`, and `getRuleSetVersion`, plus `SaveDefinitionOptions` (`expectedVersion`, `allowAutoIncrement` -> `VERSION_CONFLICT`) powered by `planProductVersion`, `planWorkflowVersion`, and `planRuleSetVersion`.
- **Idempotent Bootstrap & Optional PostGIS:** `bootstrapKinetikSchema(db)` helper (no PostGIS extension required unless you use optional `stContainsPointSql` / `stWithinRadiusKmSql` helpers).

## License

MIT
