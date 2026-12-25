# `@maetek/kinetik-adapter-postgres`

Drizzle ORM + PostgreSQL storage adapter for Kinetik with tenant-scoped composite primary keys, JSONB domain payloads, keyset cursor pagination, optimistic concurrency version history, idempotency record persistence, schema bootstrap helpers, and PostGIS geospatial SQL utilities.

Works with any Drizzle `PgDatabase` driver (`node-postgres`, `postgres.js`, Neon WebSocket `neon-serverless`, or PGlite for local/CI tests).

## Capabilities

- **Keyset Cursor Pagination, Reporting & Session Filtering:** Tenant-scoped CRUD plus `listSessions`, `listSessionsPage`, `getQuotesByIds`, and SQL-aggregated `summarizeSessions`. `kinetik_sessions` includes a backfilled `created_at` column (from `payload->>'createdAt'`, `updated_at`, or `now()`) and `(tenant_id, created_at DESC, id DESC)` index (`kinetik_sessions_tenant_created_id_idx`), enabling filtering by `state`, `states`, `status`, `customerId`, `operatorId`, `productId`, `hasPendingTransition`, `paymentStatus`, `createdAfter`/`createdBefore`, `updatedAfter`/`updatedBefore`, `dueTimeoutBefore`, `limit`, and `cursor`, ordered by `(updated_at DESC, id DESC)` (`sortBy: 'updatedAt'`, default), `(created_at DESC, id DESC)` (`sortBy: 'createdAt'`), or `state_timeout_at ASC` for due timeout sweeps, returning `{ sessions, nextCursor }`.
- **Customer Profiles, Substring Search & Multi-IdP Linking:** `kinetik_customers` and `kinetik_customer_identities` (`PRIMARY KEY (tenant_id, provider, subject)`) with transactional `saveCustomer`, `getCustomerByIdentity`, `listCustomers` / `listCustomersPage` (`status`, case-insensitive `email`, `provider`, escaped `ILIKE` substring `query` across customer ID, email, `profile.displayName`, `profile.phone`, and linked identity emails, plus `limit` & `cursor` returning `{ customers, nextCursor }`), `linkCustomerIdentity` (`IDENTITY_CONFLICT` protection), and `unlinkCustomerIdentity`.
- **Atomic Payment, Operator Capacity & Inventory Concurrency:** `compareAndSaveSession` (with optional `operatorClaim` enforced under `pg_advisory_xact_lock` using partial active-operator indexes `kinetik_sessions_active_operator_idx` and `kinetik_sessions_active_claiming_operator_idx`, throwing `OPERATOR_AT_CAPACITY` on overflow), `claimIdempotencyRecord`, `ensureStockOnHand`, and transactional `applyReservation` operations for multi-process payment, operator capacity, physical stock, and time-slot capacity safety.
- **Versioned Definitions & Optimistic Concurrency:** Immutable workflow and ruleset version history tables (`kinetik_workflow_versions`, `kinetik_ruleset_versions`) with `listWorkflowVersions`, `getWorkflowVersion`, `listRuleSetVersions`, and `getRuleSetVersion` (backfilling legacy `created_at` column values into `createdAt` when absent from stored JSONB definitions), plus `SaveDefinitionOptions` (`expectedVersion`, `allowAutoIncrement` -> `VERSION_CONFLICT`) powered by `planProductVersion`, `planWorkflowVersion`, and `planRuleSetVersion`.
- **Idempotent Bootstrap & Optional PostGIS:** `bootstrapKinetikSchema(db)` helper (no PostGIS extension required unless you use optional `stContainsPointSql` / `stWithinRadiusKmSql` helpers).

## License

MIT
