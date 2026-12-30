---
name: kinetik-payments
description: Implement money movement in a Kinetik app - payment holds, final capture, tips, overruns and shortfalls, cancellation and no-show fees, deposits, full and partial refunds, 3-D Secure, Stripe setup and webhooks, and safe retries after failures. Use this whenever a Kinetik task touches charging, authorizing, capturing, refunding, paymentMethodId, PaymentIntents, pendingPayment, StripePaymentAdapter or an error such as PAYMENT_ACTION_REQUIRED, PAYMENT_INDETERMINATE or TRANSITION_PENDING. Read it before writing any code that retries a payment.
---

# Payments in Kinetik

Payments are workflow effects. The app never calls Stripe to charge: it sends an event, and the server runs the effect, records it, and can finish it after a crash. Calling Stripe directly breaks that record, so refunds and reports go wrong.

## Choose a pattern

| Situation | Effects |
| --- | --- |
| Price is final, delivered now or booked far ahead | `CAPTURE_PAYMENT` with no hold |
| Price is final, work happens within about 7 days | `CREATE_PAYMENT_HOLD`, later `CAPTURE_PAYMENT` |
| Price changes with usage | `CREATE_PAYMENT_HOLD` with `holdBufferPercent`, then `RECALCULATE_FINAL_QUOTE`, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL` |
| Price is final, paid in parts (deposit, then balance) | `COLLECT_INSTALLMENT` for each part |
| Limited stock | Put `RESERVE_INVENTORY` before the payment effect |

A card hold usually lasts about 7 days and cannot be extended. If the work may start later, capture up front and refund, or take the hold closer to the date.

## Deposit and balance

One session collects the quoted total in parts:

```json
{
  "deposit": { "type": "COLLECT_INSTALLMENT", "params": { "installment": "deposit", "percent": 50 } },
  "balance": { "type": "COLLECT_INSTALLMENT", "params": { "installment": "balance", "remainder": true } }
}
```

- The customer pays the balance themselves. It is not charged automatically, so remind them, and give the state a timeout if an unpaid balance should cancel the order.
- What is still owed is in `context.installmentBalanceMinor`. To show the amount before payment, use `planInstallment(session.context, effect.params)`; do not calculate it yourself.
- Do not mix this with holds or metered prices. Validation refuses it with `INSTALLMENT_MIXED_PAYMENT`.
- `REFUND_PAYMENT` refunds all parts, newest first.
- Needs core 0.15 and server 0.16 on **every** server before you publish such a workflow.

## Charge more than the hold

Ordinary Stripe accounts cannot raise a hold. Leave `autoIncrementAuthorization` and `allowOvercapture` at `false`; turning them on without Stripe's approval makes every hold fail with `502 PAYMENT_CONFIGURATION_ERROR`. Instead:

```json
[
  { "type": "RECALCULATE_FINAL_QUOTE", "params": { "allowOperatorMetrics": true } },
  { "type": "CAPTURE_PAYMENT" },
  { "type": "COLLECT_PAYMENT_SHORTFALL", "params": { "onFailure": "record_shortfall" } }
]
```

- Use a buffer on the hold, `{ "holdBufferPercent": 20 }`, and tell the customer about it.
- `record_shortfall` lets the order finish if the second charge fails. The debt stays in `context.paymentShortfallMinor` and in the reconciliation report. With the default, `fail`, the order stops there.
- If the second charge needs 3-D Secure, it waits up to 15 minutes, then is recorded as owed. The sweeper ends the wait.
- **The hold saves the customer's card** when the workflow contains `COLLECT_PAYMENT_SHORTFALL`, because Stripe refuses a second charge on a new card otherwise. That needs the cardholder's consent, so say it at checkout. `{ "savePaymentMethod": false }` on `CREATE_PAYMENT_HOLD` turns it off; a shortfall on a new card is then only recorded. Without a payment customer the card cannot be saved.
- Without `COLLECT_PAYMENT_SHORTFALL`, the difference is recorded but never collected.

**Metered usage is read from three payload keys only**: `actualDistanceMiles`, `actualDurationMinutes` and `actualMetrics`. Anything else, such as `distanceMiles`, is ignored and the customer pays the estimate.

## Tips

`RECALCULATE_FINAL_QUOTE` reads `tipMinor` from the payload and keeps the metered values from earlier. Recalculate at the end of the work, wait in a state such as `AwaitingTip`, then recalculate and capture when the customer answers. Give that state a timeout that captures without a tip. The `rides` starter in `kinetik-model-domain` does this.

## Cancellation and no-show fees

Put the policy on the product, and `APPLY_CANCELLATION_POLICY` on the transition:

```json
{
  "cancel": { "type": "APPLY_CANCELLATION_POLICY", "params": { "referenceState": "DriverEnRoute" } },
  "noShow": { "type": "APPLY_CANCELLATION_POLICY", "params": { "mode": "no_show", "onEarlyNoShow": "reject" } }
}
```

- It needs an open hold, and never charges more than was authorized. After a capture, use `REFUND_PAYMENT`.
- `cancel` charges only customers by default. Staff and operators cancel for free.
- The free window counts from the hold, or from `referenceState` if given.
- It cannot count back from an appointment. See the bookings reference in `kinetik-model-domain`.
- `waitTimeSource: "client_bounded"` trusts the operator's phone clock, which can be faked. Keep `server` unless offline work requires it. Then review fees where `context.cancellationFeeBasis` is `client_bounded`.

## Refunds

Only `admin` and `system` can choose an amount:

```ts
import { createKinetikClient } from '@maetek/kinetik-client';

const staff = createKinetikClient({
  baseUrl: 'http://localhost:4000',
  tenantId: 'tnt_demo',
  getAuthToken: () => 'admin_token',
});

// Part of it. The key must be exactly refundAmountMinor.
await staff.dispatchEvent('ses_1', {
  event: 'REFUND',
  payload: { refundAmountMinor: 500, reason: 'late arrival' },
});

// All of it. Say so explicitly.
await staff.dispatchEvent('ses_2', { event: 'REFUND', payload: { fullRefund: true } });
```

- **A staff refund with no amount returns everything.** Kinetik refuses payloads that look like they contain an amount under another name, but it cannot catch every wording, such as an amount in the middle of `reason`. It also refuses some harmless reasons that start like an amount (`"Euro 2024 trip"`). Always send `refundAmountMinor` or `fullRefund: true`.
- An amount sent by a customer or operator is ignored: their event refunds in full, or the fixed `amountMinor` set on the effect. Only give customers a refund transition where a full refund is right.
- A refund covers the hold and the shortfall payment together.
- A refund does not restock. Add `RELEASE_INVENTORY` if the goods come back.
- To allow several partial refunds, add a `REFUND` transition from the refunded state to itself.
- Refunding an order where nothing was captured fails with `402 PAYMENT_FAILED`.

## 3-D Secure

Any event with a payment effect can answer `402 PAYMENT_ACTION_REQUIRED`. The order stays in its previous state until the customer authenticates.

```ts
import { KinetikClientError, type KinetikClient } from '@maetek/kinetik-client';
import { loadStripe } from '@stripe/stripe-js';

export async function payWithAuthentication(
  client: KinetikClient,
  sessionId: string,
  paymentMethodId: string,
  stripePublishableKey: string,
) {
  try {
    const result = await client.dispatchEvent(sessionId, {
      event: 'AUTHORIZE_PAYMENT',
      payload: { paymentMethodId },
    });
    return result.session;
  } catch (error) {
    if (!(error instanceof KinetikClientError) || error.code !== 'PAYMENT_ACTION_REQUIRED') {
      throw error;
    }
  }

  const { pendingPayment } = await client.getSession(sessionId);
  if (!pendingPayment?.clientSecret) throw new Error('No payment is waiting for you.');

  const stripe = await loadStripe(stripePublishableKey);
  const outcome = await stripe?.handleNextAction({ clientSecret: pendingPayment.clientSecret });

  // Confirm after a failed challenge too. It clears the failed payment, so another card can be used.
  const confirmed = await client.confirmPayment(sessionId).catch((error: unknown) => {
    if (!outcome?.error) throw error;
    return null;
  });
  if (outcome?.error) throw new Error(outcome.error.message);
  return confirmed?.session ?? null;
}
```

- Only the customer who owns the order receives `clientSecret`. Never log or store it.
- To switch cards or give up, send the next event. The server cancels the waiting payment first.
- In React, use `pendingPayment` and `confirmPayment` from `useCheckoutSession`, or `onPaymentAction` on `CheckoutOrchestrator`.
- **Set up the webhook.** Without it, a customer who authenticates and closes the app has paid, but the order does not move until someone calls `confirmPayment`. The steps are in `kinetik-production`.

## Failures and retries

| Answer | Meaning | Do |
| --- | --- | --- |
| `402 PAYMENT_FAILED` | Declined. Nothing happened | Ask for another card |
| `402 PAYMENT_ACTION_REQUIRED` | Waiting for the customer | The 3-D Secure flow above |
| `503 PAYMENT_INDETERMINATE` | **Unknown.** The card may have been charged | Send the **same event** again. Kinetik reuses the payment key |
| `503 PAYMENT_RATE_LIMITED` | Stripe was too busy. Nothing happened, and Kinetik has forgotten the event | Send it again after a pause, or send any other event. The sweeper will not finish it |
| `409 TRANSITION_PENDING` | An earlier event is unfinished | Send that earlier event again, or let the sweeper finish it |
| `409 TRANSITION_IN_PROGRESS` | Being processed right now | Wait, then read the order |
| `502 PAYMENT_CONFIGURATION_ERROR` | Stripe refused the setup | Check the API key, the adapter options and the account |

**The retry finishes the first request, with its first payload.** If a customer sends a tip of $3, gets `503`, and then sends $10, they are charged $3 and the answer is `200`. After an unknown result, retry the same payload and keep the form locked. Then show the amount from the order, not from the form.

Never answer an unknown result by creating a new order or calling Stripe yourself. That is how customers are charged twice.

Kinetik resumes by itself only for about 20 hours, because Stripe forgets idempotency keys after 24. Older cases are listed as `requires_manual_reconciliation`: check Stripe first, then act.

## Prove it

```bash
npx kinetik simulate --input sim.json --chaos --json
```

By default this times out the first hold and the first capture. Choose your own failures in the input:

```json
{
  "faults": [
    { "operation": "capture", "mode": "capture_authorized_shortfall" },
    { "operation": "createHold", "mode": "declined" }
  ]
}
```

Operations: `createHold`, `capture`, `releaseHold`, `refund`. Modes: `indeterminate_before`, `indeterminate_after`, `declined`, `increment_unavailable`, `increment_declined`, `capture_authorized_shortfall`. Give events a `timestamp` to test fees that depend on time. Workflows with `CUSTOM` effects cannot run in chaos mode, because the CLI has no handlers; test those with the memory adapters (`kinetik-backend`).
