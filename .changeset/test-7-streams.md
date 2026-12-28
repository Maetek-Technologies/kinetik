---
"@maetek/kinetik-server": patch
"@maetek/kinetik-client": patch
---

- **Event feeds no longer go silent after a failed check (`#163`):** when the database or `authorizeSession` fails, an operator or admin feed reports the original error to `onError` and ends, so the client reconnects and gets what it missed. A feed that has not sent anything yet ends after 2 to 4 seconds. If `authorizeSession` fails twice for one session while it answers for another, that event is skipped and reported, and the feed stays open. Ride streams report such errors too, and no longer send `session.unavailable` because of them.
- **Reconnect delay (`#163`):** the delay now keeps growing while feeds end without an event. This part is in `@maetek/kinetik-client`: apps need the updated client. Older clients reconnect without a growing delay, slowed only by the server's 2 to 4 seconds.
- **Error statuses (`#165`):** an `HttpError` with a status outside 400-599, thrown by `authorizeSession` or another application hook, answers a plain `500 INTERNAL_ERROR`, and `onError` gets the original. Before, `HttpError(200)` answered with status 200.
