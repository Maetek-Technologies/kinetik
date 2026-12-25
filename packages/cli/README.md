# `@maetek/kinetik-cli`

Agent-first CLI, declarative manifest schema (`kinetik.config.json`), multi-platform token compiler, in-process domain & chaos simulator, pricing replay/invariant checker, screen scaffolder, and built-in stdio MCP server (`kinetik mcp`) for Kinetik.

## Commands

Every command (except `kinetik mcp`, which speaks JSON-RPC 2.0 over stdio) supports `--json` to emit pure machine-readable JSON to stdout:

```bash
kinetik init [--name <name>] [--force] [--json]
kinetik tokens build [--out <dir>] [--targets css,json,ts,swiftui,compose,svg] [--json]
kinetik generate screen <name> [--targets web,desktop,mobile] [--out <dir>] [--force] [--json]
kinetik validate [--config <path>] [--strict] [--file <path> --kind config|product|ruleset|workflow|screen] [--json]
kinetik simulate --input <path> [--chaos | --invariants | --candidate <ruleset.json> [--max-delta-minor <n>] [--max-delta-percent <n>]] [--json]
kinetik replay (--input <path> | --url <api> --token <token> --session <id> [--audit]) [--candidate <ruleset.json>] [--json]
kinetik reconcile --url <api> --token <admin> [--tenant <id>] [--dry-run] [--max-age-hours <n>] [--hold-warning-hours <n>] [--limit <n>] [--json]
kinetik mcp [--api-url <url>] [--token <token>] [--tenant <id>]
```

## Built-in MCP Server (`kinetik mcp`)

Exposes 13 zero-hallucination tools (9 design-time in-process tools + 4 strictly read-only live server inspection tools) and 3 resources over newline-delimited JSON-RPC 2.0 stdio.

### Live Server Configuration

Configure the target API server once on the `kinetik mcp` process via CLI flags or environment variables:

```bash
kinetik mcp --api-url https://api.example.com --token "$KINETIK_API_TOKEN" --tenant tnt_demo
# or via environment variables:
# KINETIK_API_URL=https://api.example.com KINETIK_API_TOKEN=... KINETIK_TENANT_ID=tnt_demo kinetik mcp
```

> **Security note:** `apiUrl` is never accepted as a per-call tool argument so untrusted prompts cannot redirect bearer tokens to arbitrary hosts.

### Design-Time Tools (9)

- `kinetik_list_tokens` (`prefix?`) — Lists canonical W3C tokens, CSS variables, brand palette, and target presets.
- `kinetik_list_components` (`category?`) — Lists verified `@maetek/kinetik-ui` adaptive primitives and commerce components.
- `kinetik_get_archetype_rules` (`target?`) — Returns enforceable layout archetype rules and reference screens.
- `kinetik_validate_screen` (`screen` | `screenPath`) — Validates a screen archetype definition inline or from disk.
- `kinetik_validate_domain` (`kind`, `document` | `documentPath`, `registeredCustomEffects?`) — Validates `config`, `product`, `ruleset`, `workflow`, or `screen` JSON with structured issue paths.
- `kinetik_simulate_pricing` (`product` | `productPath`, `ruleSet` | `ruleSetPath`, `cart`, `environment?`) — Runs deterministic in-process `evaluatePricing()`.
- `kinetik_simulate_workflow` (`product` | `productPath`, `ruleSet` | `ruleSetPath`, `workflow` | `workflowPath`, `cart`, `environment?`, `registeredCustomEffects?`, `session?`, `events?`, `includeTraces?`) — Runs pricing + checkout workflow transitions (`includeTraces` defaults to `false` on passing runs).
- `kinetik_replay_pricing` (`session` | `sessionPath`, `quote` | `quotePath`, `product` | `productPath`, `pinnedRuleSet` | `pinnedRuleSetPath`, `candidateRuleSet?` | `candidateRuleSetPath?`) — Replays a session quote against its pinned ruleset and optionally diffs a candidate ruleset.
- `kinetik_check_rule_invariants` (`product` | `productPath`, `ruleSet` | `ruleSetPath`, `scenarios` | `scenariosPath`, `options?`, `includeTraces?`) — Checks non-negative totals, line-item sum equality, eligibility, bounds, and monotonicity (`includeTraces` defaults to `false` on passing scenarios).

### Read-Only Live Tools (4)

- `kinetik_live_list_sessions` (`status?`, `state?`, `customerId?`, `operatorId?`, `limit?`, `cursor?`, `tenantId?`) — Lists live checkout sessions with keyset cursor pagination.
- `kinetik_live_get_session` (`sessionId`, `tenantId?`) — Fetches a live checkout session, `currentStep`, `availableTransitions`, `pendingPayment`, quote summary, and payment ledger.
- `kinetik_live_get_session_audit` (`sessionId`, `tenantId?`) — Fetches `/v1/checkout/sessions/:id/audit` cryptographic quote-vs-charge audit record.
- `kinetik_live_reconcile_preview` (`maxAutoResumeAgeHours?`, `holdWarningHours?`, `limit?`, `tenantId?`) — Previews stuck transitions, expiring holds, and shortfalls with `dryRun: true` enforced (never mutates live state).

### Resources (3)

- `kinetik://tokens/w3c`
- `kinetik://archetypes/rules`
- `kinetik://ui/taxonomy`

A companion Agent Skill is bundled at `skill/SKILL.md`.

## License

MIT
