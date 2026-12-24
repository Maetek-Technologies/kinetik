# @maetek/kinetik-cli

## 0.1.3

### Patch Changes

- 372c486: Fix `kinetik mcp` component taxonomy accuracy, argument validation, JSON-RPC 2.0 protocol handling, and CLI version reporting:

  - Verify all `KINETIK_UI_TAXONOMY` `keyProps` at compile time against exported `@maetek/kinetik-ui` component `Props` types using `import type` only (no React loaded at runtime); remove invalid `onValidationChange` / `currency` entries and add `onSubmit`, `submitLabel`, `disabled`, `locale`, `title`, and `className`.
  - Validate all 7 MCP tool arguments with Zod before execution, returning `isError: true` with clear messages for invalid `target`/`category` enums and missing `workflow` on `kinetik_simulate_workflow`.
  - Enrich `kinetik_simulate_pricing` and `kinetik_simulate_workflow` input schemas with `cart`, `environment`, `session`, and `events` structure details and examples.
  - Return no response for any JSON-RPC notification (messages without an `id`), return `-32600` (Invalid Request) for non-object JSON values like `null`/numbers/strings/arrays without crashing, and read `MCP_SERVER_VERSION` / `kinetik --version` directly from `package.json`.

## 0.1.2

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.1
  - @maetek/kinetik-ui@0.3.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.0
  - @maetek/kinetik-ui@0.3.1
