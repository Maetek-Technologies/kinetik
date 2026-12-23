---
name: kinetik
description: Build, validate, simulate, and scaffold multi-platform Kinetik Web, Desktop, and Mobile applications using @maetek/kinetik-cli and kinetik mcp.
---

# Kinetik Agent-First CLI & MCP Skill

Use `@maetek/kinetik-cli` (`kinetik`) and its built-in stdio MCP server (`kinetik mcp`) whenever working with Kinetik design tokens, adaptive `Kinetik.*` UI primitives, layout archetype contracts, pricing rules, or checkout workflows.

## Machine-Readable CLI Commands (`--json`)

Always pass `--json` when invoking `kinetik` programmatically so stdout contains only valid JSON:

- `kinetik init [--name <name>] [--force] --json` — Generates `kinetik.config.json`.
- `kinetik tokens build [--out <dir>] [--targets css,json,ts,swiftui,compose,svg] --json` — Emits CSS custom properties, W3C JSON, TypeScript snapshots, SwiftUI, Jetpack Compose, and canonical SVG brand marks.
- `kinetik generate screen <name> [--targets web,desktop,mobile] [--out <dir>] [--force] --json` — Scaffolds shared business logic, target-adapted React TSX components, and validated screen archetype JSON manifests.
- `kinetik validate [--config <path>] [--file <path> --kind config|product|ruleset|workflow|screen] --json` — Validates workspace manifests, products, rulesets, workflows (including graph checks), and layout archetypes with structured issue paths.
- `kinetik simulate --input <path> --json` — Evaluates pricing rules and checkout workflow transitions strictly in-process via `@maetek/kinetik-core`.
- `kinetik mcp` — Starts the newline-delimited JSON-RPC 2.0 MCP server over stdio.

## MCP Tools & Resources

Connect any MCP-capable agent to `kinetik mcp` for grounded introspection:

- Tools: `kinetik_list_tokens`, `kinetik_list_components`, `kinetik_get_archetype_rules`, `kinetik_validate_screen`, `kinetik_validate_domain`, `kinetik_simulate_pricing`, `kinetik_simulate_workflow`.
- Resources: `kinetik://tokens/w3c`, `kinetik://archetypes/rules`, `kinetik://ui/taxonomy`.
