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

export class KinetixError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'KinetixError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class KinetixValidationError extends KinetixError {
  public readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[], details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, details);
    this.name = 'KinetixValidationError';
    this.issues = issues;
  }
}

export class KinetixRuleError extends KinetixError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, details);
    this.name = 'KinetixRuleError';
  }
}

export class KinetixEligibilityError extends KinetixError {
  public readonly rejections: EligibilityRejection[];

  constructor(
    message: string,
    rejections: EligibilityRejection[],
    details?: Record<string, unknown>,
  ) {
    super('ELIGIBILITY_REJECTED', message, details);
    this.name = 'KinetixEligibilityError';
    this.rejections = rejections;
  }
}

export interface WorkflowErrorContext {
  fromState?: string;
  event?: string;
  actorRole?: string;
  details?: Record<string, unknown>;
}

export class KinetixWorkflowError extends KinetixError {
  public override readonly code: WorkflowErrorCode;
  public readonly fromState?: string;
  public readonly event?: string;
  public readonly actorRole?: string;

  constructor(code: WorkflowErrorCode, message: string, context: WorkflowErrorContext = {}) {
    super(code, message, context.details);
    this.name = 'KinetixWorkflowError';
    this.code = code;
    this.fromState = context.fromState;
    this.event = context.event;
    this.actorRole = context.actorRole;
  }
}
