import { describe, expect, it } from 'vitest';
import {
  KinetikValidationError,
  safeValidateProduct,
  validateAgainstJsonSchema,
  validateProduct,
  validateProductInputs,
} from '../src/index';
import {
  DOWNTOWN_DROPOFF,
  DOWNTOWN_PICKUP,
  conferenceRoomProduct,
  metrorideStandardProduct,
  sneakerProduct,
} from './fixtures/metroride';

describe('product schemas & validators', () => {
  it('validates PhysicalGood, OnDemandService, TimeSlotResource, and DigitalProduct archetypes', () => {
    expect(validateProduct(sneakerProduct).archetype).toBe('physical');
    expect(validateProduct(metrorideStandardProduct).archetype).toBe('on_demand_service');
    expect(validateProduct(conferenceRoomProduct).archetype).toBe('time_slot_resource');

    const digital = validateProduct({
      id: 'prod_ebook',
      tenantId: 'tnt_docs',
      slug: 'architecture-guide',
      name: 'Architecture Guide PDF',
      archetype: 'digital',
      baseCurrency: 'USD',
      inputSchema: {
        type: 'object',
        required: ['email'],
        properties: {
          email: { type: 'string', format: 'email' },
        },
      },
      fulfillmentConfig: {
        deliveryMethod: 'download',
        maxDownloads: 5,
      },
    });
    expect(digital.archetype).toBe('digital');
    expect(digital.active).toBe(true);
  });

  it('rejects malformed product definitions and slugs', () => {
    const res = safeValidateProduct({
      ...sneakerProduct,
      slug: 'Bad Slug With Spaces!',
      baseCurrency: 'usd',
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toBeInstanceOf(KinetikValidationError);
      expect(res.error.issues.some((i) => i.path === 'slug')).toBe(true);
      expect(res.error.issues.some((i) => i.path === 'baseCurrency')).toBe(true);
    }
  });

  it('catches malformed tenant JSON Schema definitions', () => {
    expect(() =>
      validateProduct({
        ...sneakerProduct,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['ghostField'],
          properties: {
            count: { type: 'integer', minimum: 10, maximum: 5 },
            code: { type: 'string', pattern: '[unclosed(' },
          },
        },
      }),
    ).toThrow(KinetikValidationError);
  });

  it('catches invalid TimeSlotResource min/max bounds and duplicate OnDemandService tiers', () => {
    const badSlot = safeValidateProduct({
      ...conferenceRoomProduct,
      fulfillmentConfig: {
        ...conferenceRoomProduct.fulfillmentConfig,
        minBookingSlots: 6,
        maxBookingSlots: 2,
      },
    });
    expect(badSlot.success).toBe(false);

    const dupTier = safeValidateProduct({
      ...metrorideStandardProduct,
      fulfillmentConfig: {
        ...metrorideStandardProduct.fulfillmentConfig,
        serviceTiers: [
          { code: 'standard', label: 'A' },
          { code: 'standard', label: 'B' },
        ],
      },
    });
    expect(dupTier.success).toBe(false);
  });

  it('cross-validates OnDemandService inputSchema against serviceTiers and requiresOriginDestination', () => {
    const missingTierField = safeValidateProduct({
      ...metrorideStandardProduct,
      inputSchema: {
        type: 'object',
        required: ['origin', 'destination'],
        properties: {
          origin: metrorideStandardProduct.inputSchema.properties?.origin ?? { type: 'object' },
          destination: metrorideStandardProduct.inputSchema.properties?.destination ?? {
            type: 'object',
          },
        },
      },
    });
    expect(missingTierField.success).toBe(false);
    if (!missingTierField.success) {
      expect(missingTierField.error.issues.some((i) => i.path === 'inputSchema.properties')).toBe(
        true,
      );
    }

    const withServiceTierField = safeValidateProduct({
      ...metrorideStandardProduct,
      inputSchema: {
        type: 'object',
        required: ['origin', 'destination', 'serviceTier'],
        properties: {
          origin: metrorideStandardProduct.inputSchema.properties?.origin ?? { type: 'object' },
          destination: metrorideStandardProduct.inputSchema.properties?.destination ?? {
            type: 'object',
          },
          serviceTier: { type: 'string', enum: ['standard', 'xl'] },
        },
      },
    });
    expect(withServiceTierField.success).toBe(true);

    const missingOriginDest = safeValidateProduct({
      ...metrorideStandardProduct,
      inputSchema: {
        type: 'object',
        properties: {
          vehicleTier: { type: 'string', enum: ['standard', 'xl'] },
        },
      },
    });
    expect(missingOriginDest.success).toBe(false);
    if (!missingOriginDest.success) {
      const paths = missingOriginDest.error.issues.map((i) => i.path);
      expect(paths).toContain('inputSchema.properties.origin');
      expect(paths).toContain('inputSchema.properties.destination');
    }

    const emptyPropertiesObject = safeValidateProduct({
      ...metrorideStandardProduct,
      inputSchema: {
        type: 'object',
        properties: {},
      },
    });
    expect(emptyPropertiesObject.success).toBe(false);
    if (!emptyPropertiesObject.success) {
      const paths = emptyPropertiesObject.error.issues.map((i) => i.path);
      expect(paths).toContain('inputSchema.properties');
      expect(paths).toContain('inputSchema.properties.origin');
      expect(paths).toContain('inputSchema.properties.destination');
    }

    const missingPropertiesObject = safeValidateProduct({
      ...metrorideStandardProduct,
      inputSchema: {
        type: 'object',
      },
    });
    expect(missingPropertiesObject.success).toBe(false);
    if (!missingPropertiesObject.success) {
      expect(missingPropertiesObject.error.issues.map((i) => i.path)).toContain(
        'inputSchema.properties',
      );
    }
  });

  it('validates runtime inputs against both custom JSON Schema and archetype rules', () => {
    const validRide = validateProductInputs(metrorideStandardProduct, {
      origin: DOWNTOWN_PICKUP,
      destination: DOWNTOWN_DROPOFF,
      vehicleTier: 'standard',
      passengerCount: 2,
    });
    expect(validRide.success).toBe(true);

    const badRide = validateProductInputs(metrorideStandardProduct, {
      origin: { lat: 999, lng: -122.4 },
      destination: DOWNTOWN_DROPOFF,
      vehicleTier: 'helicopters',
      passengerCount: 10,
      unexpectedKey: true,
    });
    expect(badRide.success).toBe(false);
    if (!badRide.success) {
      const codes = badRide.error.issues.map((i) => i.code);
      expect(codes).toContain('INVALID_COORDINATES');
      expect(codes).toContain('INVALID_SERVICE_TIER');
      expect(codes).toContain('MAXIMUM');
      expect(codes).toContain('ADDITIONAL_PROPERTY');
    }

    const badSlots = validateProductInputs(conferenceRoomProduct, {
      startTime: '2026-12-23T10:00:00Z',
      slotCount: 12,
    });
    expect(badSlots.success).toBe(false);
    if (!badSlots.success) {
      expect(badSlots.error.issues.some((i) => i.code === 'MAX_BOOKING_SLOTS')).toBe(true);
    }
  });

  it('validates JSON Schema formats and nested constraints', () => {
    const res = validateAgainstJsonSchema(
      {
        type: 'object',
        required: ['email', 'website', 'date'],
        properties: {
          email: { type: 'string', format: 'email' },
          website: { type: 'string', format: 'uri' },
          date: { type: 'string', format: 'date' },
        },
      },
      { email: 'not-an-email', website: 'ftp bad', date: '2026-13-99' },
    );
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.errors).toHaveLength(3);
    }
  });
});
