# `@maetek/kinetik-react`

Headless React provider and hooks connecting web and Tauri v2 applications to `@maetek/kinetik-server` via `@maetek/kinetik-client`:

- `<KinetikProvider client={client} tenantId="..." />`
- `useProduct(slug)`
- `useQuote(productSlug, inputs, options?)` (debounced live pricing + structured eligibility rejections)
- `useCheckoutSession(sessionId, options?)` (auto-reconnecting SSE + idempotent `dispatchEvent` with optimistic transition lock)

## License

MIT
