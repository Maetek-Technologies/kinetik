import {
  type JsonSchemaProperty,
  type Product,
  type ValidationIssue,
  validateProductInputs,
} from '@maetek/kinetik-core';
import { type FormEvent, useId, useState } from 'react';

export interface DynamicProductConfiguratorProps {
  product: Product;
  initialValues?: Record<string, unknown>;
  onChange?: (values: Record<string, unknown>) => void;
  onSubmit?: (values: Record<string, unknown>) => void;
  submitLabel?: string;
  disabled?: boolean;
  className?: string;
}

function getFieldLabel(key: string, schema: JsonSchemaProperty): string {
  if (schema.title) {
    return schema.title;
  }
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

function buildInitialState(
  product: Product,
  initialValues?: Record<string, unknown>,
): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(product.inputSchema.properties)) {
    if (initialValues && Object.hasOwn(initialValues, key)) {
      state[key] = initialValues[key];
    } else if (prop.default !== undefined) {
      state[key] = prop.default;
    } else if (prop.format === 'coordinates') {
      state[key] = { lat: 0, lng: 0 };
    } else if (prop.type === 'boolean') {
      state[key] = false;
    } else if (prop.type === 'integer' || prop.type === 'number') {
      if (prop.minimum !== undefined) {
        state[key] = prop.minimum;
      }
    }
  }
  return state;
}

export function DynamicProductConfigurator({
  product,
  initialValues,
  onChange,
  onSubmit,
  submitLabel = 'Continue',
  disabled = false,
  className,
}: DynamicProductConfiguratorProps) {
  const formId = useId();
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    buildInitialState(product, initialValues),
  );
  const [errors, setErrors] = useState<ValidationIssue[]>([]);

  const updateField = (key: string, nextValue: unknown) => {
    const next = { ...values, [key]: nextValue };
    setValues(next);
    setErrors((prev) =>
      prev.filter((issue) => issue.path !== key && !issue.path.startsWith(`${key}.`)),
    );
    onChange?.(next);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateProductInputs(product, values);
    if (!validation.success) {
      setErrors(validation.error.issues);
      return;
    }
    setErrors([]);
    onSubmit?.(validation.data);
  };

  const requiredSet = new Set(product.inputSchema.required ?? []);
  const entries = Object.entries(product.inputSchema.properties);

  const getFieldError = (key: string): string | undefined => {
    const match = errors.find((issue) => issue.path === key || issue.path.startsWith(`${key}.`));
    return match?.message;
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={className}
      data-kinetik-component="dynamic-product-configurator"
      data-kinetik-product={product.slug}
      noValidate
    >
      <h3>{product.name}</h3>
      {product.description ? <p>{product.description}</p> : null}

      {entries.map(([key, schema]) => {
        const label = getFieldLabel(key, schema);
        const required = requiredSet.has(key);
        const fieldId = `${formId}-${key}`;
        const widget = schema['x-kinetik-widget'];
        const fieldError = getFieldError(key);
        const currentValue = values[key];

        if (schema.format === 'coordinates' || widget === 'map_pin') {
          const coords = (
            typeof currentValue === 'object' && currentValue !== null
              ? currentValue
              : { lat: 0, lng: 0 }
          ) as { lat?: number; lng?: number };

          return (
            <fieldset key={key} data-kinetik-field={key} data-kinetik-widget="coordinates">
              <legend>
                {label}
                {required ? ' *' : ''}
              </legend>
              <div>
                <label htmlFor={`${fieldId}-lat`}>Latitude</label>
                <input
                  id={`${fieldId}-lat`}
                  type="number"
                  step="any"
                  value={coords.lat ?? ''}
                  disabled={disabled}
                  onChange={(e) =>
                    updateField(key, {
                      ...coords,
                      lat: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                />
              </div>
              <div>
                <label htmlFor={`${fieldId}-lng`}>Longitude</label>
                <input
                  id={`${fieldId}-lng`}
                  type="number"
                  step="any"
                  value={coords.lng ?? ''}
                  disabled={disabled}
                  onChange={(e) =>
                    updateField(key, {
                      ...coords,
                      lng: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                />
              </div>
              {fieldError ? <p role="alert">{fieldError}</p> : null}
            </fieldset>
          );
        }

        if (schema.enum && schema.enum.length > 0) {
          const stringVal = currentValue === undefined ? '' : String(currentValue);
          return (
            <div key={key} data-kinetik-field={key} data-kinetik-widget={widget ?? 'select'}>
              <label htmlFor={fieldId}>
                {label}
                {required ? ' *' : ''}
              </label>
              <select
                id={fieldId}
                value={stringVal}
                required={required}
                disabled={disabled}
                onChange={(e) => {
                  const selected = schema.enum?.find((opt) => String(opt) === e.target.value);
                  updateField(key, selected ?? e.target.value);
                }}
              >
                <option value="">Select {label}</option>
                {schema.enum.map((opt) => (
                  <option key={String(opt)} value={String(opt)}>
                    {String(opt)}
                  </option>
                ))}
              </select>
              {fieldError ? <p role="alert">{fieldError}</p> : null}
            </div>
          );
        }

        if (widget === 'stepper' || (schema.type === 'integer' && widget !== 'number')) {
          const numericValue =
            typeof currentValue === 'number' && Number.isFinite(currentValue)
              ? currentValue
              : (schema.minimum ?? 0);
          const min = schema.minimum;
          const max = schema.maximum;

          return (
            <div key={key} data-kinetik-field={key} data-kinetik-widget="stepper">
              <label htmlFor={fieldId}>
                {label}
                {required ? ' *' : ''}
              </label>
              <div>
                <button
                  type="button"
                  aria-label={`Decrease ${label}`}
                  disabled={disabled || (min !== undefined && numericValue <= min)}
                  onClick={() =>
                    updateField(key, Math.max(min ?? Number.NEGATIVE_INFINITY, numericValue - 1))
                  }
                >
                  -
                </button>
                <input
                  id={fieldId}
                  type="number"
                  step={1}
                  min={min}
                  max={max}
                  value={numericValue}
                  disabled={disabled}
                  onChange={(e) =>
                    updateField(
                      key,
                      e.target.value === '' ? undefined : Number.parseInt(e.target.value, 10),
                    )
                  }
                />
                <button
                  type="button"
                  aria-label={`Increase ${label}`}
                  disabled={disabled || (max !== undefined && numericValue >= max)}
                  onClick={() =>
                    updateField(key, Math.min(max ?? Number.POSITIVE_INFINITY, numericValue + 1))
                  }
                >
                  +
                </button>
              </div>
              {fieldError ? <p role="alert">{fieldError}</p> : null}
            </div>
          );
        }

        if (schema.type === 'boolean') {
          return (
            <div key={key} data-kinetik-field={key} data-kinetik-widget="checkbox">
              <label htmlFor={fieldId}>
                <input
                  id={fieldId}
                  type="checkbox"
                  checked={Boolean(currentValue)}
                  disabled={disabled}
                  onChange={(e) => updateField(key, e.target.checked)}
                />
                {label}
              </label>
              {fieldError ? <p role="alert">{fieldError}</p> : null}
            </div>
          );
        }

        if (schema.type === 'number') {
          return (
            <div key={key} data-kinetik-field={key} data-kinetik-widget="number">
              <label htmlFor={fieldId}>
                {label}
                {required ? ' *' : ''}
              </label>
              <input
                id={fieldId}
                type="number"
                step="any"
                min={schema.minimum}
                max={schema.maximum}
                value={typeof currentValue === 'number' ? currentValue : ''}
                disabled={disabled}
                onChange={(e) =>
                  updateField(key, e.target.value === '' ? undefined : Number(e.target.value))
                }
              />
              {fieldError ? <p role="alert">{fieldError}</p> : null}
            </div>
          );
        }

        const inputType =
          schema.format === 'date-time'
            ? 'datetime-local'
            : schema.format === 'date'
              ? 'date'
              : schema.format === 'email'
                ? 'email'
                : 'text';

        return (
          <div key={key} data-kinetik-field={key} data-kinetik-widget={widget ?? inputType}>
            <label htmlFor={fieldId}>
              {label}
              {required ? ' *' : ''}
            </label>
            <input
              id={fieldId}
              type={inputType}
              required={required}
              disabled={disabled}
              value={typeof currentValue === 'string' ? currentValue : ''}
              onChange={(e) => updateField(key, e.target.value)}
            />
            {fieldError ? <p role="alert">{fieldError}</p> : null}
          </div>
        );
      })}

      <button type="submit" disabled={disabled}>
        {submitLabel}
      </button>
    </form>
  );
}
