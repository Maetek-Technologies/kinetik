---
"@maetek/kinetik-server": minor
---

Fix overselling of `time_slot_resource` products: a customer could get the full `capacityPerSlot` again by sending the same `slotStart` in another spelling, such as with milliseconds or another UTC offset. All spellings of one instant now share one stock key in `RESERVE_INVENTORY`, `GET /v1/catalog/products/:slug?slotStart=` and the admin inventory routes. Slots sold by earlier versions stay sold: their stock and reservations move to the new key when the slot is next used. The `sku` in responses and effect details is now the canonical one.

Past times and times that are not on your timetable are still accepted. Check them with `resolvePricingContext` and an `eligibility` rule.
