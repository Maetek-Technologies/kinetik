# `@maetek/kinetik-ui`

Schema-driven and target-adaptive React UI primitives, commerce components, and layout archetype contracts for Kinetik Web, Desktop, and Mobile apps.

## Commerce Components

- `<DynamicProductConfigurator />` — renders interactive controls directly from `Product.inputSchema` (`coordinates`, `tier_select`, `stepper`, `boolean`, `date-time`, `string`, `number`) with `@maetek/kinetik-core` validation.
- `<QuoteReceiptCard />` — displays auditable itemized `QuoteResult` line items, surge badges, eligibility rejections, and minor-unit formatted currency totals.
- `<CheckoutOrchestrator />` — renders checkout state machine steps dynamically from `UiStepType` with `customStepComponents` overrides and optimistic transition locking.

## Adaptive Target Primitives (`Kinetik.*`)

Wrap your app in `<KinetikTargetProvider target="web" | "desktop" | "mobile" theme="light" | "dark">` (or omit `target` for runtime auto-detection via `detectKinetikTarget()`) so `@maetek/kinetik-tokens` CSS variables cascade automatically:

- `<Kinetik.Page />` — desktop split pane with collapsible sidebar, mobile touch stack with safe-area padding and `bottomSheet` slot, or web responsive container.
- `<Kinetik.DataGrid />` — desktop high-density multi-sort keyboard-navigable table with export button, mobile `>= 48px` touch list with swipe actions, or web responsive table.
- `<Kinetik.Action />` — desktop compact toolbar button with `<kbd>` shortcut hint, mobile `>= 48px` CTA / FAB pill, or web standard button.
- `<Kinetik.Sheet />` — desktop docked inspector, mobile bottom sheet, or web modal dialog with `Escape` close support.
- `<Kinetik.StatusBanner />` — desktop footer strip, mobile offline banner with queued command count, or web toast notification.

## Zero-React Layout Archetype Contracts (`@maetek/kinetik-ui/archetypes`)

Import Zod-backed platform blueprint validators in Node CLIs or tooling without pulling in React:

```ts
import {
  REFERENCE_SCREEN_ARCHETYPES,
  safeValidateScreenArchetype,
  validateScreenArchetype,
} from '@maetek/kinetik-ui/archetypes';

const check = safeValidateScreenArchetype(REFERENCE_SCREEN_ARCHETYPES.studioDesktop);
```

Enforces disallowed cross-platform patterns (e.g. `bottom_sheet_primary_nav` on desktop, `persistent_filter_panel` or `< 48px` touch targets on mobile, `os_window_chrome` or missing web fallbacks on web) and validates optional `tokenPaths` against `@maetek/kinetik-tokens`.

## License

MIT
