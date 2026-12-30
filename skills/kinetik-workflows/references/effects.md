# Effects

Every parameter is optional, except those of `COLLECT_INSTALLMENT`. An unknown parameter fails validation, except on the three open effects at the end.

## Payment

| Effect | Parameters | What it does |
| --- | --- | --- |
| `CREATE_PAYMENT_HOLD` | `holdBufferPercent` (0-500), `autoProvisionCustomer`, `savePaymentMethod` | Authorizes the quoted total plus the buffer. Needs `paymentMethodId` in the payload or context. Saves the card for a second charge if the workflow contains `COLLECT_PAYMENT_SHORTFALL`, unless `savePaymentMethod` is `false` |
| `CAPTURE_PAYMENT` | `autoProvisionCustomer` | Captures the hold, or charges at once if there is none. The amount is the recalculated final charge, else the quoted total. Marks reserved stock as sold |
| `COLLECT_PAYMENT_SHORTFALL` | `onFailure` (`fail`, `record_shortfall`), `onRequiresAction` (`wait`, `record_shortfall`), `requiresActionTimeoutSeconds`, `autoProvisionCustomer` | Charges what the hold did not cover as a second payment. Skipped if nothing is missing. Put it right after `CAPTURE_PAYMENT` |
| `COLLECT_INSTALLMENT` | `installment`, `percent` (above 0, up to 100), `remainder` (`true`), `autoProvisionCustomer` | Charges one part of the quoted total as its own payment. Needs a name in `installment` and exactly one of `percent` or `remainder`. Skipped if that installment was already collected. Cannot share a workflow with holds, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RECALCULATE_FINAL_QUOTE` or `APPLY_CANCELLATION_POLICY`. Needs core 0.15 and server 0.16 |
| `RELEASE_PAYMENT_HOLD` | `reason` | Releases the hold. Does not free stock at once; add `RELEASE_INVENTORY` |
| `APPLY_CANCELLATION_POLICY` | `mode` (`cancel`, `no_show`), `chargeActors`, `referenceState`, `freeWindowSeconds`, `feeMinor`, `noShowFeeMinor`, `noShowWaitSeconds`, `onEarlyNoShow` (`release`, `reject`), `waitTimeSource` (`server`, `client_bounded`), `maxClockDriftSeconds` (0-300), `reason` | Charges a fee from the hold, or releases it. Needs a hold. Defaults come from the product's `cancellationPolicy` |
| `REFUND_PAYMENT` | `amountMinor`, `reason` | Refunds everything, or `refundAmountMinor` from a staff payload. Fails if nothing was captured |
| `RECALCULATE_FINAL_QUOTE` | `allowOperatorMetrics`, `enforceEligibility`, `metadata` | Reprices with actual usage and adds `tipMinor`. Moves no money; follow it with `CAPTURE_PAYMENT` |

`allowOperatorMetrics`: operators may send usage unless this is `false`. Set it explicitly either way, because `true` also turns on a check for misnamed payload keys.

## Operator

| Effect | Parameters | What it does |
| --- | --- | --- |
| `ASSIGN_OPERATOR` | `operatorId`, `allowReassign` | Assigns the caller if they are an operator, else the payload's `operatorId`. `allowReassign: false` stops staff from replacing someone |
| `UNASSIGN_OPERATOR` | none | Clears the operator and their last position |

## Stock

| Effect | Parameters | What it does |
| --- | --- | --- |
| `RESERVE_INVENTORY` | `ttlSeconds` (default 900), `slotStart` | Holds the quoted quantity, or fails with `409 OUT_OF_STOCK`. Skipped for products that do not track stock |
| `COMMIT_INVENTORY` | none | Marks as sold without a payment |
| `RELEASE_INVENTORY` | none | Frees reserved units, or puts sold units back |

Put `RESERVE_INVENTORY` before the payment effect, so nobody is charged for something that is gone.

## Open effects (parameters are not checked)

| Effect | What it does |
| --- | --- |
| `EMIT_DISPATCH_EVENT` | Publishes `dispatch.requested` on the event bus |
| `SEND_NOTIFICATION` | Publishes `notification.sent` with your parameters. Your code sends the email or push message |
| `CUSTOM` | Calls the server handler named in `params.name`. It may run more than once for the same `idempotencyKey` |

Because parameters are not checked here, `"tempalte"` passes validation. Check spelling by hand.
