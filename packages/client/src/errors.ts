import { KinetikError, type ValidationIssue } from '@maetek/kinetik-core';

export interface KinetikClientErrorOptions {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  issues?: ValidationIssue[];
}

export class KinetikClientError extends KinetikError {
  public readonly status: number;
  public readonly issues?: ValidationIssue[];

  constructor(options: KinetikClientErrorOptions) {
    super(options.code, options.message, options.details);
    this.name = 'KinetikClientError';
    this.status = options.status;
    this.issues = options.issues;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
