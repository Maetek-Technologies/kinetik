# `@maetek/kinetik-server`

Web-Standard Hono HTTP and SSE server for the Kinetik commerce framework. Runs on Node.js, Bun, Deno, and Cloudflare Workers via standard `Request`/`Response` handlers.

## Usage

```ts
import { MemoryEventBusAdapter, MemoryPaymentAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { Kinetik } from '@maetek/kinetik-server';

const kinetik = new Kinetik({
  storage: new MemoryStorageAdapter(),
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  auth: {
    verifyRequest: async () => ({
      userId: 'usr_123',
      role: 'customer',
      tenantId: 'tnt_default',
    }),
  },
});

export default {
  port: 4000,
  fetch: kinetik.fetch,
};
```

## License

MIT
