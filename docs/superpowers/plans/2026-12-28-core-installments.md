# Installments in Kinetik Core: Implementation Plan

**Status (2026-12-30):** tasks 0 to 5 are merged (#46), deployed and released as `core@0.15.0`, `server@0.16.0` and `ui@0.9.0`, except the live Stripe run. Gate B is still open: the live Stripe tests and a MetroRide trip on the deployed API have not been run. Task 6 has not started. Approach: installments go in core, and guests pay the balance themselves in this version. Checked against `Maetek-Technologies/kinetik` `main` at `ab496a5` (2026-12-28).

**Goal:** let one checkout session collect a quoted total in scheduled parts (for example a 50% deposit and a later balance), without changing how the ride share scenario (MetroRide) behaves.

**First user:** a vacation rental pilot ("the resort" below), which today links two sessions per booking.

## 1. Decision

Add one new built-in effect, `COLLECT_INSTALLMENT`. Do not change `CAPTURE_PAYMENT`, `CREATE_PAYMENT_HOLD` or `COLLECT_PAYMENT_SHORTFALL`.

```jsonc
// Review -> DepositPaid
{ "type": "COLLECT_INSTALLMENT", "params": { "installment": "deposit", "percent": 50 } }
// DepositPaid -> PaidInFull
{ "type": "COLLECT_INSTALLMENT", "params": { "installment": "balance", "remainder": true } }
// Review -> PaidInFull (no deposit)
{ "type": "COLLECT_INSTALLMENT", "params": { "installment": "full", "remainder": true } }
```

I first suggested a partial-amount option on `CAPTURE_PAYMENT`. Reading the source changed that: every MetroRide trip ends with `RECALCULATE_FINAL_QUOTE`, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, so an option there would put new branches in the live ride path.

| Alternative | Why not |
| --- | --- |
| Option on `CAPTURE_PAYMENT` | Edits the code every ride runs |
| Reuse the shortfall mechanism | A planned balance would appear as `shortfallMinor` in ride reports and reconciliation, where it means "a driver's fare was under-collected" |
| Keep two linked sessions | Allows a double balance payment and a balance payment after cancellation; both were reproduced in the pilot |

## 2. Behaviour

- **Total:** the server's `context.quotedTotalMinor`. Clients never supply an amount.
- **`percent`:** share of the total, rounded half up, never more than what is outstanding.
- **`remainder`:** total minus everything captured so far, so the parts always add up exactly. An odd total of 86,421 gives 43,211 + 43,210.
- **Refund before the balance is paid:** `remainder` uses the gross captured amount, so a goodwill refund is not billed again.
- **Repeated installment id, or nothing outstanding:** the effect is skipped. It never charges twice.
- **Each part is its own payment intent.** The balance can use a different card, months later.
- **Declines, 3-D Secure, timeouts, idempotency:** same journal and `obtainPayment` path as `CAPTURE_PAYMENT`.
- **Inventory:** the first installment commits the reservation. Later failures do not release it.
- **Refunds:** the existing multi-charge `REFUND_PAYMENT` works unchanged, newest charge first.

### Session context (server-written only)

| Key | Content |
| --- | --- |
| `paymentInstallments` | `[{ id, paymentIntentId, amountMinor }]` |
| `installmentBalanceMinor` | Amount still to collect |

Entries in `context.paymentIntents` keep the existing `kind: 'direct'`. **Do not add an `'installment'` kind:** the published `0.14.1` schema rejects unknown kinds and the server silently drops such entries, so an older instance would ignore those charges when refunding.

### Validation when a workflow is published

1. Exactly one of `percent` or `remainder` (`INVALID_EFFECT_PARAMS`).
2. An installment workflow may not also use `CREATE_PAYMENT_HOLD`, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RELEASE_PAYMENT_HOLD`, `RECALCULATE_FINAL_QUOTE` or `APPLY_CANCELLATION_POLICY` (`INSTALLMENT_MIXED_PAYMENT`). These assume one main payment or a metered total. The rule only looks at workflows that contain the new effect.

The server repeats both checks at run time, before any charge.

## 3. Ride share compatibility

### What must not change

| Area | Guarantee |
| --- | --- |
| Ride workflow | `metroride-config.ts` is not edited; no new workflow version |
| Ride payments | The `CAPTURE_PAYMENT`, hold, shortfall and cancellation cases in `effect-executor.ts` are not edited |
| Custom cancel handler | `metroride_cancel_with_policy` sees the same context and ledger |
| Ride sessions | Never contain the two new context keys |
| Reports | `shortfallMinor` keeps its meaning; no new report fields |
| Storage and adapters | No table, migration or `PaymentAdapter` contract change |
| Stored workflows | Existing versions validate as before |

### What was already tested

I built a throwaway prototype of the effect in a scratch copy and compared it with unmodified `main`.

| Check | Result |
| --- | --- |
| Baseline, unmodified `main` | 1,007 tests pass, 2 live Stripe tests skipped |
| MetroRide's own 15 tests, with the prototype | All pass |
| Golden comparison: trip under the hold, trip over the hold with shortfall and tip, partial refunds, free cancel, late cancel with fee, dispatch timeout, report, payment log | **Byte-identical** once random IDs are normalized |
| All 16 suites, with the prototype | One expected failure: `skills.test.ts` requires each new effect to be documented (task 5) |
| New behaviour: odd totals, second card, concurrent balance payments, payment after cancel, decline, timeout retry, 3-D Secure, refunds, inventory | All 6 prototype tests pass |

**Not tested:** real Stripe, Postgres with the new effect, the publish validation, and the UI change.

### Risks

| Risk | Handling |
| --- | --- |
| **Merging to `main` deploys the live ride API** once CI passes, because `packages/**` changed | Keep all work on one branch. Merge only when gate A below is green |
| Older servers reject a workflow containing the new effect (confirmed on `0.14.1`) | Upgrade every server first, then publish installment workflows |
| Rolling back strands open installment sessions: the old server cannot pay, cancel or refund them | Before rollback, follow `deploy/README.md` and let open installment sessions finish. Rides are unaffected |
| The two new context keys become reserved, so a payload field with the same name stops reaching the context | Neither name occurs anywhere in the repo. State it in the changeset |

## 4. Tasks

Each task starts with a failing test and ends with that package's tests, `pnpm typecheck` and `pnpm lint`.

### Task 0: lock ride behaviour first

- [x] Add `examples/rideshare-reference/tests/payment-golden.test.ts` and its snapshot, generated from **unmodified** `main`, covering the scenarios in the golden comparison above.
- [x] Normalize IDs and sort sessions by creation order. List order varies between runs when timestamps tie.
- [x] Commit this alone. Any later change to the snapshot blocks the merge.

### Task 1: core

- [x] `packages/core/src/workflow/schema.ts`: effect type, strict params, both reserved keys, both publish rules.
- [x] New pure helper `planInstallment(context, params)` returning the amount due. Server and UI both use it, so the displayed and charged amounts cannot differ.
- [x] Tests in `packages/core/tests/workflow.test.ts`: rounding, odd totals, percent sums over 100, repeated ids, mixed effects rejected, MetroRide's effect combination still accepted.

### Task 2: server

- [x] `packages/server/src/services/effect-executor.ts`: new case only. Publish `payment.updated` with `installment` and `installmentBalanceMinor`.
- [x] `packages/server/src/services/transition-runner.ts`: add the effect to `EXTERNAL_EFFECTS` and the keys to `PAYMENT_LEDGER_CONTEXT_KEYS`.
- [x] New `packages/server/tests/installments.test.ts`: the prototype scenarios, plus crash between charge and commit, state timeout while 3-D Secure is waiting, webhook completion, and reconciliation.

### Task 3: adapters (tests only)

- [x] `adapter-postgres`: installment lifecycle and concurrent balance payments on PGlite.
- [x] `payment-stripe`: two independent intents, second one with a different card.
- [ ] Run the live Stripe suite with a test key. The installment test is in `stripe-live.test.ts`; it is skipped without `STRIPE_TEST_SECRET_KEY`.

### Task 4: UI

- [x] `packages/ui/src/checkout-orchestrator.tsx`: the payment step always shows `quotedTotalMinor`, so a guest paying a deposit would see the full price. Show the amount due when the step offers installments; otherwise leave the output unchanged.
- [x] Test both cases, including a ride step.

### Task 5: tooling, docs, release

- [x] `skills/kinetik-workflows/references/effects.md` (required by `skills.test.ts`), `docs/DEVELOPERS_GUIDE.md`, then `generate:docs`; update `CLAUDE.md`.
- [x] CLI: validation and chaos scenarios for a deposit and balance workflow. No CLI source change was needed; plain `simulate` does not run payment effects.
- [x] Changesets: minor for `core`, `server` and `ui`, with the upgrade order. `cli` gets its automatic dependency bump.

### Task 6: move the resort to one session

This happens in the pilot's own repository, after the Kinetik release.

- [ ] Remove the deferred-balance pricing rule, the separate balance product, ruleset and workflow, and the code that links the two sessions.
- [ ] Quote the full stay. Read the plan and 14-day window from the quote's metrics in the existing hold check.
- [ ] Pay both parts with `COLLECT_INSTALLMENT`; simplify refunds and reservation views to one session.
- [ ] Add regression tests for the double balance payment and for payment after cancellation.

## 5. Release gates

**Gate A, before merging to Kinetik `main`:**
1. Golden ride snapshot unchanged, and MetroRide's existing tests pass without edits.
2. All suites, typecheck, lint and build pass.
3. `pnpm --filter @maetek/kinetik-example-rideshare demo` completes.
4. The diff does not touch the hold, capture, shortfall or cancellation cases.

**Gate B, before publishing any installment workflow:**
1. Every server runs the new release.
2. A MetroRide trip succeeds on the deployed API.
3. The live Stripe tests pass.

## 6. Not included

- **Charging the balance automatically.** Stripe direct charges do not save the card today, so this needs a contract and Stripe adapter change plus customer consent. Decided: in this version the guest pays the balance.
- **Calendar deadlines** ("14 days before check-in"). The resort keeps its own watcher.
- **Installments on metered totals**, such as a deposit on a ride.
- **An outstanding-balance column in reports.** The value is on each session.
- **Resort-specific fixes** that do not concern Kinetik.
