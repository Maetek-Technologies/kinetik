import { KinetixError, type ValidationIssue } from '@maetek/kinetik-core';

export interface KinetixClientErrorOptions {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  issues?: ValidationIssue[];
}

export class KinetixClientError extends KinetixError {
  public readonly status: number;
  public readonly issues?: ValidationIssue[];

  constructor(options: KinetixClientErrorOptions) {
    super(options.code, options.message, options.details);
    this.name = 'KinetixClientError';
    this.status = options.status;
    this.issues = options.issues;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
