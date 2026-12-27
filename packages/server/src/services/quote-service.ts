import {
  type CartContext,
  CartContextSchema,
  type CheckoutSession,
  type Customer,
  type EnvironmentContext,
  EnvironmentContextSchema,
  KinetikValidationError,
  type RuleSet,
  type SessionQuoteSummary,
  type StoredQuote,
  evaluatePricing,
  validateProductInputs,
} from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HttpError } from '../errors';
import { type KinetikAuthContext, isBackOfficeRole } from '../types';
import { isPlainRecord } from '../util';
import { resolveQuoteContext } from './quote-context';

export function toQuoteSummary(quote: StoredQuote): SessionQuoteSummary {
  return {
    id: quote.id,
    productSlug: quote.productSlug,
    inputs: quote.cartContext.inputs,
    ...(quote.cartContext.metrics !== undefined ? { metrics: quote.cartContext.metrics } : {}),
    subtotalMinor: quote.result.subtotalMinor,
    totalMinor: quote.result.totalMinor,
    currency: quote.result.currency,
  };
}

export type QuoteServiceDependencies = Pick<ServerBase, 'config' | 'now'>;

/** Evaluates quote requests and attaches quote summaries to sessions. */
export class QuoteService {
  constructor(private readonly deps: QuoteServiceDependencies) {}

  async evaluateQuoteRequest(
    auth: KinetikAuthContext,
    body: Record<string, unknown>,
    options: { lookupStoredCustomer: boolean },
  ) {
    const productSlug = typeof body.productSlug === 'string' ? body.productSlug : undefined;
    const productId = typeof body.productId === 'string' ? body.productId : undefined;
    if (!productSlug && !productId) {
      throw new HttpError(400, 'MISSING_PRODUCT', 'Either productSlug or productId is required');
    }

    const product = productId
      ? await this.deps.config.storage.getProductById(auth.tenantId, productId)
      : await this.deps.config.storage.getProductBySlug(auth.tenantId, productSlug as string);

    if (!product || !product.active) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Active product not found');
    }

    const ruleSetId =
      typeof body.ruleSetId === 'string' ? body.ruleSetId : product.defaultRuleSetId;
    if (!ruleSetId) {
      throw new HttpError(
        400,
        'MISSING_RULESET',
        `No ruleSetId supplied and product "${product.slug}" has no defaultRuleSetId`,
      );
    }

    if (!isBackOfficeRole(auth.role) && ruleSetId !== product.defaultRuleSetId) {
      throw new HttpError(
        403,
        'RULESET_NOT_ALLOWED',
        "Customers and operators can only be quoted with the product's default ruleset",
      );
    }

    const ruleSet = await this.deps.config.storage.getRuleSetById(auth.tenantId, ruleSetId);
    if (!ruleSet) {
      throw new HttpError(404, 'RULESET_NOT_FOUND', `RuleSet "${ruleSetId}" not found`);
    }

    const inputs = isPlainRecord(body.inputs) ? body.inputs : {};
    const inputCheck = validateProductInputs(product, inputs);
    if (!inputCheck.success) {
      throw inputCheck.error;
    }

    const timestamp = this.deps.now();
    let storedCustomer: Customer | null = null;
    if (options.lookupStoredCustomer) {
      const requestedCustomerId =
        isPlainRecord(body.customer) && typeof body.customer.id === 'string'
          ? body.customer.id
          : undefined;
      const targetCustomerId = isBackOfficeRole(auth.role)
        ? (requestedCustomerId ?? auth.customerId)
        : (auth.customerId ?? auth.userId);
      storedCustomer = targetCustomerId
        ? await this.deps.config.storage.getCustomerById(auth.tenantId, targetCustomerId)
        : null;
    }

    const quoteContext = await resolveQuoteContext({
      auth,
      body,
      product,
      inputs,
      timestamp,
      config: this.deps.config,
      storedCustomer,
    });

    const cartParsed = CartContextSchema.safeParse({
      quantity: body.quantity ?? 1,
      inputs,
      metrics: quoteContext.metrics,
      promoCodes: Array.isArray(body.promoCodes) ? body.promoCodes : undefined,
      customer: quoteContext.customer,
      metadata: isPlainRecord(body.metadata) ? body.metadata : undefined,
    });
    if (!cartParsed.success) {
      throw new KinetikValidationError(
        'Invalid cart context',
        cartParsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      );
    }
    const cartContext: CartContext = cartParsed.data;

    const envParsed = EnvironmentContextSchema.safeParse(quoteContext.environment);
    if (!envParsed.success) {
      throw new KinetikValidationError(
        'Invalid environment context',
        envParsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      );
    }
    const environmentContext: EnvironmentContext = envParsed.data;

    const result = evaluatePricing(product, cartContext, environmentContext, ruleSet);
    if (!result.eligible) {
      throw new HttpError(422, 'QUOTE_INELIGIBLE', 'Requested quote is ineligible', {
        details: {
          rejections: result.rejections,
          trace: result.trace,
        },
      });
    }

    if (result.totalMinor < 0) {
      throw new HttpError(
        422,
        'INVALID_QUOTE_TOTAL',
        `Quote total cannot be negative (${result.totalMinor})`,
      );
    }

    return {
      product,
      ruleSet,
      cartContext,
      environmentContext,
      result,
      timestamp,
    };
  }

  async loadQuoteSummary(
    tenantId: string,
    session: CheckoutSession,
    preloadedQuote?: StoredQuote | null,
  ): Promise<SessionQuoteSummary | null> {
    if (session.quoteSummary) {
      return session.quoteSummary;
    }
    if (!session.quoteId) {
      return null;
    }
    const quote =
      preloadedQuote?.id === session.quoteId
        ? preloadedQuote
        : await this.deps.config.storage.getQuoteById(tenantId, session.quoteId);
    return quote ? toQuoteSummary(quote) : null;
  }

  async hydrateSessionQuoteSummaries(
    tenantId: string,
    sessions: CheckoutSession[],
  ): Promise<CheckoutSession[]> {
    const missingQuoteIds = Array.from(
      new Set(
        sessions
          .filter(
            (session): session is CheckoutSession & { quoteId: string } =>
              session.quoteSummary === undefined && typeof session.quoteId === 'string',
          )
          .map((session) => session.quoteId),
      ),
    );
    if (missingQuoteIds.length === 0) {
      return sessions;
    }

    const fetchedQuotes =
      typeof this.deps.config.storage.getQuotesByIds === 'function'
        ? await this.deps.config.storage.getQuotesByIds(tenantId, missingQuoteIds)
        : (
            await Promise.all(
              missingQuoteIds.map((quoteId) =>
                this.deps.config.storage.getQuoteById(tenantId, quoteId),
              ),
            )
          ).filter((quote): quote is StoredQuote => quote !== null);

    if (fetchedQuotes.length === 0) {
      return sessions;
    }

    const summaryByQuoteId = new Map<string, SessionQuoteSummary>();
    for (const quote of fetchedQuotes) {
      summaryByQuoteId.set(quote.id, toQuoteSummary(quote));
    }

    return sessions.map((session) => {
      if (session.quoteSummary !== undefined || !session.quoteId) {
        return session;
      }
      const summary = summaryByQuoteId.get(session.quoteId);
      return summary ? { ...session, quoteSummary: summary } : session;
    });
  }
}
