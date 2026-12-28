---
name: kinetik-frontend
description: Build customer, admin or dispatcher interfaces for a Kinetik app with @maetek/kinetik-client, @maetek/kinetik-react and @maetek/kinetik-ui - quote forms, live prices, checkout, order tracking, order lists, dashboards, reports, theming and kinetik generate screen. Use this whenever a UI calls a Kinetik server, uses useQuote, useCheckoutSession, CheckoutOrchestrator, DynamicProductConfigurator or Kinetik.* components, subscribes to live order updates, or shows stale prices, missing buttons or a dropped stream. For driver, courier and offline apps read kinetik-operator-apps too.
---

# Kinetik frontends

The server decides which actions are possible. The UI draws `availableTransitions` and sends events. If the UI contains its own copy of the workflow rules, it will drift from the server.

## Choose a layer

| Layer | Use when |
| --- | --- |
| `@maetek/kinetik-ui` components | You want a working checkout quickly |
| `@maetek/kinetik-react` hooks | You have your own design system |
| `@maetek/kinetik-client` | Not React, scripts, workers |

Look component props up; do not guess. Use the MCP tool `kinetik_list_components`, or the type definitions.

## Setup

```tsx
import { createKinetikClient } from '@maetek/kinetik-client';
import { KinetikProvider } from '@maetek/kinetik-react';
import { KinetikTargetProvider } from '@maetek/kinetik-ui';
import '@maetek/kinetik-tokens/tokens.css';
import '@maetek/kinetik-ui/styles.css';
import type { ReactNode } from 'react';

declare function getFreshToken(): Promise<string | null>;

// Create the client once, outside components. A new client on each render restarts every stream.
const client = createKinetikClient({
  baseUrl: 'http://localhost:4000',
  tenantId: 'tnt_demo',
  getAuthToken: getFreshToken,
});

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <KinetikProvider client={client} tenantId="tnt_demo">
      <KinetikTargetProvider target="web" brand={{ primary: '#0f766e' }}>
        {children}
      </KinetikTargetProvider>
    </KinetikProvider>
  );
}
```

`getAuthToken` is called for every request and reconnect. Return a fresh token, not one saved at sign-in, or live updates stop when it expires.

## Quote, book, track

```tsx
import { useKinetikClient, useProduct, useQuote } from '@maetek/kinetik-react';
import {
  CheckoutOrchestrator,
  DynamicProductConfigurator,
  QuoteReceiptCard,
} from '@maetek/kinetik-ui';
import { useState } from 'react';

export function Booking({ slug, savedCardId }: { slug: string; savedCardId: string }) {
  const client = useKinetikClient();
  const { product } = useProduct(slug);
  const [inputs, setInputs] = useState<Record<string, unknown>>({});
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { quote, breakdown, rejections, isLoading } = useQuote(slug, inputs, {
    debounceMs: 250,
    enabled: product !== null && sessionId === null,
  });

  if (sessionId) {
    return <CheckoutOrchestrator sessionId={sessionId} defaultPaymentMethodId={savedCardId} />;
  }

  const book = async () => {
    if (!quote) return;
    try {
      const { session } = await client.createSession({ quoteId: quote.id });
      setSessionId(session.id);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Booking failed');
    }
  };

  return (
    <>
      {product ? (
        <DynamicProductConfigurator product={product} values={inputs} onChange={setInputs} hideSubmit />
      ) : null}
      <QuoteReceiptCard breakdown={breakdown} rejections={rejections} isLoading={isLoading} />
      {problem ? <p role="alert">{problem}</p> : null}
      <button type="button" disabled={!quote || isLoading} onClick={book}>
        Book
      </button>
    </>
  );
}
```

- Book with `quote.id`. The price the customer saw is the price they get, for 15 minutes by default. On `QUOTE_EXPIRED`, get a new quote and show the new price before booking.
- For visitors who are not signed in, pass `estimateOnly: true`. It fills `breakdown` but not `quote`, so there is nothing to book until they sign in.
- `quantity` goes in the options of `useQuote`, not in `inputs`.
- The default control for a map field is two number boxes. Replace it with `customFieldComponents`, matched by field name, `x-kinetik-widget` or format.
- Amounts are minor units. Format them with `formatMinorUnits(amountMinor, currency, locale)` from `@maetek/kinetik-ui`.
- Keep `useQuote` disabled until the required fields are filled. Otherwise each keystroke asks for a quote the server refuses.

## CheckoutOrchestrator: when the default step is not enough

It draws a button for each available transition. It handles payment steps, and steps whose events need **no data**. Replace the step (by `stepType`) when:

- an event needs a payload, such as a tip. The default button sends none, and the server answers `422 INVALID_TRANSITION_PAYLOAD`
- you want a map or your own layout

```tsx
import {
  CheckoutOrchestrator,
  type CheckoutStepComponentProps,
  formatMinorUnits,
} from '@maetek/kinetik-ui';

function TipStep({ session, dispatchEvent, isTransitioning }: CheckoutStepComponentProps) {
  const currency = String(session.context.currency ?? 'USD');
  // Set by RECALCULATE_FINAL_QUOTE: the price of the finished trip, before the tip.
  const fareMinor = Number(session.context.finalTotalMinor ?? 0);
  return (
    <div>
      <p>Fare: {formatMinorUnits(fareMinor, currency)}</p>
      {[0, 200, 500].map((tipMinor) => (
        <button
          key={tipMinor}
          type="button"
          disabled={isTransitioning}
          onClick={() => {
            // The orchestrator shows the error.
            dispatchEvent('SUBMIT_TIP', { tipMinor }).catch(() => undefined);
          }}
        >
          {tipMinor === 0 ? 'No tip' : formatMinorUnits(tipMinor, currency)}
        </button>
      ))}
    </div>
  );
}

export function Trip({ sessionId }: { sessionId: string }) {
  return (
    <CheckoutOrchestrator
      sessionId={sessionId}
      customStepComponents={{ post_fulfillment: TipStep }}
      labels={{ transitions: { CANCEL: 'Cancel ride' } }}
    />
  );
}
```

- In the default payment step, every button except an event named exactly `CANCEL` sends `paymentMethodId`. Name the cancel event `CANCEL`.
- Without `defaultPaymentMethodId`, `renderPaymentMethod` or `showPaymentMethodInput`, payment stays disabled. There is no built-in card form; use Stripe Elements to create the payment method.
- For 3-D Secure, pass `onPaymentAction`. See `kinetik-payments`.

## Your own checkout with hooks

`useCheckoutSession(sessionId)` returns `session`, `currentStep`, `availableTransitions`, `pendingPayment`, `quoteSummary`, `latestTelemetry`, `connectionState`, `isTransitioning`, `error`, `dispatchEvent` and `confirmPayment`.

Show a button only if its event is in `availableTransitions`, and disable it while `isTransitioning`. Do not decide from `currentState`: guards and roles matter too. `GUARD_FAILED` or `ILLEGAL_TRANSITION` after a click usually means the order moved on; call `refetch()`.

## Lists, dashboards, reports

- `useCheckoutSessions({ states, status, createdAfter, metadata, limit })` pages through orders with `loadMore()`. The server limits customers to their own orders and operators to theirs.
- Lists do not update by themselves. Call `refresh()` from `useTenantEvents` (staff) or `useOperatorEvents`, or set `pollIntervalMs`. `refresh()` keeps loaded pages; `reset()` returns to the first.
- `client.admin.getSessionReport({ groupBy: 'day', timeZone: 'America/Los_Angeles' })` gives totals per currency. Do not add up pages of orders in the browser. `timeZone` must be a name, not an offset.

## Live updates

- Streams reconnect by themselves and resume where they stopped. Show `connectionState` when it is not `open`, so people know they may be looking at old data.
- Without React: `client.subscribeSession(id, { onEvent, onStateChange })`, and call `close()` when done.
- After a missed connection, trust a fresh read over accumulated events.

## Screens for web, desktop and mobile

```bash
npx kinetik generate screen dispatch-queue --targets web,mobile --json
npx kinetik validate --strict --json
```

This creates shared logic, one component per target and a screen manifest that `validate` checks. Rules it enforces: touch targets of at least 48 px on mobile, no hover-only controls or persistent filter panels on mobile, no floating action button on desktop, and a web fallback for native plugins. Set the target with `KinetikTargetProvider`, and the `Kinetik.*` components (`Page`, `DataGrid`, `Sheet`, `Action`, `StatusBanner`) adapt.
