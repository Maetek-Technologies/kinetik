---
'@kinetix/core': minor
'@kinetix/server': minor
'@kinetix/client': minor
'@kinetix/adapter-memory': minor
'@kinetix/adapter-postgres': minor
'@kinetix/payment-stripe': minor
---

Prevent customers from setting prices or accessing each other's sessions, and run payment effects at most once.

Breaking changes:

- `StorageAdapter` requires `compareAndSaveSession` and `claimIdempotencyRecord`.
- Customers can no longer send `metrics`, `environment` or `customer` facts with a quote unless the server configures `resolvePricingContext`, and cannot choose a non-default ruleset or workflow.
- Payment fields such as `finalChargeMinor` are rejected in event payloads and `initialContext`.
- Existing sessions without a `customerId` are not accessible to customers.
- Postgres: run `bootstrapKinetixSchema` again to add `kinetix_idempotency_keys.request_hash`.
