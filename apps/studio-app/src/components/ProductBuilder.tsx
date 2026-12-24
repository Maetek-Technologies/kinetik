import {
  type JsonSchemaPrimitiveType,
  type Product,
  safeValidateProduct,
} from '@maetek/kinetik-core';
import { DynamicProductConfigurator } from '@maetek/kinetik-ui';
import { useMemo, useState } from 'react';

export interface ProductBuilderProps {
  product: Product;
  onChange: (next: Product) => void;
}

export function ProductBuilder({ product, onChange }: ProductBuilderProps) {
  const [newKey, setNewKey] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<JsonSchemaPrimitiveType>('string');
  const [newRequired, setNewRequired] = useState(false);

  const validation = useMemo(() => safeValidateProduct(product), [product]);
  const requiredSet = new Set(product.inputSchema.required ?? []);

  const handleAddField = () => {
    const trimmedKey = newKey.trim();
    if (!trimmedKey) {
      return;
    }

    const nextProperties = {
      ...product.inputSchema.properties,
      [trimmedKey]: {
        type: newType,
        title: newTitle.trim() || trimmedKey,
      },
    };
    const nextRequired = newRequired
      ? Array.from(new Set([...(product.inputSchema.required ?? []), trimmedKey]))
      : (product.inputSchema.required ?? []);

    onChange({
      ...product,
      inputSchema: {
        ...product.inputSchema,
        properties: nextProperties,
        required: nextRequired,
      },
    });
    setNewKey('');
    setNewTitle('');
    setNewRequired(false);
  };

  const handleRemoveField = (key: string) => {
    const nextProperties = { ...product.inputSchema.properties };
    delete nextProperties[key];
    const nextRequired = (product.inputSchema.required ?? []).filter((k) => k !== key);
    onChange({
      ...product,
      inputSchema: {
        ...product.inputSchema,
        properties: nextProperties,
        required: nextRequired,
      },
    });
  };

  return (
    <div className="split-grid" data-testid="product-builder">
      <section className="panel">
        <div className="panel-header">
          <h2 style={{ margin: 0 }}>Product Definition</h2>
          <a
            className="learn-more-link"
            href="https://docs.kinetik.build/docs/concepts/domain-modeling"
            target="_blank"
            rel="noreferrer"
          >
            Learn more ↗
          </a>
        </div>
        <div className="field-grid">
          <label>
            Name
            <input
              type="text"
              value={product.name}
              onChange={(e) => onChange({ ...product, name: e.target.value })}
            />
          </label>
          <label>
            Slug
            <input
              type="text"
              value={product.slug}
              onChange={(e) => onChange({ ...product, slug: e.target.value })}
            />
          </label>
          <label>
            Currency
            <input
              type="text"
              value={product.baseCurrency}
              onChange={(e) => onChange({ ...product, baseCurrency: e.target.value.toUpperCase() })}
            />
          </label>
        </div>

        {validation.success ? (
          <p className="badge ok" data-testid="product-valid-badge">
            Schema valid
          </p>
        ) : (
          <ul role="alert" data-testid="product-errors">
            {validation.error.issues.map((issue) => (
              <li key={`${issue.path}-${issue.message}`}>
                <strong>{issue.path || 'product'}:</strong> {issue.message}
              </li>
            ))}
          </ul>
        )}

        <h3>Input Schema Fields</h3>
        <ul className="item-list">
          {Object.entries(product.inputSchema.properties).map(([key, prop]) => (
            <li key={key}>
              <span>
                <code>{key}</code> · {prop.type ?? 'any'}
                {requiredSet.has(key) ? ' (required)' : ''}
              </span>
              <button
                type="button"
                aria-label={`Remove ${key}`}
                onClick={() => handleRemoveField(key)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>

        <div className="add-row">
          <input
            type="text"
            aria-label="New field key"
            placeholder="fieldKey (e.g. promoNote)"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
          />
          <input
            type="text"
            aria-label="New field title"
            placeholder="Display Title"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <select
            aria-label="New field type"
            value={newType}
            onChange={(e) => setNewType(e.target.value as JsonSchemaPrimitiveType)}
          >
            <option value="string">string</option>
            <option value="number">number</option>
            <option value="integer">integer</option>
            <option value="boolean">boolean</option>
          </select>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={newRequired}
              onChange={(e) => setNewRequired(e.target.checked)}
            />
            Required
          </label>
          <button type="button" className="primary" onClick={handleAddField}>
            Add Field
          </button>
        </div>
      </section>

      <section className="panel" data-testid="product-preview">
        <h2>Live Form Preview</h2>
        <DynamicProductConfigurator
          key={Object.keys(product.inputSchema.properties).join(',')}
          product={product}
          submitLabel="Test Validation"
        />
      </section>
    </div>
  );
}
