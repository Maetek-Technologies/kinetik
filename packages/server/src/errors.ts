import {
  KinetikEligibilityError,
  KinetikError,
  KinetikRuleError,
  KinetikValidationError,
  KinetikWorkflowError,
  type ValidationIssue,
} from '@maetek/kinetik-core';
import type { ApiErrorEnvelope } from './types';

export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly issues?: ValidationIssue[];

  constructor(
    status: number,
    code: string,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      issues?: ValidationIssue[];
    },
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.issues = options?.issues;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * An error in application code that callers must not see. It answers a plain 500, and `onError`
 * receives `cause`, the original error.
 */
export class HookFaultError extends Error {
  constructor(public override readonly cause: unknown) {
    super('An application hook failed');
    this.name = 'HookFaultError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface MappedHttpError {
  status: number;
  body: ApiErrorEnvelope;
}

/** Application code can construct an `HttpError` with any number; only these say "error". */
function isErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}

export function mapErrorToHttp(err: unknown): MappedHttpError {
  if (err instanceof HttpError && isErrorStatus(err.status)) {
    return {
      status: err.status,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          ...(err.issues ? { issues: err.issues } : {}),
        },
      },
    };
  }

  if (err instanceof KinetikValidationError) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          issues: err.issues,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }

  if (err instanceof KinetikEligibilityError) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          details: { ...(err.details ?? {}), rejections: err.rejections },
        },
      },
    };
  }

  if (err instanceof KinetikWorkflowError) {
    let status = 409;
    if (err.code === 'UNAUTHORIZED_ACTOR') {
      status = 403;
    } else if (err.code === 'INVALID_TRANSITION_PAYLOAD' || err.code === 'GUARD_FAILED') {
      status = 422;
    }

    return {
      status,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          details: {
            ...(err.details ?? {}),
            ...(err.fromState ? { fromState: err.fromState } : {}),
            ...(err.event ? { event: err.event } : {}),
            ...(err.actorRole ? { actorRole: err.actorRole } : {}),
          },
        },
      },
    };
  }

  if (err instanceof KinetikRuleError) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }

  if (err instanceof KinetikError) {
    let status = 400;
    if (err.code === 'INVALID_CURSOR') {
      status = 400;
    } else if (
      err.code === 'PAYMENT_FAILED' ||
      err.code === 'PAYMENT_ACTION_REQUIRED' ||
      err.code === 'PAYMENT_INCREMENT_UNAVAILABLE' ||
      err.code === 'PAYMENT_INCREMENT_DECLINED'
    ) {
      status = 402;
    } else if (err.code === 'MISSING_CUSTOM_EFFECT_HANDLER' || err.code === 'INVALID_CONFIG') {
      status = 500;
    } else if (err.code === 'PAYMENT_CONFIGURATION_ERROR') {
      status = 502;
    } else if (err.code === 'PAYMENT_INDETERMINATE' || err.code === 'PAYMENT_RATE_LIMITED') {
      status = 503;
    } else if (err.code === 'UNTRUSTED_PRICING_INPUT' || err.code === 'CUSTOMER_SUSPENDED') {
      status = 403;
    } else if (
      err.code === 'FINAL_QUOTE_INELIGIBLE' ||
      err.code === 'INVALID_QUOTE_TOTAL' ||
      err.code === 'MISSING_PAYMENT_AMOUNT' ||
      err.code === 'INVALID_SLOT_BOOKING' ||
      err.code === 'INVALID_INITIAL_CONTEXT' ||
      err.code === 'INVALID_TRANSITION_PAYLOAD' ||
      err.code === 'NO_SHOW_WAIT_NOT_ELAPSED'
    ) {
      status = 422;
    } else if (
      err.code === 'PAYMENT_NOT_FOUND' ||
      err.code === 'NOT_FOUND' ||
      err.code === 'CUSTOMER_NOT_FOUND'
    ) {
      status = 404;
    } else if (
      err.code === 'DUPLICATE_SLUG' ||
      err.code === 'CONFLICT' ||
      err.code === 'VERSION_CONFLICT' ||
      err.code === 'OUT_OF_STOCK' ||
      err.code === 'IDENTITY_CONFLICT' ||
      err.code === 'OPERATOR_ALREADY_ASSIGNED' ||
      err.code === 'OPERATOR_AT_CAPACITY'
    ) {
      status = 409;
    }

    return {
      status,
      body: {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }

  return {
    status: 500,
    body: {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      },
    },
  };
}
