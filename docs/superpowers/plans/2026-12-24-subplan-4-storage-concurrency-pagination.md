# Sub-Plan 4: Storage Concurrency, Version History & Cursor Pagination Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent silent concurrent overwrites of rulesets, workflows, and products via optimistic concurrency, expose version history endpoints for rulesets and workflows, and add stable keyset cursor pagination for sessions and customers plus customer name/email search (Findings #9, #43, #44, #45).

**Architecture:** Add `SaveDefinitionOptions` (`expectedVersion`, `allowAutoIncrement`), `listRuleSetVersions`, `listWorkflowVersions`, `listSessionsPage`, and `listCustomersPage` (with `cursor` and `query`) to `StorageAdapter` in `@maetek/kinetik-core`; implement atomically in `MemoryStorageAdapter` and `PostgresStorageAdapter` (adding keyset indexes in both `schema.ts` and `migrations.ts`); expose HTTP endpoints, `If-Match` / `expectedVersion` handling (`409 VERSION_CONFLICT`), and `KinetikClient` methods.

**Tech Stack:** TypeScript, Drizzle ORM, PGlite, Zod, Hono, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages: only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
- Postgres 1:1 schema parity: every table, column, nullability rule, primary key, and index in `packages/adapter-postgres/src/schema.ts` (Drizzle) must match `packages/adapter-postgres/src/migrations.ts` (idempotent bootstrap SQL), verified by `packages/adapter-postgres/tests/postgres-adapter.test.ts`.
- Payment & CAS safety: optimistic concurrency checks on rulesets, workflows, and products must be atomic across processes in Postgres (transaction / conditional `WHERE`).
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.

## Review Focus

- Two admins loading version 1 of a ruleset concurrently: Admin A saves ($4.00 fee → v2), Admin B submits modified v1 without raising version (or with `expectedVersion: 1` / `If-Match: "1"`) → MUST receive `409 VERSION_CONFLICT` rather than silently creating v3, while re-submitting identical content at `latest.version` stays idempotent (`Task 1`).
- Malformed or tampered base64url `cursor` query parameter (e.g. `?cursor=!!!not-valid`) → MUST return `400 INVALID_CURSOR`, never `500` (`Task 3`).
- Sessions sharing identical `updatedAt` timestamps across a page boundary → keyset tuple `(updatedAt, id) < (cursorUpdatedAt, cursorId)` MUST neither skip nor duplicate rows (`Task 3`).
- `GET /v1/checkout/sessions` when `authorizeSession` filters out rows in a page → server MUST over-fetch / loop storage pages so `nextCursor` does not prematurely return `null` or emit an empty page while authorized rows remain (`Task 3`).
- SQL wildcard characters (`%`, `_`, `\`) inside customer `query` substring search → MUST be escaped in Postgres `ILIKE ... ESCAPE '\'` so `?query=100%` searches literally rather than matching every customer (`Task 4`).

---

### Task 1: Optimistic Concurrency on RuleSets, Workflows & Products (#43)

**Files:**
- Modify: `packages/core/src/products/schema.ts:30-45`
- Modify: `packages/core/src/primitives/versioning.ts:1-32`
- Modify: `packages/core/src/adapters/contracts.ts:55-90`
- Modify: `packages/adapter-memory/src/storage.ts:50-160`
- Modify: `packages/adapter-postgres/src/storage.ts:110-290`
- Modify: `packages/server/src/errors.ts:120-165`
- Modify: `packages/server/src/kinetik.ts:648-697`
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts`
- Test: `packages/core/tests/workflow-versioning.test.ts`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`
- Test: `packages/server/tests/admin-concurrency.test.ts` (Create)

**Interfaces:**
- Consumes: `canonicalJson`, `ProductBaseSchema`, `RuleSet`, `CheckoutWorkflow`.
- Produces:
  - `ProductBaseSchema.version: z.number().int().positive().default(1)`.
  - `SaveDefinitionOptions = { expectedVersion?: number | null; allowAutoIncrement?: boolean }`.
  - `planRuleSetVersion(latest, next, options?)` & `planWorkflowVersion(latest, next, options?)` throwing `KinetikError('VERSION_CONFLICT')` on mismatch or stale version submission.
  - `StorageAdapter.saveProduct/saveRuleSet/saveWorkflow` accepting optional `options?: SaveDefinitionOptions`.
  - HTTP `If-Match` header / `body.expectedVersion` parsing and `ETag: "<version>"` response header on `POST /v1/admin/{products,rulesets,workflows}`.

- [ ] **Step 1: Write failing tests across core, postgres, and server**

Add tests:
- `core/tests/workflow-versioning.test.ts`:
  - `throws VERSION_CONFLICT when expectedVersion does not match latest version`.
  - `throws VERSION_CONFLICT when changed content is submitted with version <= latest.version unless allowAutoIncrement is true`.
  - `stays idempotent when identical content is submitted at latest.version`.
- `adapter-postgres/tests/postgres-adapter.test.ts`:
  - `rejects stale concurrent saveRuleSet, saveWorkflow, and saveProduct with VERSION_CONFLICT`.
- `server/tests/admin-concurrency.test.ts`:
  - `prevents two admins from silently overwriting pricing rules via If-Match or stale version` (Admin A publishes v2, Admin B gets `409 VERSION_CONFLICT` with `If-Match: "1"` or body `version: 1`, response includes `ETag: "2"` for Admin A).

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-core exec vitest run tests/workflow-versioning.test.ts && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/admin-concurrency.test.ts`
Expected: FAIL on all new tests.

- [ ] **Step 3: Implement optimistic concurrency across core, adapters, server, and client**

- In `packages/core/src/products/schema.ts`: add `version: z.number().int().positive().default(1)` to `ProductBaseSchema`.
- In `packages/core/src/primitives/versioning.ts`: accept optional `options?: SaveDefinitionOptions`. Enforce: `expectedVersion === null || expectedVersion === 0` requires `latest === null`; `typeof expectedVersion === 'number' && expectedVersion > 0` requires `latest?.version === expectedVersion`; changed content with `next.version <= latest.version && options?.allowAutoIncrement !== true` throws `KinetikError('VERSION_CONFLICT', ...)`.
- In `packages/adapter-memory/src/storage.ts` & `packages/adapter-postgres/src/storage.ts`: pass `options` through `saveRuleSet`, `saveWorkflow`, and `saveProduct` (incrementing product `version` on changed saves and checking `expectedVersion` atomically inside a Postgres transaction / `WHERE` clause).
- In `packages/server/src/errors.ts`: map `VERSION_CONFLICT` to HTTP `409`.
- In `packages/server/src/kinetik.ts`: on `POST /v1/admin/{products,rulesets,workflows}`, parse `If-Match` header (stripping quotes/`W/`) or `body.expectedVersion` and `body.allowAutoIncrement`; set `ETag: "${saved.version}"` on response.
- In `packages/client/src/client.ts`: accept optional `expectedVersion` / `allowAutoIncrement` in `admin.saveProduct/saveRuleSet/saveWorkflow`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/adapter-postgres packages/server packages/client
git commit -m "feat(core,adapters,server,client): enforce optimistic concurrency on rulesets, workflows, and products"
```

---

### Task 2: RuleSet & Workflow Version History Endpoints (#44)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:65-95`
- Modify: `packages/adapter-memory/src/storage.ts:105-160`
- Modify: `packages/adapter-postgres/src/storage.ts:200-310`
- Modify: `packages/server/src/kinetik.ts:670-700`
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`
- Test: `packages/server/tests/admin-concurrency.test.ts`

**Interfaces:**
- Consumes: `kinetikRuleSetVersions`, `kinetikWorkflowVersions`.
- Produces:
  - `StorageAdapter.listRuleSetVersions(tenantId, ruleSetId): Promise<RuleSet[]>` (ordered newest first, `version DESC`).
  - `StorageAdapter.listWorkflowVersions(tenantId, workflowId): Promise<CheckoutWorkflow[]>` (ordered newest first, `version DESC`).
  - `GET /v1/admin/rulesets/:ruleSetId/versions` & `GET /v1/admin/rulesets/:ruleSetId/versions/:version`.
  - `GET /v1/admin/workflows/:workflowId/versions` & `GET /v1/admin/workflows/:workflowId/versions/:version`.
  - `KinetikClient.admin.listRuleSetVersions`, `getRuleSetVersion`, `listWorkflowVersions`, `getWorkflowVersion`.

- [ ] **Step 1: Write failing tests in `packages/adapter-postgres/tests/postgres-adapter.test.ts` and `packages/server/tests/admin-concurrency.test.ts`**

Add tests verifying:
- `listRuleSetVersions` and `listWorkflowVersions` return all stored versions ordered newest first (`[v3, v2, v1]`).
- `GET /v1/admin/rulesets/:id/versions/:version` and workflow equivalent return exact version snapshot, or `404` when ID/version does not exist.
- Non-admin callers receive `403`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/admin-concurrency.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement version history listing across adapters, server, and client**

Implement `listRuleSetVersions` and `listWorkflowVersions` in `MemoryStorageAdapter` and `PostgresStorageAdapter` (`orderBy(desc(version))`), add the 4 admin routes in `packages/server/src/kinetik.ts` (returning `404` when empty/missing, `400` for non-positive-integer `:version`), and expose methods on `KinetikClient.admin`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/adapter-postgres packages/server packages/client
git commit -m "feat(adapters,server,client): add ruleset and workflow version history endpoints"
```

---

### Task 3: Keyset Cursor Pagination for Sessions (#9)

**Files:**
- Create: `packages/core/src/primitives/cursor.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/src/adapters/contracts.ts:38-55, 100-115`
- Modify: `packages/adapter-memory/src/storage.ts:200-245`
- Modify: `packages/adapter-postgres/src/schema.ts:100-125`
- Modify: `packages/adapter-postgres/src/migrations.ts:55-80`
- Modify: `packages/adapter-postgres/src/storage.ts` (`listSessions`, `listSessionsPage`)
- Modify: `packages/server/src/errors.ts:120-165`
- Modify: `packages/server/src/kinetik.ts:1158-1215`
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`
- Test: `packages/server/tests/list-sessions.test.ts`

**Interfaces:**
- Consumes: `CheckoutSession`, `ListSessionsOptions`.
- Produces:
  - `encodeKeysetCursor(updatedAt: string, id: string): string` & `decodeKeysetCursor(cursor: string): { updatedAt: string; id: string }` (throws `KinetikError('INVALID_CURSOR')` on malformed input).
  - `ListSessionsOptions.cursor?: string`, `SessionPage = { sessions: CheckoutSession[]; nextCursor: string | null }`.
  - `StorageAdapter.listSessionsPage(tenantId, options?): Promise<SessionPage>`.
  - Postgres index `kinetik_sessions_tenant_updated_id_idx ON kinetik_sessions (tenant_id, updated_at DESC, id DESC)`.
  - `GET /v1/checkout/sessions?cursor=&limit=` returning `{ sessions, nextCursor }` (looping over storage pages when `authorizeSession` filters rows).

- [ ] **Step 1: Write failing tests in `packages/adapter-postgres/tests/postgres-adapter.test.ts` and `packages/server/tests/list-sessions.test.ts`**

Add tests:
- `paginates 125 sessions without skipping or duplicating rows including tied updatedAt timestamps`.
- `returns 400 INVALID_CURSOR for malformed base64url cursor`.
- `over-fetches past unauthorized rows so nextCursor remains accurate when authorizeSession filters results`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/list-sessions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement cursor helper, composite index, `listSessionsPage`, and route paging**

- Create `packages/core/src/primitives/cursor.ts` using pure base64url JSON encoding (`{ t: updatedAt, i: id }`, no Node `Buffer` dependency so it stays portable) validating ISO timestamp + non-empty `id`; throw `KinetikError('INVALID_CURSOR')` (mapped to HTTP `400`).
- Add `kinetik_sessions_tenant_updated_id_idx` to both `schema.ts` and `migrations.ts`.
- Fetch `limit + 1` rows ordered by `updated_at DESC, id DESC` with `(updated_at, id) < (${cursor.updatedAt}::timestamptz, ${cursor.id})` to determine `nextCursor`.
- In `GET /v1/checkout/sessions`, loop `listSessionsPage` while `visible.length < limit && pageCursor !== null` (capped at a safe batch guard), setting `nextCursor` from the last actually returned visible item when more rows exist.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/list-sessions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/adapter-postgres packages/server packages/client
git commit -m "feat(core,adapters,server,client): add keyset cursor pagination for checkout sessions"
```

---

### Task 4: Customer Cursor Pagination & Substring Search (#45)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:48-60, 145-165`
- Modify: `packages/adapter-memory/src/storage.ts` (`listCustomers`, `listCustomersPage`)
- Modify: `packages/adapter-postgres/src/schema.ts` (`kinetik_customers_tenant_updated_id_idx`)
- Modify: `packages/adapter-postgres/src/migrations.ts` (`kinetik_customers_tenant_updated_id_idx`)
- Modify: `packages/adapter-postgres/src/storage.ts:825-865`
- Modify: `packages/server/src/kinetik.ts:1329-1370`
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`
- Test: `packages/server/tests/customers-auth.test.ts`

**Interfaces:**
- Consumes: `encodeKeysetCursor`, `decodeKeysetCursor` (Task 3).
- Produces:
  - `ListCustomersOptions.cursor?: string`, `ListCustomersOptions.query?: string`.
  - `CustomerPage = { customers: Customer[]; nextCursor: string | null }`.
  - `StorageAdapter.listCustomersPage(tenantId, options?): Promise<CustomerPage>`.
  - `GET /v1/admin/customers?cursor=&query=&limit=` returning `{ customers, nextCursor }`.
  - `KinetikClient.admin.listCustomers(options)` supporting `cursor` and `query`.

- [ ] **Step 1: Write failing tests in `packages/adapter-postgres/tests/postgres-adapter.test.ts` and `packages/server/tests/customers-auth.test.ts`**

Add tests:
- `paginates over 100 customers via cursor without skipping or duplicating`.
- `searches customers case-insensitively by displayName, email, phone, id, and linked identity email`.
- `escapes %, _, and \\ wildcards literally in customer query search` (`?query=100%` matches only the customer containing literal `100%`).
- `returns 400 INVALID_CURSOR for malformed cursor on GET /v1/admin/customers`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/customers-auth.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `listCustomersPage`, search escaping, and composite index**

- Add `kinetik_customers_tenant_updated_id_idx ON kinetik_customers (tenant_id, updated_at DESC, id DESC)` to both `schema.ts` and `migrations.ts`.
- Escape `%`, `_`, and `\` in Postgres `query` pattern via `escapeLikePattern` with `ILIKE ${pattern} ESCAPE '\'`, matching `id`, `email`, `payload->'profile'->>'displayName'`, `payload->'profile'->>'phone'`, and `EXISTS (... kinetik_customers.payload->'identities' ...)`.
- Implement identical case-insensitive substring matching in `MemoryStorageAdapter`.
- Wire `cursor`, `query`, and `nextCursor` in `GET /v1/admin/customers` and `KinetikClient.admin.listCustomers`.

- [ ] **Step 4: Run full workspace verification for Sub-Plan 4**

Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`
Expected: All builds, typecheck, lint, and tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/adapter-postgres packages/server packages/client
git commit -m "feat(adapters,server,client): add customer cursor pagination and escaped substring search"
```
