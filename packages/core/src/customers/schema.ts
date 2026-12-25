import { z } from 'zod';
import { KinetikValidationError } from '../errors';
import { GeoPointSchema } from '../primitives/geo';
import type { SafeValidationResult } from '../products/validator';

export const CustomerStatusSchema = z.enum(['active', 'suspended']);
export type CustomerStatus = z.infer<typeof CustomerStatusSchema>;

export const CustomerIdentitySchema = z
  .object({
    provider: z.string().min(1),
    subject: z.string().min(1),
    email: z.string().email().optional(),
    emailVerified: z.boolean().optional(),
    linkedAt: z.string().datetime({ offset: true }),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type CustomerIdentity = z.infer<typeof CustomerIdentitySchema>;

export const SavedAddressSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    formattedAddress: z.string().min(1).optional(),
    coordinates: GeoPointSchema.optional(),
    isDefault: z.boolean().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type SavedAddress = z.infer<typeof SavedAddressSchema>;

export const CustomerProfileSchema = z
  .object({
    displayName: z.string().min(1).optional(),
    email: z.string().email().optional(),
    phone: z.string().min(1).optional(),
    locale: z.string().min(2).optional(),
  })
  .strict();
export type CustomerProfile = z.infer<typeof CustomerProfileSchema>;

export const CustomerSchema = z
  .object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    status: CustomerStatusSchema.default('active'),
    profile: CustomerProfileSchema.default({}),
    identities: z.array(CustomerIdentitySchema).default([]),
    attributes: z.record(z.string(), z.unknown()).default({}),
    paymentCustomers: z.record(z.string(), z.string().min(1)).default({}),
    savedAddresses: z.array(SavedAddressSchema).default([]),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type Customer = z.infer<typeof CustomerSchema>;

export function safeValidateCustomer(input: unknown): SafeValidationResult<Customer> {
  const parsed = CustomerSchema.safeParse(input);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }
  return {
    success: false,
    error: new KinetikValidationError(
      'Invalid customer definition',
      parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    ),
  };
}

export function validateCustomer(input: unknown): Customer {
  const result = safeValidateCustomer(input);
  if (!result.success) {
    throw result.error;
  }
  return result.data;
}
