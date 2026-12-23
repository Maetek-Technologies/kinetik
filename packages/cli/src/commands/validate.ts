import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  safeValidateProduct,
  safeValidateRuleSet,
  safeValidateWorkflow,
  validateWorkflowGraph,
} from '@maetek/kinetik-core';
import { safeValidateScreenArchetype } from '@maetek/kinetik-ui/archetypes';
import { KINETIK_CONFIG_FILENAME, KinetikConfigSchema, loadKinetikConfig } from '../config';

export type ValidationKind = 'config' | 'product' | 'ruleset' | 'workflow' | 'screen';

export interface StructuredIssue {
  code: string;
  path: string;
  message: string;
}

export interface DocumentValidationResult {
  valid: boolean;
  kind: ValidationKind;
  issues: StructuredIssue[];
}

export interface FileValidationResult extends DocumentValidationResult {
  file: string;
}

export interface ValidateCommandOptions {
  cwd: string;
  configPath?: string;
  file?: string;
  kind?: ValidationKind;
}

export interface ValidateCommandResult {
  ok: boolean;
  command: 'validate';
  checkedFiles: number;
  validCount: number;
  invalidCount: number;
  results: FileValidationResult[];
}

/** Pure domain document validator reused by both the CLI and `kinetik mcp`. */
export function validateDomainDocument(
  kind: ValidationKind,
  raw: unknown,
): DocumentValidationResult {
  if (kind === 'config') {
    const parsed = KinetikConfigSchema.safeParse(raw);
    if (parsed.success) {
      return { valid: true, kind, issues: [] };
    }
    return {
      valid: false,
      kind,
      issues: parsed.error.issues.map((issue) => ({
        code: 'SCHEMA_INVALID',
        path: issue.path.length > 0 ? issue.path.join('.') : '$',
        message: issue.message,
      })),
    };
  }

  if (kind === 'product') {
    const parsed = safeValidateProduct(raw);
    if (parsed.success) {
      return { valid: true, kind, issues: [] };
    }
    return {
      valid: false,
      kind,
      issues: parsed.error.issues.map((issue) => ({
        code: issue.code ?? 'VALIDATION_ERROR',
        path: issue.path || '$',
        message: issue.message,
      })),
    };
  }

  if (kind === 'ruleset') {
    const parsed = safeValidateRuleSet(raw);
    if (parsed.success) {
      return { valid: true, kind, issues: [] };
    }
    return {
      valid: false,
      kind,
      issues: parsed.error.issues.map((issue) => ({
        code: issue.code ?? 'VALIDATION_ERROR',
        path: issue.path || '$',
        message: issue.message,
      })),
    };
  }

  if (kind === 'workflow') {
    const parsed = safeValidateWorkflow(raw);
    if (!parsed.success) {
      return {
        valid: false,
        kind,
        issues: parsed.error.issues.map((issue) => ({
          code: issue.code ?? 'VALIDATION_ERROR',
          path: issue.path || '$',
          message: issue.message,
        })),
      };
    }

    const graphIssues = validateWorkflowGraph(parsed.data);
    if (graphIssues.length > 0) {
      return {
        valid: false,
        kind,
        issues: graphIssues.map((issue) => ({
          code: issue.code,
          path: issue.path || '$',
          message: issue.message,
        })),
      };
    }

    return { valid: true, kind, issues: [] };
  }

  const screenResult = safeValidateScreenArchetype(raw);
  if (screenResult.valid) {
    return { valid: true, kind, issues: [] };
  }
  return {
    valid: false,
    kind,
    issues: screenResult.issues.map((issue) => ({
      code: issue.code,
      path: issue.path,
      message: issue.message,
    })),
  };
}

function collectJsonFiles(dirPath: string): string[] {
  if (!existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsonFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      results.push(full);
    }
  }
  return results.sort();
}

function validateJsonFile(filePath: string, kind: ValidationKind): FileValidationResult {
  try {
    const content = readFileSync(filePath, 'utf8');
    const raw = JSON.parse(content) as unknown;
    return { file: filePath, ...validateDomainDocument(kind, raw) };
  } catch (error) {
    return {
      file: filePath,
      kind,
      valid: false,
      issues: [
        {
          code: 'JSON_READ_ERROR',
          path: '$',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}

/** Validates a single file or all Kinetik config & domain JSON directories in a workspace. */
export function runValidateCommand(options: ValidateCommandOptions): ValidateCommandResult {
  const cwd = path.resolve(options.cwd);
  const results: FileValidationResult[] = [];

  if (options.file && options.kind) {
    const targetPath = path.resolve(cwd, options.file);
    results.push(validateJsonFile(targetPath, options.kind));
  } else {
    const configPath = options.configPath
      ? path.resolve(cwd, options.configPath)
      : path.join(cwd, KINETIK_CONFIG_FILENAME);

    let domainDirs = {
      productsDir: 'config/products',
      ruleSetsDir: 'config/rulesets',
      workflowsDir: 'config/workflows',
      screensDir: 'config/screens',
    };

    if (existsSync(configPath)) {
      const configResult = validateJsonFile(configPath, 'config');
      results.push(configResult);
      if (configResult.valid) {
        domainDirs = loadKinetikConfig(cwd, configPath).config.domain;
      }
    }

    const dirSpecs: Array<{ dir: string; kind: ValidationKind }> = [
      { dir: domainDirs.productsDir, kind: 'product' },
      { dir: domainDirs.ruleSetsDir, kind: 'ruleset' },
      { dir: domainDirs.workflowsDir, kind: 'workflow' },
      { dir: domainDirs.screensDir, kind: 'screen' },
    ];

    for (const spec of dirSpecs) {
      for (const file of collectJsonFiles(path.resolve(cwd, spec.dir))) {
        results.push(validateJsonFile(file, spec.kind));
      }
    }
  }

  const validCount = results.filter((item) => item.valid).length;
  const invalidCount = results.length - validCount;

  return {
    ok: invalidCount === 0,
    command: 'validate',
    checkedFiles: results.length,
    validCount,
    invalidCount,
    results,
  };
}
