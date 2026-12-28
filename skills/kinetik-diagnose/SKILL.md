---
name: kinetik-diagnose
description: Diagnose problems in a Kinetik app - API error codes, stuck or locked orders, wrong or disputed prices, missing charges, orders that do not advance, 404s for orders that exist, and silent live streams - using kinetik replay, kinetik reconcile, session audit records and the read-only kinetik_live_* MCP tools. Use this whenever a Kinetik order, quote, payment or stream behaves unexpectedly, someone pastes a Kinetik error such as TRANSITION_PENDING, SESSION_NOT_FOUND, UNTRUSTED_PRICING_INPUT or QUOTE_INELIGIBLE, or a customer asks why they were charged an amount.
---

# Diagnosing Kinetik problems

Read before acting. A locked order is usually locked because a payment may have gone through, so forcing it forward can charge someone twice.

## Look without changing anything

Connect the live tools with a token for the read-only `auditor` role:

```bash
claude mcp add kinetik -e KINETIK_API_URL=https://api.example.com -e KINETIK_API_TOKEN=<auditor token> -- npx -y @maetek/kinetik-cli mcp
```

| Question | MCP tool | Command line |
| --- | --- | --- |
| Which orders are affected? | `kinetik_live_list_sessions` (filter by `state`, `customerId`) | |
| What state is this order in? | `kinetik_live_get_session` | |
| How was the price made, and what was charged? | `kinetik_live_get_session_audit` | `kinetik replay --url <api> --token <admin token> --session <id> --audit --json` |
| What is stuck across the company? | `kinetik_live_reconcile_preview` | `kinetik reconcile --url <api> --token <token> --dry-run --json` |

An auditor always sees `availableTransitions: []`. That is the role, not the problem. For an ordinary user, that field answers "why is there no button".

## The order does not move

1. Is `pendingPayment` set? The customer must finish 3-D Secure. If they already have, check the webhook.
2. Is it in the reconciliation preview? The outcome says what to do:

   | Outcome | Meaning |
   | --- | --- |
   | `dry_run_would_resume` | The sweeper will finish it. If it stays, no sweeper is running |
   | `awaiting_customer_action` | 3-D Secure |
   | `skipped_leased` | Running now, or crashed in the last 2 minutes. Wait |
   | `resume_failed` | Read `reason`. Often a failing custom effect or provider |
   | `requires_manual_reconciliation` | Older than 20 hours. Compare with Stripe by hand |
3. Past its timeout? Timeouts need a sweep. Is `startSweeper()` called, and is this tenant in `tenantIds`?
4. Did the workflow get fixed after the order started? The order still follows its old version.
5. Otherwise read `history` for the last event, and check roles and guards on the next one.

## The price looks wrong

1. Get the audit record. Compare `quote`, `finalPricing` and `settlement`.
2. Read `trace`: for each rule, whether it matched, with expected and actual values. `actual` missing means the fact was never supplied: a misspelled path, or `resolvePricingContext` does not return it.
3. Match the symptom:

| Symptom | Cause |
| --- | --- |
| A metered order charged the estimate | The payload key was not `actualDistanceMiles`, `actualDurationMinutes` or `actualMetrics`. `operatorMetricsApplied` in the effect result says so |
| Surge at the wrong hours | `hourOfDay` in UTC, or `between` including its end |
| Price unchanged after publishing | The order or quote was made before. It keeps its version |
| The card statement shows more than the price | A hold with a buffer, not yet settled |
| Two charges on one order | Hold plus shortfall, normal if they add up to `finalChargeMinor`. Look at `context.paymentIntents` |
| Charged less than the price | `paymentShortfallMinor`: the hold was too small and the rest was not collected |

To see what an order would cost with other rules: `kinetik replay ... --candidate rules-v2.json`.

## Error codes

| Code | Usual cause | Fix |
| --- | --- | --- |
| `400 MISSING_TENANT` | Public request without a tenant | Set `tenantId` on the client |
| `401 UNAUTHORIZED` | Token missing, expired, or with the wrong issuer or audience | Return a fresh token from `getAuthToken` |
| `403 TENANT_MISMATCH` | The client's `tenantId` differs from the token's | Use the same tenant |
| `403 UNTRUSTED_PRICING_INPUT` | A customer or operator sent `metrics`, `environment` or `customer` | Add `resolvePricingContext`. Do not turn on `allowClientPricingContext` |
| `403 UNAUTHORIZED_ACTOR` | The role is not in `allowedActors` | Use the right account, or change the workflow |
| `404 SESSION_NOT_FOUND` | Often it exists, but this user may not see it: another customer's, another operator's, or refused by `authorizeSession` | Check as `admin` |
| `409 ILLEGAL_TRANSITION` | The event does not exist in the current state | The order moved on. Reload |
| `409 SESSION_CONFLICT`, `TRANSITION_IN_PROGRESS`, `REQUEST_IN_PROGRESS` | Two requests at once | Wait briefly, reload, try again |
| `409 TRANSITION_PENDING` | An earlier event is unfinished | Send **that** event again, or sweep |
| `409 SESSION_TRANSITION_IN_PROGRESS` | Tagging an order during a transition | Tag again later |
| `409 OUT_OF_STOCK` | None left, or stock was never set for the SKU | `admin.setStock` |
| `409 VERSION_CONFLICT` | Someone published first, or the content changed without a higher `version` | Merge with the live version |
| `422 QUOTE_INELIGIBLE` | An eligibility rule rejected it. `details.rejections` says which | If everything is rejected, a geofence or metric is missing |
| `422 INVALID_METRIC_FACT` | `add_per_unit` on a missing or negative number | Return the metric from the resolver |
| `422 QUOTE_EXPIRED` | Older than 15 minutes | Get a new quote |
| `422 GUARD_FAILED` | A guard refused: wrong person or too late | Read the guard |
| `422 INVALID_TRANSITION_PAYLOAD` | Payload does not match the schema, or an unclear refund amount | Send `refundAmountMinor` or `fullRefund: true` |
| `422 RESERVED_CONTEXT_KEY` | Payload uses a name only the server may write | Rename the field |
| `422 IDEMPOTENCY_KEY_REUSED` | Same key, different request | One new key per user action; reuse it only for retries |
| `MALFORMED_CONDITION` | A rule or guard is not wrapped in `all`, `any` or `not`, or has an unknown operator or key | Fix it at the path shown |
| `500 MISSING_CUSTOM_EFFECT_HANDLER` | No handler registered under `params.name` | Register it, or fix the spelling |
| `500 INTERNAL_ERROR` | Hidden on purpose | Read what `onError` logged |
| `502 PAYMENT_CONFIGURATION_ERROR` | A refused API key, or incremental authorization or overcapture without Stripe's approval | Fix the key, or turn both off |
| `503 PAYMENT_INDETERMINATE` | Result unknown | Send the **same** event again |
| `503 PAYMENT_RATE_LIMITED` | Stripe was too busy. Nothing happened | Send the event again later; the sweeper will not |
| `503 STORAGE_UNHEALTHY` | Database down, or tables missing after an upgrade | Run `bootstrapKinetikSchema` |

## Live updates are missing

- Only for some users, with several instances: the memory event bus is in use. Switch to Redis.
- Stops after an hour or so: `getAuthToken` returns a stored token.
- Arrives in bursts: a proxy buffers the stream.
- Reconnects again and again: storage or `authorizeSession` fails, so the server ends the stream. `onError` has the cause.
- Connected but silent: `@maetek/kinetik-server` before 0.13 left a stream open after such a failure. Upgrade the server and the client.
- A list does not change: lists do not follow events by themselves. Call `refresh()`.

## Repair

Get the user's approval before anything that moves money or changes a live order. State the order, the event and the amount.

1. Prefer the workflow: resend the pending event, or send the staff cancel or refund event.
2. Then a sweep: `POST /v1/admin/sweep`, or `kinetik reconcile` without `--dry-run`.
3. Never edit Kinetik's tables, and never charge or refund directly in Stripe. The two records would disagree from then on.

Afterwards, reproduce the case with `simulate --chaos`, or a test on the memory adapters, so it stays fixed.
