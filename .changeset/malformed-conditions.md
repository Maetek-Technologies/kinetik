---
"@maetek/kinetik-core": minor
"@maetek/kinetik-server": minor
"@maetek/kinetik-cli": minor
---

- **Malformed conditions are refused:** a rule's `conditions` or a transition's `guard` that Kinetik would misread now fails with `MALFORMED_CONDITION` when it is published, in `kinetik validate`, `simulate` and `chaos`, and in the MCP tools. Before, a condition without its `all`/`any`/`not` wrapper, or with an unknown operator, was dropped without a message and **always matched**: the rule applied to every order, and the guard let every allowed role pass. Unknown keys in a condition or group and `{}` inside a group are refused too. `{}` at the top level still means "always".
- **Stored versions keep working:** stored rulesets and workflows are read as before, so prices and sessions under way do not change. New in core: `validateStoredRuleSet`, `StoredRuleSetSchema`, `StoredConditionGroupSchema`, `auditRuleSetPublishRules`, `findConditionIssues`, `isUnconditional`. `evaluatePricing` accepts stored rulesets, so it does not report malformed conditions; call `validateRuleSet` first.
- **Audit:** `server.auditStoredDefinitions(tenantId)` now covers rulesets as well (`kind: 'ruleset'`). Earlier releases stored an unwrapped condition as `{}`, which looks like an intended "always": the audit reports such guards as `GUARD_ALWAYS_MATCHES`, and such rules as `RULE_ALWAYS_MATCHES` with `{ includeUnconditionalRules: true }`. After upgrading, run the audit and run `kinetik validate` on your source files.
