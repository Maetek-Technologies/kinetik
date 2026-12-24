import { KinetikValidationError, type ValidationIssue } from '../errors';
import { GeoPointSchema } from '../primitives/geo';
import { validateAgainstJsonSchema } from '../primitives/json-schema';
import { type Product, ProductSchema } from './schema';

export type SafeValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: KinetikValidationError };

function formatZodIssues(
  issues: { path: (string | number | symbol)[]; message: string; code: string }[],
): ValidationIssue[] {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function safeValidateProduct(input: unknown): SafeValidationResult<Product> {
  const parsed = ProductSchema.safeParse(input);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }
  return {
    success: false,
    error: new KinetikValidationError(
      'Invalid product definition',
      formatZodIssues(parsed.error.issues),
    ),
  };
}

export function validateProduct(input: unknown): Product {
  const result = safeValidateProduct(input);
  if (!result.success) {
    throw result.error;
  }
  return result.data;
}

export function validateProductInputs(
  product: Product,
  inputs: Record<string, unknown>,
): SafeValidationResult<Record<string, unknown>> {
  const issues: ValidationIssue[] = [];

  const jsonResult = validateAgainstJsonSchema(product.inputSchema, inputs);
  if (!jsonResult.valid) {
    for (const err of jsonResult.errors) {
      issues.push({
        path: err.path,
        message: err.message,
        code: err.code,
      });
    }
  }

  if (product.archetype === 'on_demand_service') {
    if (product.fulfillmentConfig.requiresOriginDestination) {
      if (!GeoPointSchema.safeParse(inputs.origin).success) {
        issues.push({
          path: 'origin',
          code: 'INVALID_COORDINATES',
          message: 'On-demand service requires a valid origin { lat, lng } coordinate',
        });
      }
      if (!GeoPointSchema.safeParse(inputs.destination).success) {
        issues.push({
          path: 'destination',
          code: 'INVALID_COORDINATES',
          message: 'On-demand service requires a valid destination { lat, lng } coordinate',
        });
      }
    }

    const tiers = product.fulfillmentConfig.serviceTiers;
    if (tiers && tiers.length > 0) {
      const providedTier = inputs.vehicleTier ?? inputs.serviceTier;
      const validCodes = tiers.map((t) => t.code);
      if (typeof providedTier !== 'string' || !validCodes.includes(providedTier)) {
        const tierField = inputs.serviceTier !== undefined ? 'serviceTier' : 'vehicleTier';
        issues.push({
          path: tierField,
          code: 'INVALID_SERVICE_TIER',
          message: `Service tier must be one of: ${validCodes.join(', ')}`,
        });
      }
    }
  }

  if (product.archetype === 'time_slot_resource') {
    const slotCount = inputs.slotCount;
    if (slotCount !== undefined) {
      if (typeof slotCount !== 'number' || !Number.isInteger(slotCount)) {
        issues.push({
          path: 'slotCount',
          code: 'INVALID_SLOT_COUNT',
          message: 'slotCount must be an integer',
        });
      } else {
        if (slotCount < product.fulfillmentConfig.minBookingSlots) {
          issues.push({
            path: 'slotCount',
            code: 'MIN_BOOKING_SLOTS',
            message: `slotCount (${slotCount}) must be >= ${product.fulfillmentConfig.minBookingSlots}`,
          });
        }
        if (
          product.fulfillmentConfig.maxBookingSlots !== undefined &&
          slotCount > product.fulfillmentConfig.maxBookingSlots
        ) {
          issues.push({
            path: 'slotCount',
            code: 'MAX_BOOKING_SLOTS',
            message: `slotCount (${slotCount}) must be <= ${product.fulfillmentConfig.maxBookingSlots}`,
          });
        }
      }
    }
  }

  if (issues.length > 0) {
    return {
      success: false,
      error: new KinetikValidationError(`Invalid inputs for product "${product.slug}"`, issues, {
        productId: product.id,
        archetype: product.archetype,
      }),
    };
  }

  return { success: true, data: inputs };
}
