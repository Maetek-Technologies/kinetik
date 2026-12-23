# `@kinetix/react`

Headless React provider and hooks connecting web and Tauri v2 applications to `@kinetix/server` via `@kinetix/client`:

- `<KinetixProvider client={client} tenantId="..." />`
- `useProduct(slug)`
- `useQuote(productSlug, inputs, options?)` (debounced live pricing + structured eligibility rejections)
- `useCheckoutSession(sessionId, options?)` (auto-reconnecting SSE + idempotent `dispatchEvent` with optimistic transition lock)

## License

MIT
