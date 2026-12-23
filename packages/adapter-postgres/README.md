# `@maetek/kinetik-adapter-postgres`

Drizzle ORM + PostgreSQL storage adapter for Kinetik with tenant-scoped composite primary keys, JSONB domain payloads, idempotency record persistence, schema bootstrap helpers, and PostGIS geospatial SQL utilities.

Works with any Drizzle `PgDatabase` driver (`node-postgres`, `postgres.js`, Neon WebSocket `neon-serverless`, or PGlite for local/CI tests).

## Capabilities

- Tenant-scoped CRUD and `listSessions` JSONB filtering (`state`, `status`, `customerId`, `operatorId`, `limit`, ordered by `updatedAt DESC`).
- Atomic `compareAndSaveSession`, `claimIdempotencyRecord`, and `applyReservation` operations for multi-process payment and inventory safety.
- Immutable workflow and ruleset version history tables (`kinetik_workflow_versions`, `kinetik_ruleset_versions`) powered by `planWorkflowVersion` and `planRuleSetVersion`.
- Idempotent `bootstrapKinetikSchema(db)` helper (no PostGIS extension required unless you use optional `stContainsPointSql` / `stWithinRadiusKmSql` helpers).

## License

MIT
