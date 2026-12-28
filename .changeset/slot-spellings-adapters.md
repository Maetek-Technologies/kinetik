---
"@maetek/kinetik-adapter-memory": minor
"@maetek/kinetik-adapter-postgres": minor
---

Implement `mergeStockSpellings`, which atomically moves the stock and reservations of all spellings of a slot's time onto its canonical SKU. Sold units stay sold, and no schema change is needed.
