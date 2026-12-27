---
"@maetek/kinetik-cli": minor
---

`kinetik validate` and `kinetik_validate_domain` warn with `REFUND_PAYLOAD_TEXT_KEY` when a back-office refund transition takes a free text other than `reason` but does not declare `refundAmountMinor`. As a warning it fails `--strict` (`#160`).
