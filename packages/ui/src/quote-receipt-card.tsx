import type { EligibilityRejection, QuoteResult } from '@maetek/kinetik-core';
import { formatMinorUnits } from './format-money';

export interface QuoteReceiptCardProps {
  breakdown?: QuoteResult | null;
  rejections?: EligibilityRejection[];
  isLoading?: boolean;
  locale?: string;
  title?: string;
  className?: string;
}

export function QuoteReceiptCard({
  breakdown,
  rejections = [],
  isLoading = false,
  locale = 'en-US',
  title = 'Quote Breakdown',
  className,
}: QuoteReceiptCardProps) {
  if (isLoading) {
    return (
      <section className={className} data-kinetik-component="quote-receipt-card" aria-busy="true">
        <h3>{title}</h3>
        <p>Calculating quote...</p>
      </section>
    );
  }

  if (rejections.length > 0) {
    return (
      <section
        className={className}
        data-kinetik-component="quote-receipt-card"
        data-kinetik-eligible="false"
        role="alert"
      >
        <h3>{title}</h3>
        <ul>
          {rejections.map((rejection) => (
            <li
              key={`${rejection.ruleId}-${rejection.code}`}
              data-kinetik-rejection={rejection.code}
            >
              <strong>{rejection.code}:</strong> {rejection.message}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (!breakdown) {
    return (
      <section className={className} data-kinetik-component="quote-receipt-card">
        <h3>{title}</h3>
        <p>Complete configuration to view your itemized quote.</p>
      </section>
    );
  }

  return (
    <section
      className={className}
      data-kinetik-component="quote-receipt-card"
      data-kinetik-eligible="true"
    >
      <h3>{title}</h3>
      <ul data-kinetik-line-items="true">
        {breakdown.lineItems.map((item, idx) => {
          const isSurge = item.phase === 'modifiers' && item.code.toUpperCase().includes('SURGE');
          return (
            <li
              key={`${item.ruleId}-${item.code}-${idx}`}
              data-kinetik-phase={item.phase}
              data-kinetik-line-code={item.code}
            >
              <span>
                {item.label} {isSurge ? <span data-kinetik-badge="surge">Surge</span> : null}
              </span>
              <span>{formatMinorUnits(item.amountMinor, breakdown.currency, locale)}</span>
            </li>
          );
        })}
      </ul>
      <dl>
        <div>
          <dt>Subtotal</dt>
          <dd>{formatMinorUnits(breakdown.subtotalMinor, breakdown.currency, locale)}</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd data-kinetik-total="true">
            {formatMinorUnits(breakdown.totalMinor, breakdown.currency, locale)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
