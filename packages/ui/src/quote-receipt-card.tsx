import type { EligibilityRejection, QuoteResult } from '@maetek/kinetik-core';
import { formatMinorUnits } from './format-money';

export interface QuoteReceiptCardLabels {
  subtotal?: string;
  total?: string;
  surgeBadge?: string;
  emptyMessage?: string;
  loadingMessage?: string;
}

export interface QuoteReceiptCardProps {
  breakdown?: QuoteResult | null;
  rejections?: EligibilityRejection[];
  isLoading?: boolean;
  locale?: string;
  title?: string;
  showRejectionCodes?: boolean;
  emptyMessage?: string;
  loadingMessage?: string;
  labels?: QuoteReceiptCardLabels;
  className?: string;
}

export function QuoteReceiptCard({
  breakdown,
  rejections = [],
  isLoading = false,
  locale = 'en-US',
  title = 'Quote Breakdown',
  showRejectionCodes = false,
  emptyMessage,
  loadingMessage,
  labels,
  className,
}: QuoteReceiptCardProps) {
  if (isLoading) {
    return (
      <section className={className} data-kinetik-component="quote-receipt-card" aria-busy="true">
        <h3>{title}</h3>
        <p>{loadingMessage ?? labels?.loadingMessage ?? 'Calculating quote...'}</p>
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
              {showRejectionCodes ? (
                <>
                  <strong>{rejection.code}:</strong> {rejection.message}
                </>
              ) : (
                rejection.message
              )}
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
        <p>
          {emptyMessage ??
            labels?.emptyMessage ??
            'Complete configuration to view your itemized quote.'}
        </p>
      </section>
    );
  }

  const preFeeItems = breakdown.lineItems.filter((item) => item.phase !== 'fees_and_taxes');
  const feeAndTaxItems = breakdown.lineItems.filter((item) => item.phase === 'fees_and_taxes');

  const renderLineItem = (item: QuoteResult['lineItems'][number], idx: number) => {
    const isSurge = item.phase === 'modifiers' && item.code.toUpperCase().includes('SURGE');
    return (
      <li
        key={`${item.ruleId}-${item.code}-${idx}`}
        data-kinetik-phase={item.phase}
        data-kinetik-line-code={item.code}
      >
        <span>
          {item.label}{' '}
          {isSurge ? <span data-kinetik-badge="surge">{labels?.surgeBadge ?? 'Surge'}</span> : null}
        </span>
        <span>{formatMinorUnits(item.amountMinor, breakdown.currency, locale)}</span>
      </li>
    );
  };

  return (
    <section
      className={className}
      data-kinetik-component="quote-receipt-card"
      data-kinetik-eligible="true"
    >
      <h3>{title}</h3>
      {preFeeItems.length > 0 ? (
        <ul data-kinetik-line-items="true">{preFeeItems.map(renderLineItem)}</ul>
      ) : null}
      <dl data-kinetik-summary="subtotal">
        <div>
          <dt>{labels?.subtotal ?? 'Subtotal'}</dt>
          <dd>{formatMinorUnits(breakdown.subtotalMinor, breakdown.currency, locale)}</dd>
        </div>
      </dl>
      {feeAndTaxItems.length > 0 ? (
        <ul data-kinetik-line-items="fees_and_taxes">{feeAndTaxItems.map(renderLineItem)}</ul>
      ) : null}
      <dl data-kinetik-summary="total">
        <div>
          <dt>{labels?.total ?? 'Total'}</dt>
          <dd data-kinetik-total="true">
            {formatMinorUnits(breakdown.totalMinor, breakdown.currency, locale)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
