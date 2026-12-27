import type { WorkflowActorRole } from '@maetek/kinetik-core';
import { HttpError } from '../errors';
import type { KinetikAuthContext } from '../types';

export function requireAdmin(auth: KinetikAuthContext): void {
  if (auth.role !== 'admin') {
    throw new HttpError(403, 'ADMIN_REQUIRED', 'This endpoint requires the admin role');
  }
}

export function requireAdminRead(auth: KinetikAuthContext): void {
  if (auth.role !== 'admin' && auth.role !== 'auditor') {
    throw new HttpError(403, 'ADMIN_REQUIRED', 'This endpoint requires the admin or auditor role');
  }
}

export function requireNotAuditor(
  auth: KinetikAuthContext,
): asserts auth is KinetikAuthContext & { role: WorkflowActorRole } {
  if (auth.role === 'auditor') {
    throw new HttpError(
      403,
      'READ_ONLY_ROLE',
      'The auditor role is read-only and cannot perform mutations',
    );
  }
}
