import { serve } from '@hono/node-server';
import { createMetroRideApp } from './app';
import { DEMO_TOKENS, METRORIDE_TENANT_ID } from './metroride-config';

async function main() {
  const port = Number(process.env.PORT ?? 4000);
  const { kinetix } = await createMetroRideApp();

  serve({ fetch: kinetix.fetch, port }, (info) => {
    console.log(`MetroRide reference server listening on http://localhost:${info.port}`);
    console.log(`Tenant ID: ${METRORIDE_TENANT_ID}`);
    console.log(
      `Demo tokens -> admin: ${DEMO_TOKENS.admin}, rider: ${DEMO_TOKENS.rider}, driver: ${DEMO_TOKENS.driver}`,
    );
  });
}

main().catch((err) => {
  console.error('Failed to start MetroRide server:', err);
  process.exitCode = 1;
});
