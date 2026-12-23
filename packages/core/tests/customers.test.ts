import { describe, expect, it } from 'vitest';
import { KinetikValidationError, safeValidateCustomer, validateCustomer } from '../src';

describe('Customer schemas', () => {
  const now = '2026-12-23T16:00:00Z';

  it('validates a full customer record with defaults and multiple IdP identities', () => {
    const minimal = validateCustomer({
      id: 'cust_1',
      tenantId: 'tnt_demo',
      createdAt: now,
      updatedAt: now,
    });

    expect(minimal.status).toBe('active');
    expect(minimal.profile).toEqual({});
    expect(minimal.identities).toEqual([]);
    expect(minimal.attributes).toEqual({});
    expect(minimal.paymentCustomers).toEqual({});
    expect(minimal.savedAddresses).toEqual([]);

    const full = validateCustomer({
      id: 'cust_2',
      tenantId: 'tnt_demo',
      status: 'active',
      profile: {
        displayName: 'Alex Rivera',
        email: 'alex@example.com',
        phone: '+14155550199',
        locale: 'en-US',
      },
      identities: [
        {
          provider: 'clerk',
          subject: 'user_abc123',
          email: 'alex@example.com',
          emailVerified: true,
          linkedAt: now,
        },
        {
          provider: 'auth0',
          subject: 'auth0|xyz789',
          linkedAt: now,
        },
      ],
      attributes: { loyaltyTier: 'platinum', taxExempt: false },
      paymentCustomers: { stripe: 'cus_123' },
      savedAddresses: [
        {
          id: 'addr_home',
          label: 'Home',
          formattedAddress: '123 Valencia St, San Francisco, CA',
          coordinates: { lat: 37.7599, lng: -122.4148 },
          isDefault: true,
        },
      ],
      createdAt: now,
      updatedAt: now,
    });

    expect(full.identities).toHaveLength(2);
    expect(full.savedAddresses[0]?.coordinates).toEqual({ lat: 37.7599, lng: -122.4148 });
    expect(full.paymentCustomers.stripe).toBe('cus_123');
  });

  it('rejects invalid email, status, and out-of-range coordinates', () => {
    const result = safeValidateCustomer({
      id: 'cust_bad',
      tenantId: 'tnt_demo',
      status: 'deleted',
      profile: { email: 'not-an-email' },
      savedAddresses: [
        {
          id: 'addr_bad',
          label: 'Invalid',
          coordinates: { lat: 120, lng: -200 },
        },
      ],
      createdAt: now,
      updatedAt: now,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(KinetikValidationError);
      expect(result.error.issues.length).toBeGreaterThanOrEqual(3);
    }
  });
});
