---
'@maetek/kinetik-core': minor
'@maetek/kinetik-server': minor
'@maetek/kinetik-adapter-memory': minor
'@maetek/kinetik-adapter-postgres': minor
---

`RECALCULATE_FINAL_QUOTE` now uses the pricing rules the customer was quoted under, instead of the current ones.

- Publishing changed ruleset content always creates a new version, even with an unchanged `version` number. Publishing identical content does nothing.

Breaking changes:

- The `version` returned by `saveRuleSet` and `POST /v1/admin/rulesets` can be higher than the one sent.
- `StorageAdapter` requires `getRuleSetVersion`, and `saveRuleSet` must keep earlier versions.
- Postgres: run `bootstrapKinetikSchema` before deploying, to add `kinetik_ruleset_versions` and copy existing rulesets into it.
