import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { type FetchLike, type KinetikClient, createKinetikClient } from '@maetek/kinetik-client';
import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  METRORIDE_GEOFENCE,
} from '@maetek/kinetik-example-rideshare';
import { KinetikProvider } from '@maetek/kinetik-react';
import { createKinetikServer } from '@maetek/kinetik-server';
import { CheckoutOrchestrator } from '@maetek/kinetik-ui';
import { useState } from 'react';

export interface MobileSimulatorProps {
  product: Product;
  ruleSet: RuleSet;
  workflow: CheckoutWorkflow;
}

export function MobileSimulator({ product, ruleSet, workflow }: MobileSimulatorProps) {
  const [client, setClient] = useState<KinetikClient | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleLaunch = async () => {
    setBusy(true);
    setError(null);
    try {
      const storage = new MemoryStorageAdapter();
      const payments = new MemoryPaymentAdapter({ now: () => '2026-12-22T18:00:00Z' });
      const eventBus = new MemoryEventBusAdapter();

      await storage.saveProduct(product.tenantId, product);
      await storage.saveRuleSet(product.tenantId, ruleSet);
      await storage.saveWorkflow(product.tenantId, workflow);

      const server = createKinetikServer({
        storage,
        payments,
        eventBus,
        now: () => '2026-12-22T18:00:00Z',
        // In-browser sandbox: the author plays the customer and sets the trip facts.
        allowClientPricingContext: true,
        auth: {
          verifyRequest: () => ({
            userId: 'sim_user',
            role: 'customer',
            tenantId: product.tenantId,
          }),
        },
      });
      const inProcessFetch: FetchLike = async (input, init) => {
        const { signal: _signal, ...rest } = init ?? {};
        return server.fetch(new Request(input, rest));
      };
      const simClient = createKinetikClient({
        baseUrl: 'http://studio-sim.local',
        tenantId: product.tenantId,
        fetch: inProcessFetch,
      });

      const { quote } = await simClient.createQuote({
        productSlug: product.slug,
        inputs: {
          origin: DOWNTOWN_PICKUP,
          destination: DOWNTOWN_DROPOFF,
          vehicleTier: 'standard',
          passengerCount: 2,
        },
        metrics: { distanceMiles: 4, durationMinutes: 12 },
        environment: { hourOfDay: 18, geofences: { downtown: METRORIDE_GEOFENCE } },
      });
      const { session } = await simClient.createSession({ quoteId: quote.id });

      setClient(simClient);
      setSessionId(session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel simulator-stage" data-testid="mobile-simulator">
      <div className="panel-header">
        <h2>Mobile Checkout Simulator</h2>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void handleLaunch()}
        >
          {sessionId ? 'Restart Simulation' : 'Launch Simulated Session'}
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <div className="phone-frame">
        {client && sessionId ? (
          <KinetikProvider client={client} tenantId={product.tenantId}>
            <CheckoutOrchestrator sessionId={sessionId} />
          </KinetikProvider>
        ) : (
          <p className="muted">
            Click <strong>Launch Simulated Session</strong> to run your live Product, RuleSet, and
            Workflow inside an embedded mobile preview.
          </p>
        )}
      </div>
    </section>
  );
}
