---
"@maetek/kinetik-server": patch
---

A payment provider that refuses the API key (for example a rotated or revoked key) while an interrupted transition is resumed no longer counts as proof that the earlier request did nothing (`#170`). The transition stays pending with `503 PAYMENT_INDETERMINATE` and is finished with the same idempotency keys once the key works. Before, the next attempt used a new key and could make a second hold or charge, or pay a refund twice. A first attempt that is refused still answers `502 PAYMENT_CONFIGURATION_ERROR` and is forgotten.
