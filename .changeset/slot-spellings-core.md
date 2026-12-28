---
"@maetek/kinetik-core": minor
---

Time slots can no longer be oversold by respelling their time (behaviour change): `formatSlotSku` now builds one SKU per instant, so `2026-03-07T18:00:00Z`, `2026-03-07T18:00:00.000Z` and `2026-03-07T10:00:00-08:00` all give `slot:<productId>:2026-03-07T18:00:00.000Z`. Times without a zone keep their clock time, and text that is not a date with a time, such as a slot ID, is only trimmed as before. Build slot SKUs with `formatSlotSku` or `canonicalStockSku` instead of by hand.

Custom storage adapters should implement the new optional `StorageAdapter.mergeStockSpellings?(tenantId, sku)`, which moves stock and reservations stored under other spellings onto the new key. Without it, units sold before the upgrade no longer count towards the capacity of their slot. The helpers `canonicalStockSku`, `datedSlotSkuPrefix`, `DATED_SLOT_SKU_PATTERN` and `planStockMerge` do most of the work.
