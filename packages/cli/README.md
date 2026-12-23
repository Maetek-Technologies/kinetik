# `@maetek/kinetik-cli`

Agent-first CLI, declarative manifest schema (`kinetik.config.json`), multi-platform token compiler, in-process domain simulator, screen scaffolder, and built-in stdio MCP server (`kinetik mcp`) for Kinetik.

## Commands

Every command supports `--json` to emit pure machine-readable JSON to stdout:

```bash
kinetik init [--name <name>] [--force] [--json]
kinetik tokens build [--out <dir>] [--targets css,json,ts,swiftui,compose,svg] [--json]
kinetik generate screen <name> [--targets web,desktop,mobile] [--out <dir>] [--force] [--json]
kinetik validate [--config <path>] [--file <path> --kind config|product|ruleset|workflow|screen] [--json]
kinetik simulate --input <path> [--json]
kinetik mcp
```

## Built-in MCP Server (`kinetik mcp`)

Exposes zero-hallucination tools and resources over newline-delimited JSON-RPC 2.0 stdio:

- **Tools:** `kinetik_list_tokens`, `kinetik_list_components`, `kinetik_get_archetype_rules`, `kinetik_validate_screen`, `kinetik_validate_domain`, `kinetik_simulate_pricing`, `kinetik_simulate_workflow`
- **Resources:** `kinetik://tokens/w3c`, `kinetik://archetypes/rules`, `kinetik://ui/taxonomy`

A companion Agent Skill is bundled at `skill/SKILL.md`.

## License

MIT
