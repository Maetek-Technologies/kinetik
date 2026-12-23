---
'@maetek/kinetik-core': minor
'@maetek/kinetik-server': minor
'@maetek/kinetik-client': minor
'@maetek/kinetik-adapter-memory': minor
'@maetek/kinetik-adapter-postgres': minor
---

Reserve real stock. `RESERVE_INVENTORY` and `RELEASE_INVENTORY` previously only set a flag.

- Stock is tracked per SKU, checked before a customer is charged, and cannot be oversold by concurrent checkouts. Unpaid reservations lapse after 15 minutes.
- New `COMMIT_INVENTORY` effect, `/v1/admin/inventory` endpoints, and `client.admin` stock methods. The catalog endpoint returns `inventory.inStock`.

Breaking changes:

- Workflows with `RESERVE_INVENTORY` fail with `409 OUT_OF_STOCK` for products with `inventoryTracking: true` until their stock is set.
- `StorageAdapter` requires the new stock and reservation methods.
- Postgres: run `bootstrapKinetixSchema` again to add `kinetix_stock` and `kinetix_reservations`.
