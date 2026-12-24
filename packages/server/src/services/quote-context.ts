import type { CartContext, Customer, Product } from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import {
  type KinetikAuthContext,
  type KinetikServerConfig,
  type ResolvedPricingContext,
  isBackOfficeRole,
} from '../types';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export interface QuoteContextInput {
  auth: KinetikAuthContext;
  body: Record<string, unknown>;
  product: Product;
  inputs: Record<string, unknown>;
  timestamp: string;
  config: Pick<KinetikServerConfig, 'resolvePricingContext' | 'allowClientPricingContext'>;
  storedCustomer?: Customer | null;
}

export interface QuoteContext {
  metrics: CartContext['metrics'];
  customer: Record<string, unknown>;
  environment: Record<string, unknown>;
}

/**
 * Decides which facts the pricing rules see. Metrics, environment and customer attributes change
 * the price, so for customers and operators they come from the server's resolver or stored customer
 * record, never from the request.
 */
export async function resolveQuoteContext(input: QuoteContextInput): Promise<QuoteContext> {
  const { auth, body, product, inputs, timestamp, config, storedCustomer } = input;
  const requested: ResolvedPricingContext = {
    metrics: asRecord(body.metrics),
    environment: asRecord(body.environment),
    customer: asRecord(body.customer),
  };
  const trusted = isBackOfficeRole(auth.role) || config.allowClientPricingContext === true;

  if (!trusted && !config.resolvePricingContext) {
    const supplied = [
      requested.metrics && 'metrics',
      requested.environment && 'environment',
      Object.keys(requested.customer ?? {}).some((key) => key !== 'id') && 'customer',
    ].filter(Boolean);
    if (supplied.length > 0) {
      throw new HttpError(
        403,
        'UNTRUSTED_PRICING_INPUT',
        `Callers with role "${auth.role}" cannot supply pricing facts (${supplied.join(', ')}). Configure resolvePricingContext on the server to compute them.`,
      );
    }
  }

  const resolved =
    (await config.resolvePricingContext?.({ auth, product, inputs, requested, timestamp })) ?? {};
  const overrides = trusted ? requested : {};
  const metrics = { ...resolved.metrics, ...overrides.metrics };
  const storedCustomerFacts: Record<string, unknown> = storedCustomer
    ? {
        id: storedCustomer.id,
        status: storedCustomer.status,
        ...storedCustomer.attributes,
        attributes: storedCustomer.attributes,
        profile: storedCustomer.profile,
      }
    : {};
  const customer = {
    id: auth.userId,
    ...storedCustomerFacts,
    ...resolved.customer,
    ...overrides.customer,
  };

  return {
    metrics: Object.keys(metrics).length > 0 ? metrics : undefined,
    customer: !isBackOfficeRole(auth.role) ? { ...customer, id: auth.userId } : customer,
    environment: { timestamp, ...resolved.environment, ...overrides.environment },
  };
}
