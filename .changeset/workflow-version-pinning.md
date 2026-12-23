---
'@maetek/kinetik-core': minor
'@maetek/kinetik-server': minor
'@maetek/kinetik-adapter-memory': minor
'@maetek/kinetik-adapter-postgres': minor
---

Checkouts now finish on the workflow version they started with, instead of switching when a workflow is edited.

- Publishing changed workflow content always creates a new version, even with an unchanged `version` number. Publishing identical content does nothing.

Breaking changes:

- The `version` returned by `saveWorkflow` and `POST /v1/admin/workflows` can be higher than the one sent.
- `StorageAdapter` requires `getWorkflowVersion`, and `saveWorkflow` must keep earlier versions.
- Postgres: run `bootstrapKinetixSchema` before deploying, to add `kinetix_workflow_versions` and copy existing workflows into it.
