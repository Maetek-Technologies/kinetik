import { z } from 'zod';
import { JsonSchemaObjectSchema } from '../primitives/json-schema';
import { CurrencyCodeSchema, MinorUnitsSchema } from '../primitives/money';

export const ProductArchetypeSchema = z.enum([
  'physical',
  'on_demand_service',
  'time_slot_resource',
  'digital',
]);

export type ProductArchetype = z.infer<typeof ProductArchetypeSchema>;

export const CancellationPolicySchema = z.object({
  freeWindowSeconds: z.number().int().min(0),
  feeMinor: MinorUnitsSchema.min(0),
  noShowFeeMinor: MinorUnitsSchema.min(0).optional(),
  noShowWaitSeconds: z.number().int().min(0).optional(),
});

export type CancellationPolicy = z.infer<typeof CancellationPolicySchema>;

export const ServiceTierSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  capacity: z.number().int().positive().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type ServiceTier = z.infer<typeof ServiceTierSchema>;

const ProductBaseSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  name: z.string().min(1),
  version: z.number().int().positive().default(1),
  description: z.string().optional(),
  baseCurrency: CurrencyCodeSchema,
  inputSchema: JsonSchemaObjectSchema,
  defaultWorkflowId: z.string().min(1).optional(),
  defaultRuleSetId: z.string().min(1).optional(),
  active: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).optional(),
  updatedAt: z.string().min(1).optional(),
  updatedBy: z.string().min(1).optional(),
});

export const PhysicalFulfillmentConfigSchema = z.object({
  requiresShipping: z.boolean(),
  inventoryTracking: z.boolean(),
  sku: z.string().min(1).optional(),
  weightGrams: z.number().positive().optional(),
  dimensionsCm: z
    .object({
      length: z.number().positive(),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .optional(),
});

export const PhysicalGoodSchema = ProductBaseSchema.extend({
  archetype: z.literal('physical'),
  fulfillmentConfig: PhysicalFulfillmentConfigSchema,
});

export type PhysicalGood = z.infer<typeof PhysicalGoodSchema>;

export const OnDemandServiceFulfillmentConfigSchema = z
  .object({
    requiresOperatorMatch: z.boolean(),
    requiresOriginDestination: z.boolean(),
    supportsLiveMetering: z.boolean(),
    serviceTiers: z.array(ServiceTierSchema).min(1).optional(),
    cancellationPolicy: CancellationPolicySchema.optional(),
  })
  .superRefine((config, ctx) => {
    if (config.serviceTiers) {
      const seen = new Set<string>();
      for (const tier of config.serviceTiers) {
        if (seen.has(tier.code)) {
          ctx.addIssue({
            code: 'custom',
            path: ['serviceTiers'],
            message: `Duplicate service tier code "${tier.code}"`,
          });
        }
        seen.add(tier.code);
      }
    }
  });

export const OnDemandServiceSchema = ProductBaseSchema.extend({
  archetype: z.literal('on_demand_service'),
  fulfillmentConfig: OnDemandServiceFulfillmentConfigSchema,
}).superRefine((product, ctx) => {
  const properties = product.inputSchema.properties;

  if (product.fulfillmentConfig.requiresOriginDestination) {
    if (!properties || !Object.hasOwn(properties, 'origin')) {
      ctx.addIssue({
        code: 'custom',
        path: ['inputSchema', 'properties', 'origin'],
        message:
          'On-demand service with requiresOriginDestination: true must declare "origin" in inputSchema.properties',
      });
    }
    if (!properties || !Object.hasOwn(properties, 'destination')) {
      ctx.addIssue({
        code: 'custom',
        path: ['inputSchema', 'properties', 'destination'],
        message:
          'On-demand service with requiresOriginDestination: true must declare "destination" in inputSchema.properties',
      });
    }
  }

  const tiers = product.fulfillmentConfig.serviceTiers;
  if (tiers && tiers.length > 0) {
    const hasTierField =
      properties !== undefined &&
      (Object.hasOwn(properties, 'vehicleTier') || Object.hasOwn(properties, 'serviceTier'));
    if (!hasTierField) {
      ctx.addIssue({
        code: 'custom',
        path: ['inputSchema', 'properties'],
        message:
          'On-demand service with serviceTiers must declare "vehicleTier" or "serviceTier" in inputSchema.properties',
      });
    }
  }
});

export type OnDemandService = z.infer<typeof OnDemandServiceSchema>;

export const TimeSlotResourceFulfillmentConfigSchema = z
  .object({
    slotDurationMinutes: z.number().int().positive(),
    minBookingSlots: z.number().int().positive().default(1),
    maxBookingSlots: z.number().int().positive().optional(),
    capacityPerSlot: z.number().int().positive(),
    advanceBookingMinMinutes: z.number().int().min(0).optional(),
    advanceBookingMaxDays: z.number().int().positive().optional(),
    timezone: z.string().min(1).optional(),
    cancellationPolicy: CancellationPolicySchema.optional(),
  })
  .superRefine((config, ctx) => {
    if (config.maxBookingSlots !== undefined && config.maxBookingSlots < config.minBookingSlots) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxBookingSlots'],
        message: `maxBookingSlots (${config.maxBookingSlots}) must be >= minBookingSlots (${config.minBookingSlots})`,
      });
    }
  });

export const TimeSlotResourceSchema = ProductBaseSchema.extend({
  archetype: z.literal('time_slot_resource'),
  fulfillmentConfig: TimeSlotResourceFulfillmentConfigSchema,
});

export type TimeSlotResource = z.infer<typeof TimeSlotResourceSchema>;

export const DigitalFulfillmentConfigSchema = z.object({
  deliveryMethod: z.enum(['download', 'license_key', 'api_entitlement', 'email']),
  maxDownloads: z.number().int().positive().optional(),
});

export const DigitalProductSchema = ProductBaseSchema.extend({
  archetype: z.literal('digital'),
  fulfillmentConfig: DigitalFulfillmentConfigSchema,
});

export type DigitalProduct = z.infer<typeof DigitalProductSchema>;

export const ProductSchema = z.discriminatedUnion('archetype', [
  PhysicalGoodSchema,
  OnDemandServiceSchema,
  TimeSlotResourceSchema,
  DigitalProductSchema,
]);

export const ProductDefinitionSchema = ProductSchema;

export type Product = z.infer<typeof ProductSchema>;
export type ProductDefinition = Product;
