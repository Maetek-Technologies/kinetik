import { z } from 'zod';
import { GeoPointSchema } from './geo';

export const JsonSchemaPrimitiveTypeSchema = z.enum([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);

export type JsonSchemaPrimitiveType = z.infer<typeof JsonSchemaPrimitiveTypeSchema>;

export const JsonSchemaFormatSchema = z.enum(['date-time', 'date', 'email', 'uri', 'coordinates']);

export type JsonSchemaFormat = z.infer<typeof JsonSchemaFormatSchema>;

export interface JsonSchemaProperty {
  type?: JsonSchemaPrimitiveType;
  title?: string;
  description?: string;
  default?: unknown;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: JsonSchemaProperty;
  minItems?: number;
  maxItems?: number;
  format?: JsonSchemaFormat;
  'x-kinetik-widget'?: string;
}

function refineJsonSchemaProperty(schema: JsonSchemaProperty, ctx: z.RefinementCtx): void {
  if (
    schema.minimum !== undefined &&
    schema.maximum !== undefined &&
    schema.minimum > schema.maximum
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['minimum'],
      message: `minimum (${schema.minimum}) cannot be greater than maximum (${schema.maximum})`,
    });
  }

  if (
    schema.exclusiveMinimum !== undefined &&
    schema.exclusiveMaximum !== undefined &&
    schema.exclusiveMinimum >= schema.exclusiveMaximum
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['exclusiveMinimum'],
      message: `exclusiveMinimum (${schema.exclusiveMinimum}) must be less than exclusiveMaximum (${schema.exclusiveMaximum})`,
    });
  }

  if (
    schema.minLength !== undefined &&
    schema.maxLength !== undefined &&
    schema.minLength > schema.maxLength
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['minLength'],
      message: `minLength (${schema.minLength}) cannot be greater than maxLength (${schema.maxLength})`,
    });
  }

  if (
    schema.minItems !== undefined &&
    schema.maxItems !== undefined &&
    schema.minItems > schema.maxItems
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['minItems'],
      message: `minItems (${schema.minItems}) cannot be greater than maxItems (${schema.maxItems})`,
    });
  }

  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pattern'],
        message: `Invalid regular expression pattern: "${schema.pattern}"`,
      });
    }
  }

  if (schema.required && schema.properties && schema.additionalProperties === false) {
    for (const key of schema.required) {
      if (!(key in schema.properties)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['required'],
          message: `Required property "${key}" is not declared in properties when additionalProperties is false`,
        });
      }
    }
  }
}

export const JsonSchemaPropertySchema: z.ZodType<JsonSchemaProperty> = z.lazy(() =>
  z
    .object({
      type: JsonSchemaPrimitiveTypeSchema.optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      default: z.unknown().optional(),
      properties: z.record(z.string(), JsonSchemaPropertySchema).optional(),
      required: z.array(z.string().min(1)).optional(),
      additionalProperties: z.boolean().optional(),
      enum: z.array(z.unknown()).min(1).optional(),
      minimum: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      exclusiveMinimum: z.number().finite().optional(),
      exclusiveMaximum: z.number().finite().optional(),
      minLength: z.number().int().min(0).optional(),
      maxLength: z.number().int().min(0).optional(),
      pattern: z.string().optional(),
      items: JsonSchemaPropertySchema.optional(),
      minItems: z.number().int().min(0).optional(),
      maxItems: z.number().int().min(0).optional(),
      format: JsonSchemaFormatSchema.optional(),
      'x-kinetik-widget': z.string().min(1).optional(),
    })
    .superRefine(refineJsonSchemaProperty),
);

export interface JsonSchemaObject extends JsonSchemaProperty {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
}

export const JsonSchemaObjectSchema: z.ZodType<JsonSchemaObject> = z
  .object({
    type: z.literal('object'),
    title: z.string().optional(),
    description: z.string().optional(),
    default: z.unknown().optional(),
    properties: z.record(z.string(), JsonSchemaPropertySchema),
    required: z.array(z.string().min(1)).optional(),
    additionalProperties: z.boolean().optional(),
    'x-kinetik-widget': z.string().min(1).optional(),
  })
  .superRefine(refineJsonSchemaProperty);

export interface JsonSchemaValidationIssue {
  path: string;
  message: string;
  code: string;
}

export type JsonSchemaValidationResult =
  | { valid: true; errors: [] }
  | { valid: false; errors: JsonSchemaValidationIssue[] };

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false;
    }
    return a.every((item, idx) => deepEquals(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    return keysA.every((key) => Object.hasOwn(b, key) && deepEquals(a[key], b[key]));
  }
  return false;
}

function validateFormat(
  format: JsonSchemaFormat,
  value: unknown,
  path: string,
  errors: JsonSchemaValidationIssue[],
): void {
  if (format === 'coordinates') {
    const parsed = GeoPointSchema.safeParse(value);
    if (!parsed.success) {
      errors.push({
        path,
        code: 'INVALID_FORMAT',
        message: 'Expected valid coordinates object with numeric lat (-90..90) and lng (-180..180)',
      });
    }
    return;
  }

  if (typeof value !== 'string') {
    return;
  }

  switch (format) {
    case 'date': {
      if (!DATE_REGEX.test(value) || Number.isNaN(Date.parse(value))) {
        errors.push({
          path,
          code: 'INVALID_FORMAT',
          message: `Expected ISO date string (YYYY-MM-DD), received "${value}"`,
        });
      }
      break;
    }
    case 'date-time': {
      if (!DATE_TIME_REGEX.test(value) || Number.isNaN(Date.parse(value))) {
        errors.push({
          path,
          code: 'INVALID_FORMAT',
          message: `Expected ISO date-time string, received "${value}"`,
        });
      }
      break;
    }
    case 'email': {
      if (!EMAIL_REGEX.test(value)) {
        errors.push({
          path,
          code: 'INVALID_FORMAT',
          message: `Expected valid email address, received "${value}"`,
        });
      }
      break;
    }
    case 'uri': {
      try {
        // Basic URI validation compatible with ES2022 runtimes without relying on Node types.
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value) || /\s/.test(value)) {
          throw new Error('Invalid URI');
        }
      } catch {
        errors.push({
          path,
          code: 'INVALID_FORMAT',
          message: `Expected valid URI, received "${value}"`,
        });
      }
      break;
    }
  }
}

function validateValue(
  schema: JsonSchemaProperty,
  value: unknown,
  path: string,
  errors: JsonSchemaValidationIssue[],
): void {
  if (schema.enum !== undefined) {
    const matchesEnum = schema.enum.some((candidate) => deepEquals(candidate, value));
    if (!matchesEnum) {
      errors.push({
        path,
        code: 'ENUM_MISMATCH',
        message: `Value must be one of: ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`,
      });
      return;
    }
  }

  if (schema.type !== undefined) {
    switch (schema.type) {
      case 'null':
        if (value !== null) {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected null' });
          return;
        }
        break;
      case 'boolean':
        if (typeof value !== 'boolean') {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected boolean' });
          return;
        }
        break;
      case 'string':
        if (typeof value !== 'string') {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected string' });
          return;
        }
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected finite number' });
          return;
        }
        break;
      case 'integer':
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected integer' });
          return;
        }
        break;
      case 'array':
        if (!Array.isArray(value)) {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected array' });
          return;
        }
        break;
      case 'object':
        if (!isPlainObject(value)) {
          errors.push({ path, code: 'TYPE_MISMATCH', message: 'Expected object' });
          return;
        }
        break;
    }
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({
        path,
        code: 'MIN_LENGTH',
        message: `String length (${value.length}) must be >= ${schema.minLength}`,
      });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push({
        path,
        code: 'MAX_LENGTH',
        message: `String length (${value.length}) must be <= ${schema.maxLength}`,
      });
    }
    if (schema.pattern !== undefined) {
      const regex = new RegExp(schema.pattern);
      if (!regex.test(value)) {
        errors.push({
          path,
          code: 'PATTERN_MISMATCH',
          message: `Value "${value}" does not match pattern /${schema.pattern}/`,
        });
      }
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push({
        path,
        code: 'MINIMUM',
        message: `Value (${value}) must be >= ${schema.minimum}`,
      });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push({
        path,
        code: 'MAXIMUM',
        message: `Value (${value}) must be <= ${schema.maximum}`,
      });
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      errors.push({
        path,
        code: 'EXCLUSIVE_MINIMUM',
        message: `Value (${value}) must be > ${schema.exclusiveMinimum}`,
      });
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      errors.push({
        path,
        code: 'EXCLUSIVE_MAXIMUM',
        message: `Value (${value}) must be < ${schema.exclusiveMaximum}`,
      });
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({
        path,
        code: 'MIN_ITEMS',
        message: `Array length (${value.length}) must be >= ${schema.minItems}`,
      });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push({
        path,
        code: 'MAX_ITEMS',
        message: `Array length (${value.length}) must be <= ${schema.maxItems}`,
      });
    }
    if (schema.items) {
      const itemSchema = schema.items;
      for (let i = 0; i < value.length; i += 1) {
        validateValue(itemSchema, value[i], `${path}[${i}]`, errors);
      }
    }
  }

  if (isPlainObject(value)) {
    if (schema.required) {
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) {
          const propPath = path ? `${path}.${key}` : key;
          errors.push({
            path: propPath,
            code: 'REQUIRED',
            message: `Missing required property "${key}"`,
          });
        }
      }
    }

    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (Object.hasOwn(value, key) && value[key] !== undefined) {
          const propPath = path ? `${path}.${key}` : key;
          validateValue(propSchema, value[key], propPath, errors);
        }
      }

      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(schema.properties, key)) {
            const propPath = path ? `${path}.${key}` : key;
            errors.push({
              path: propPath,
              code: 'ADDITIONAL_PROPERTY',
              message: `Additional property "${key}" is not allowed`,
            });
          }
        }
      }
    }
  }

  if (schema.format !== undefined) {
    validateFormat(schema.format, value, path, errors);
  }
}

export function validateAgainstJsonSchema(
  schema: JsonSchemaObject,
  value: unknown,
): JsonSchemaValidationResult {
  const errors: JsonSchemaValidationIssue[] = [];
  validateValue(schema, value, '', errors);

  if (errors.length === 0) {
    return { valid: true, errors: [] };
  }
  return { valid: false, errors };
}
