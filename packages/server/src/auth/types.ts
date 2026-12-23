import type { WorkflowActorRole } from '@maetek/kinetik-core';

export interface VerifiedIdentity {
  provider: string;
  subject: string;
  tenantId: string;
  role: WorkflowActorRole;
  /** Optional explicit canonical customer ID (e.g. for static demo/service tokens). */
  customerId?: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  phone?: string;
  locale?: string;
  metadata?: Record<string, unknown>;
}

export interface IdentityProviderVerifier {
  readonly provider: string;
  verify(request: Request): Promise<VerifiedIdentity | null> | VerifiedIdentity | null;
}
