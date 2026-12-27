---
"@maetek/kinetik-cli": minor
---

`kinetik validate` and `kinetik_validate_domain` warn with `REFUND_PAYLOAD_SCHEMA` when a back-office `REFUND_PAYMENT` transition accepts any payload: no `payloadSchema`, or `additionalProperties: true` without `refundAmountMinor`. As a warning it fails `--strict` (`#154`).
