import {
  type CheckoutWorkflow,
  type Customer,
  KinetikError,
  type Product,
  type PublishDefinitionsInput,
  type PublishDefinitionsResult,
  type RuleSet,
  type StockLevel,
} from '@maetek/kinetik-core';
import type { ServerBase } from '../dependencies';
import { HttpError } from '../errors';
import { ensureStoredPaymentCustomer, findExistingPaymentCustomer } from './effect-executor';

function wrapPublishArtifactError(
  error: unknown,
  artifactKind: 'product' | 'ruleSet' | 'workflow',
  artifactId: string,
  label: string,
  alreadyPublished: string[],
): never {
  if (error instanceof KinetikError) {
    const suffix =
      alreadyPublished.length > 0 ? ` Already published: ${alreadyPublished.join(', ')}.` : '';
    throw new KinetikError(error.code, `${label} "${artifactId}": ${error.message}${suffix}`, {
      ...(error.details ?? {}),
      artifactKind,
      artifactId,
      ...(alreadyPublished.length > 0 ? { alreadyPublished } : {}),
    });
  }
  throw error;
}

export type CatalogServiceDependencies = Pick<ServerBase, 'config' | 'now'>;

/** Stock lookups, customer payment profiles, and non-atomic definition publishing. */
export class CatalogService {
  constructor(private readonly deps: CatalogServiceDependencies) {}

  /** Stock by canonical SKU, including what was stored under other spellings of a slot's time. */
  async findStock(tenantId: string, sku: string): Promise<StockLevel | null> {
    const { storage } = this.deps.config;
    await storage.mergeStockSpellings?.(tenantId, sku);
    return storage.getStockLevel(tenantId, sku, this.deps.now());
  }

  async loadStock(tenantId: string, sku: string): Promise<StockLevel> {
    const stock = await this.findStock(tenantId, sku);
    if (!stock) {
      throw new HttpError(404, 'STOCK_NOT_FOUND', `No stock has been set for SKU "${sku}"`);
    }
    return stock;
  }

  async ensureCustomerPaymentProfile(
    tenantId: string,
    customerId: string,
    existing: Customer | null,
    options: {
      createIfMissing: boolean;
      defaultIdentities?: Customer['identities'];
      idempotencyKey?: string;
    },
  ): Promise<{ customer: Customer; provider: string; paymentCustomerId: string }> {
    if (existing) {
      const found = findExistingPaymentCustomer(existing.paymentCustomers);
      if (found) {
        return {
          customer: existing,
          provider: found.provider,
          paymentCustomerId: found.paymentCustomerId,
        };
      }
    }
    if (!this.deps.config.payments.ensureCustomer) {
      throw new HttpError(
        501,
        'PAYMENT_CUSTOMER_UNSUPPORTED',
        'The payment adapter does not support customer provisioning',
      );
    }
    return ensureStoredPaymentCustomer({
      tenantId,
      customerId,
      existingCustomer: existing,
      createCustomerIfMissing: options.createIfMissing,
      defaultIdentities: options.defaultIdentities,
      idempotencyKey: options.idempotencyKey,
      nowIso: this.deps.now(),
      storage: this.deps.config.storage,
      payments: this.deps.config.payments,
    });
  }

  async publishDefinitionsSequentially(
    tenantId: string,
    input: PublishDefinitionsInput,
  ): Promise<PublishDefinitionsResult> {
    const alreadyPublished: string[] = [];
    const savedProducts: Product[] = [];
    for (const entry of input.products ?? []) {
      try {
        const savedProduct = await this.deps.config.storage.saveProduct(
          tenantId,
          entry.product,
          entry.options,
        );
        savedProducts.push(savedProduct);
        alreadyPublished.push(`Product (${savedProduct.slug} v${savedProduct.version})`);
      } catch (error) {
        wrapPublishArtifactError(error, 'product', entry.product.id, 'Product', alreadyPublished);
      }
    }

    let savedRuleSet: RuleSet | undefined;
    if (input.ruleSet) {
      try {
        savedRuleSet = await this.deps.config.storage.saveRuleSet(
          tenantId,
          input.ruleSet.ruleSet,
          input.ruleSet.options,
        );
        alreadyPublished.push(`RuleSet (${savedRuleSet.id} v${savedRuleSet.version})`);
      } catch (error) {
        wrapPublishArtifactError(
          error,
          'ruleSet',
          input.ruleSet.ruleSet.id,
          'RuleSet',
          alreadyPublished,
        );
      }
    }

    let savedWorkflow: CheckoutWorkflow | undefined;
    if (input.workflow) {
      try {
        savedWorkflow = await this.deps.config.storage.saveWorkflow(
          tenantId,
          input.workflow.workflow,
          input.workflow.options,
        );
      } catch (error) {
        wrapPublishArtifactError(
          error,
          'workflow',
          input.workflow.workflow.id,
          'Workflow',
          alreadyPublished,
        );
      }
    }

    return {
      products: savedProducts,
      ...(savedRuleSet !== undefined ? { ruleSet: savedRuleSet } : {}),
      ...(savedWorkflow !== undefined ? { workflow: savedWorkflow } : {}),
    };
  }
}
