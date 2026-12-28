---
name: kinetik-workflows
description: Design and change Kinetik checkout workflows (CheckoutWorkflow JSON) - states, transitions, events, allowedActors, guards, payloadSchema, timeouts, effects and operator assignment. Use this whenever a Kinetik order needs a new step, status, button, approval, deadline, role restriction or notification, when a file in config/workflows is edited, or when validation or the API answers with a workflow error such as ILLEGAL_TRANSITION, GUARD_FAILED, UNAUTHORIZED_ACTOR, INVALID_EFFECT_PARAMS or a graph issue.
---

# Kinetik workflows

A workflow is a state graph in JSON. It decides which steps exist, who may take them, and what happens to the money. The server enforces it, so a rule in the workflow holds even against a modified app.

## Shape

```json
{
  "id": "Paid",
  "label": "Paid",
  "terminal": false,
  "uiStepSchema": { "stepType": "custom", "title": "We are packing your order" },
  "onEnterEffects": [{ "type": "SEND_NOTIFICATION", "params": { "template": "order_paid" } }],
  "timeout": { "afterSeconds": 172800, "event": "SHIP_OVERDUE" },
  "transitions": [
    {
      "event": "SHIP",
      "label": "Mark as shipped",
      "target": "Shipped",
      "allowedActors": ["admin", "system"],
      "payloadSchema": {
        "type": "object",
        "required": ["trackingNumber"],
        "properties": { "trackingNumber": { "type": "string", "minLength": 1 } }
      }
    },
    { "event": "SHIP_OVERDUE", "target": "NeedsAttention", "allowedActors": ["system"] }
  ]
}
```

Effects run in this order: `onExitEffects` of the old state, `effects` of the transition, `onEnterEffects` of the new state.

`stepType` tells the UI what to draw: `collect_inputs`, `payment_authorization`, `awaiting_assignment`, `live_fulfillment`, `post_fulfillment`, `receipt`, `cancelled` or `custom`.

## Design steps

1. List the states as the business names them. Add one only where someone waits or decides.
2. For each state, list who can move it on, and **every way it can get stuck**. Give each a way out: cancel, timeout or staff action.
3. Attach money effects to transitions, not to `onEnterEffects`. A state entered from two places would otherwise charge from both.
4. End in terminal states. They may only lead to other terminal states, which is how a refund after completion works.
5. Check it: `npx kinetik validate --strict --file config/workflows/x.json --kind workflow --json`. Then simulate the normal path, a cancellation from each state, and each timeout.

## Roles

| Actor | Who | Trusted with |
| --- | --- | --- |
| `customer` | Owner of the order | Own order only |
| `operator` | Driver, courier, host | Orders assigned to them, and open ones they may claim |
| `admin` | Staff | Everything in the tenant |
| `system` | Your backend, and timeouts (`system:timeout`) | Everything in the tenant |

`auditor` exists for reading and can never be an actor.

`allowedActors` checks the role, not the person. To require the assigned operator, add a guard:

```json
{
  "any": [
    { "fact": "actor.id", "operator": "eq", "valueFromFact": "session.operatorId" },
    { "fact": "actor.role", "operator": "in", "value": ["admin", "system"] }
  ]
}
```

By default the server also hides orders from operators they are not assigned to. Keep the guard anyway: it documents the rule, and it still holds with `operatorSessionAccess: 'tenant_wide'`.

## Guards

**The top level must be `all`, `any`, `not` or `{}`.** A bare condition such as `{ "fact": ..., "operator": ... }`, an unknown operator or an extra key fails with `MALFORMED_CONDITION`. `{}` and an empty list (`{ "all": [] }`) are valid, but let everyone in `allowedActors` pass; leave `guard` out instead. Test each guard with someone it should refuse.

Guards use the same condition syntax as pricing rules, but different facts:

- `session.currentState`, `session.operatorId`, `session.customerId`, `session.elapsedInStateSeconds`, `session.elapsedSinceCreatedSeconds`
- `context.*`: values from earlier payloads, and payment fields such as `context.capturedAmountMinor`
- `payload.*`, `actor.id`, `actor.role`

Guards cannot read product, inputs or metrics, and cannot compare a date with now. For that, use a `CUSTOM` effect as the **first** effect and throw a `KinetikWorkflowError('GUARD_FAILED', ...)`. Do not put one in the same step as a card payment; `kinetik-backend` explains why.

## Payloads

- Always declare `payloadSchema` when an event carries data. Extra keys are then refused.
- Declared keys are copied to `session.context` and stay in the history. Do not send secrets, card data or private notes.
- Names such as `operatorId`, `paymentIntentId`, `finalChargeMinor` and `currency` are reserved: a payload cannot write them to the context.
- Only the server decides amounts. The exceptions are `tipMinor`, and `refundAmountMinor` sent by staff.

## Timeouts

`timeout: { afterSeconds, event }` needs a matching transition that allows `system`.

**Timeouts fire only when a sweep runs.** Without `startSweeper()`, `kinetik.sweep()` or `POST /v1/admin/sweep`, the order waits forever, and late events are still accepted. If a late step must be refused exactly on time, add a guard too:

```json
{ "all": [{ "fact": "session.elapsedInStateSeconds", "operator": "lt", "value": 900 }] }
```

## Assigning an operator

- `ASSIGN_OPERATOR` on an event open to `operator` lets operators claim. The assignee is always the caller.
- When `admin` or `system` sends it, they pass `operatorId` in the payload, so declare it as optional.
- Operators only see an unassigned order while its current state offers them an `ASSIGN_OPERATOR` transition.
- `UNASSIGN_OPERATOR` lets them give it back. Return to the state where it can be claimed again.
- Staff can replace an operator by sending the assign event again, if the current state offers one.

## Effects

The parameters of each effect, and what they do **not** do, are in [references/effects.md](references/effects.md). Read it before adding an effect. For anything with money, use `kinetik-payments` as well.

The two most often misread:

- `SEND_NOTIFICATION` and `EMIT_DISPATCH_EVENT` only publish an event. Nothing is sent and nobody is matched until your code listens.
- `CUSTOM` needs a handler registered under `params.name`, or the step fails with `MISSING_CUSTOM_EFFECT_HANDLER`.

## Changing a live workflow

- Raise `version`. Orders under way finish on the version they started with, so a fix does not reach them. Staff may need to close those by hand.
- Renaming a state or event breaks code that filters on it: UI labels, list filters, `operatorCapacityExcludeStates`, reports. Search for the old name.
- Upgrade all servers before publishing a workflow that uses new effects or parameters. Older servers refuse it.

## Validation codes

| Code | Fix |
| --- | --- |
| `MALFORMED_CONDITION` | Wrap the guard in `all`, `any` or `not`, and fix the operator or key at the path shown |
| `INVALID_EFFECT_PARAMS` | Misspelled or unknown parameter. The message lists the allowed ones |
| `UNKNOWN_EFFECT_REFERENCE_STATE` | `referenceState` names a state that does not exist |
| `TERMINAL_TO_NON_TERMINAL` | A terminal state may only lead to terminal states |
| `REFUND_PAYLOAD_AMOUNT_KEY` | Name the amount `refundAmountMinor` |
| `REFUND_PAYLOAD_SCHEMA`, `REFUND_PAYLOAD_TEXT_KEY` | Warnings, but they fail `--strict`. Declare `refundAmountMinor` in the refund payload |
| `OPERATOR_METRICS_PAYLOAD_KEYS` | Metered usage must be named `actualDistanceMiles`, `actualDurationMinutes` or `actualMetrics` |
| `DANGLING_TARGET` | A transition's `target` is not a state |
| `UNREACHABLE_STATE` | No path leads there from `initialState`. Add a transition or delete the state |
| `INESCAPABLE_LOOP` | The state can never reach a terminal state. Add a way out |
| `INVALID_TIMEOUT_EVENT` | The state has no transition for the timeout's event that allows `system` |
