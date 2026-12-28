# Digital goods

Starter: `assets/starters/digital`

```text
Checkout -> Issuing -> Delivered -> Refunded
    |          |
    v          v
 Expired    Refunded (could not issue)
```

## Decisions in the starter

- **Payment and delivery are separate steps.** `PAY` captures the money and moves to `Issuing`. Your backend creates the license and sends `LICENSE_ISSUED` as `system`. If it cannot, it sends `ISSUE_FAILED` and the customer is refunded.
- **Why not a `CUSTOM` effect on `PAY`?** An outage in the license system would then hold up a payment that already succeeded. As a separate state, the order waits safely and staff can see it.

## What the app must add

`deliveryMethod` and `maxDownloads` only describe the product. Kinetik does not send keys, host files or count downloads.

A worker finds orders to fulfil. Polling is the reliable part, because an event can be missed while the worker restarts:

```ts
import { createKinetikClient } from '@maetek/kinetik-client';

declare function issueLicense(sessionId: string): Promise<{ id: string }>;

const system = createKinetikClient({
  baseUrl: 'http://localhost:4000',
  tenantId: 'tnt_demo',
  getAuthToken: () => 'system_token', // a token your auth maps to role "system"
});

export async function fulfilPending(): Promise<void> {
  const { sessions } = await system.listSessions({ state: 'Issuing', limit: 50 });
  for (const session of sessions) {
    const license = await issueLicense(session.id); // must return the same license when repeated
    await system.dispatchEvent(
      session.id,
      { event: 'LICENSE_ISSUED', payload: { licenseId: license.id } },
      { idempotencyKey: `issue:${session.id}` },
    );
  }
}
```

- Put a reference in the payload, not the key itself. Payloads are kept in the order's history, which staff and auditors can read.
- `SEND_NOTIFICATION` publishes a `notification.sent` event. It does not send an email. Subscribe to it and call your email provider.
- Subscriptions are not built in. Use Stripe Billing for recurring charges.
