---
name: kinetik-operator-apps
description: Build driver, courier, technician or dispatcher apps on Kinetik - job offers and claiming, one-job-at-a-time limits, reassignment, live GPS position, arrival and no-show steps, working offline with a persistent command queue, and Tauri v2 mobile/desktop apps with tauri-plugin-kinetik. Use this whenever a Kinetik task involves operators, drivers, dispatch, ASSIGN_OPERATOR, publishTelemetry, useOperatorEvents, flushOfflineQueue, lost connections in the field, or OPERATOR_AT_CAPACITY and OPERATOR_ALREADY_ASSIGNED errors.
---

# Operator apps on Kinetik

Operators work on the move with a bad connection, and compete for the same jobs. The server settles who gets a job; the app must cope with losing one and with being offline.

## Offers and claiming

```tsx
import { KinetikClientError } from '@maetek/kinetik-client';
import { useCheckoutSessions, useKinetikClient, useOperatorEvents } from '@maetek/kinetik-react';
import { useState } from 'react';

export function Offers({ onClaimed }: { onClaimed: (sessionId: string) => void }) {
  const client = useKinetikClient();
  const [notice, setNotice] = useState<string | null>(null);
  const { sessions, refresh } = useCheckoutSessions({ state: 'FindingDriver', limit: 20 });
  const { connectionState } = useOperatorEvents({
    types: ['dispatch.requested', 'session.transitioned', 'session.unavailable'],
    onEvent: () => {
      refresh().catch(() => undefined);
    },
  });

  const claim = async (sessionId: string) => {
    try {
      await client.dispatchEvent(sessionId, { event: 'CLAIM' });
      onClaimed(sessionId);
    } catch (error) {
      const code = error instanceof KinetikClientError ? error.code : '';
      setNotice(code === 'OPERATOR_AT_CAPACITY' ? 'Finish your current job first.' : 'This job is gone.');
      await refresh();
    }
  };

  return (
    <section>
      {connectionState === 'open' ? null : <p role="status">Reconnecting...</p>}
      {notice ? <p role="alert">{notice}</p> : null}
      {sessions.map((session) => (
        <button key={session.id} type="button" onClick={() => claim(session.id)}>
          {session.quoteSummary?.productSlug ?? 'Job'}
        </button>
      ))}
    </section>
  );
}
```

- Losing a race is normal. The loser gets `409` or `404 SESSION_NOT_FOUND`, because a job taken by someone else is no longer visible to them. Treat both as "gone".
- The operator never sends their own ID. The server uses the signed-in user.
- `session.unavailable` means the job was taken or reassigned. Remove it, and leave its screen if it is open.
- Pickup, drop-off and distance are in `session.quoteSummary.inputs` and `.metrics`.
- Refresh the list on `tenant.snapshot` too. It can also arrive in the middle of a stream, when events were missed.

## Server settings

```ts
import type { KinetikServerConfig } from '@maetek/kinetik-server';

export const operatorSettings: Partial<KinetikServerConfig> = {
  operatorSessionAccess: 'assigned_only', // the default
  maxActiveSessionsPerOperator: 1,
  operatorCapacityExcludeStates: ['AwaitingTip'], // over for the driver, not for the customer
};
```

The limit is enforced across servers. Do not build a check of your own before claiming; two quick taps would pass it.

For central dispatch, allow only `system` and `admin` on the assign event. Your dispatcher listens for `dispatch.requested` and sends the event with `payload: { operatorId }`. It should also look for waiting orders on a schedule, because events can be missed.

## Position

```ts
import type { KinetikClient } from '@maetek/kinetik-client';

export async function sendPosition(client: KinetikClient, sessionId: string, fix: GeolocationPosition) {
  await client.publishTelemetry(sessionId, {
    coordinates: { lat: fix.coords.latitude, lng: fix.coords.longitude },
    ...(fix.coords.heading !== null ? { heading: fix.coords.heading } : {}),
    ...(fix.coords.speed !== null ? { speedKmh: fix.coords.speed * 3.6 } : {}),
    clientTimestamp: new Date(fix.timestamp).toISOString(),
  });
}
```

- Only the assigned operator can send positions. Send one every few seconds while a job is active, and stop when it ends.
- Only the **latest** position is kept. If you need the route, for billing or disputes, store it yourself.
- Customers read it from `latestTelemetry` in `useCheckoutSession`. It is `null` again after a change of operator, until the new one reports.

## Working offline

Put each step in a queue first, then flush. One path for online and offline is simpler and safer than two.

```ts
import {
  type KinetikClient,
  type OfflineCommandQueue,
  createOfflineCommandQueue,
  createTauriOfflineQueueBridge,
  flushOfflineQueue,
  generateIdempotencyKey,
  isTauriRuntime,
} from '@maetek/kinetik-client';
import { invoke } from '@tauri-apps/api/core';

// Without a bridge the queue is in memory only, and a page reload loses it. For a web app that must
// survive reloads, write an OfflineQueueBridge over IndexedDB and pass that instead of undefined.
export const queue: OfflineCommandQueue = createOfflineCommandQueue(
  isTauriRuntime() ? createTauriOfflineQueueBridge(invoke) : undefined,
);

export async function recordStep(sessionId: string, event: string, payload: Record<string, unknown> = {}) {
  await queue.enqueue({
    idempotencyKey: generateIdempotencyKey(), // made once, when the operator taps
    sessionId,
    kind: 'transition',
    event,
    payload,
    createdAt: new Date().toISOString(), // when it happened, not when it is sent
    attempts: 0,
  });
}

let running: Promise<void> | null = null;

/** Call on reconnect, on app resume, after recordStep, and on a timer while anything is queued. */
export function sync(client: KinetikClient, tellOperator: (message: string) => void): Promise<void> {
  running ??= (async () => {
    const result = await flushOfflineQueue(queue, client);
    for (const { command, code } of result.dropped) {
      tellOperator(
        code === 'NO_SHOW_WAIT_NOT_ELAPSED'
          ? 'It is too early to report a no-show. Wait, then report it again.'
          : `The step "${command.event ?? command.kind}" was refused (${code}).`,
      );
    }
  })().finally(() => {
    running = null;
  });
  return running;
}
```

How the flush behaves:

| Case | What happens |
| --- | --- |
| No network, 5xx, or an error page from a proxy | Stops and keeps everything for the next try |
| A step is refused for good, for example the customer cancelled | Drops that step and **the later steps of the same job**; other jobs continue |
| `NO_SHOW_WAIT_NOT_ELAPSED` | Drops only that step, and never retries it |

- **Always show `dropped`.** Otherwise the operator believes a job was recorded when it was not. Then reload the job.
- Steps that need the server's answer should not be queued. Claiming a job offline is meaningless.
- Show steps as "waiting to send" until they are flushed.
- The server records both its own time and the phone's. Fees use the server's time, unless the workflow opts into `client_bounded`; see `kinetik-payments`.

## Tauri v2

The Rust plugin keeps the queue on disk through restarts. It is not on crates.io, so use the Git repository, pinned to a commit:

```toml
[dependencies]
tauri-plugin-kinetik = { git = "https://github.com/Maetek-Technologies/kinetik", rev = "<commit>" }
```

1. Register it in `src-tauri/src/lib.rs`: `.plugin(tauri_plugin_kinetik::init())`.
2. Add `"kinetik:default"` to `permissions` in `src-tauri/capabilities/default.json`. Without it, every call fails as "not allowed".
3. On start, call `getQueueStatus()` on the bridge. If `persistent` is `false`, warn the operator. If `recoveryNotice` is set, the file was damaged: it was saved as a backup, and steps may be missing. The matching event fires before the web view is ready, so asking is the only reliable way.
4. Position, camera and notifications need their own Tauri plugins and permission texts. Keep tokens in secure storage, not in `localStorage`.

## Test

- Two operators claim one job: exactly one wins.
- An operator is replaced while the job is on screen.
- Airplane mode through arrive, start and complete, then reconnect: three steps, in order, with their original times.
- The customer cancels while the operator is offline.
- The app is force-closed with steps in the queue.
