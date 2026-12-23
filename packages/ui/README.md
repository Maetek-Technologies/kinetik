# `@maetek/kinetik-ui`

Schema-driven, accessible React component kit for Kinetix storefronts and Tauri v2 applications:

- `<DynamicProductConfigurator />` — renders interactive controls directly from `Product.inputSchema` (`coordinates`, `tier_select`, `stepper`, `boolean`, `date-time`, `string`, `number`) with `@maetek/kinetik-core` validation.
- `<QuoteReceiptCard />` — displays auditable itemized `QuoteResult` line items, surge badges, eligibility rejections, and minor-unit formatted currency totals.
- `<CheckoutOrchestrator />` — renders checkout state machine steps dynamically from `UiStepType` with `customStepComponents` overrides and optimistic transition locking.

## License

MIT
