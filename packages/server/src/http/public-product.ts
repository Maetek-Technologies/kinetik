import type { Product } from '@maetek/kinetik-core';

/**
 * What an anonymous visitor needs to render a product's configurator and ask for an estimate.
 * An allow-list: pricing and workflow references, internal metadata, SKUs, cancellation terms and
 * audit fields never leave the server.
 */
export function toPublicProduct(product: Product): Record<string, unknown> {
  let fulfillmentConfig: Record<string, unknown>;
  switch (product.archetype) {
    case 'on_demand_service':
      fulfillmentConfig = {
        requiresOriginDestination: product.fulfillmentConfig.requiresOriginDestination,
        ...(product.fulfillmentConfig.serviceTiers
          ? {
              serviceTiers: product.fulfillmentConfig.serviceTiers.map((tier) => ({
                code: tier.code,
                label: tier.label,
                ...(tier.capacity !== undefined ? { capacity: tier.capacity } : {}),
              })),
            }
          : {}),
      };
      break;
    case 'time_slot_resource': {
      const config = product.fulfillmentConfig;
      fulfillmentConfig = {
        slotDurationMinutes: config.slotDurationMinutes,
        minBookingSlots: config.minBookingSlots,
        ...(config.maxBookingSlots !== undefined
          ? { maxBookingSlots: config.maxBookingSlots }
          : {}),
        ...(config.advanceBookingMinMinutes !== undefined
          ? { advanceBookingMinMinutes: config.advanceBookingMinMinutes }
          : {}),
        ...(config.advanceBookingMaxDays !== undefined
          ? { advanceBookingMaxDays: config.advanceBookingMaxDays }
          : {}),
        ...(config.timezone !== undefined ? { timezone: config.timezone } : {}),
      };
      break;
    }
    case 'physical':
      fulfillmentConfig = { requiresShipping: product.fulfillmentConfig.requiresShipping };
      break;
    default:
      fulfillmentConfig = { deliveryMethod: product.fulfillmentConfig.deliveryMethod };
  }
  return {
    id: product.id,
    tenantId: product.tenantId,
    slug: product.slug,
    name: product.name,
    ...(product.description !== undefined ? { description: product.description } : {}),
    archetype: product.archetype,
    baseCurrency: product.baseCurrency,
    inputSchema: product.inputSchema,
    fulfillmentConfig,
  };
}
