export interface ValidationIssue {
  path: string;
  message: string;
  code?: string;
}

export interface EligibilityRejection {
  code: string;
  message: string;
  ruleId: string;
  ruleName: string;
}

export type WorkflowErrorCode =
  | 'INVALID_WORKFLOW'
  | 'ILLEGAL_TRANSITION'
  | 'TRANSITION_FROM_TERMINAL_STATE'
  | 'UNAUTHORIZED_ACTOR'
  | 'GUARD_FAILED'
  | 'INVALID_TRANSITION_PAYLOAD';

export class KinetikError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'KinetikError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class KinetikValidationError extends KinetikError {
  public readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[], details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, details);
    this.name = 'KinetikValidationError';
    this.issues = issues;
  }
}

export class KinetikRuleError extends KinetikError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, details);
    this.name = 'KinetikRuleError';
  }
}

export class KinetikEligibilityError extends KinetikError {
  public readonly rejections: EligibilityRejection[];

  constructor(
    message: string,
    rejections: EligibilityRejection[],
    details?: Record<string, unknown>,
  ) {
    super('ELIGIBILITY_REJECTED', message, details);
    this.name = 'KinetikEligibilityError';
    this.rejections = rejections;
  }
}

export interface WorkflowErrorContext {
  fromState?: string;
  event?: string;
  actorRole?: string;
  details?: Record<string, unknown>;
}

export class KinetikWorkflowError extends KinetikError {
  public override readonly code: WorkflowErrorCode;
  public readonly fromState?: string;
  public readonly event?: string;
  public readonly actorRole?: string;

  constructor(code: WorkflowErrorCode, message: string, context: WorkflowErrorContext = {}) {
    super(code, message, context.details);
    this.name = 'KinetikWorkflowError';
    this.code = code;
    this.fromState = context.fromState;
    this.event = context.event;
    this.actorRole = context.actorRole;
  }
}
