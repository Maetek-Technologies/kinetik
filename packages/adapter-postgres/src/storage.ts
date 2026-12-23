import {
  type CheckoutSession,
  type CheckoutWorkflow,
  type IdempotencyRecord,
  KinetixError,
  type ListProductsOptions,
  type Product,
  type RuleSet,
  type StorageAdapter,
  type StoredQuote,
} from '@maetek/kinetik-core';
import { and, eq, sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import {
  kinetixIdempotencyKeys,
  kinetixProducts,
  kinetixQuotes,
  kinetixRuleSets,
  kinetixSessions,
  kinetixWorkflows,
} from './schema';

// biome-ignore lint/suspicious/noExplicitAny: Accepts any Drizzle Postgres driver (pg, postgres.js, Neon, PGlite).
export type KinetixPostgresDb = PgDatabase<PgQueryResultHKT, any, any>;

export interface PostgresStorageAdapterOptions {
  db: KinetixPostgresDb;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === 'string') {
    return record.code;
  }
  if (typeof record.cause === 'object' && record.cause !== null) {
    const cause = record.cause as { code?: unknown };
    if (typeof cause.code === 'string') {
      return cause.code;
    }
  }
  return undefined;
}

export class PostgresStorageAdapter implements StorageAdapter {
  private readonly db: KinetixPostgresDb;

  constructor(options: PostgresStorageAdapterOptions) {
    this.db = options.db;
  }

  async saveProduct(tenantId: string, product: Product): Promise<Product> {
    try {
      await this.db
        .insert(kinetixProducts)
        .values({
          tenantId,
          id: product.id,
          slug: product.slug,
          active: product.active,
          definition: product,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [kinetixProducts.tenantId, kinetixProducts.id],
          set: {
            slug: product.slug,
            active: product.active,
            definition: product,
            updatedAt: new Date(),
          },
        });
      return product;
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        throw new KinetixError(
          'DUPLICATE_SLUG',
          `Product slug "${product.slug}" is already used by another product in tenant "${tenantId}"`,
          { tenantId, slug: product.slug },
        );
      }
      throw error;
    }
  }

  async getProductById(tenantId: string, productId: string): Promise<Product | null> {
    const rows = await this.db
      .select({ definition: kinetixProducts.definition })
      .from(kinetixProducts)
      .where(and(eq(kinetixProducts.tenantId, tenantId), eq(kinetixProducts.id, productId)))
      .limit(1);
    return rows[0]?.definition ?? null;
  }

  async getProductBySlug(tenantId: string, slug: string): Promise<Product | null> {
    const rows = await this.db
      .select({ definition: kinetixProducts.definition })
      .from(kinetixProducts)
      .where(and(eq(kinetixProducts.tenantId, tenantId), eq(kinetixProducts.slug, slug)))
      .limit(1);
    return rows[0]?.definition ?? null;
  }

  async listProducts(tenantId: string, options?: ListProductsOptions): Promise<Product[]> {
    const condition = options?.activeOnly
      ? and(eq(kinetixProducts.tenantId, tenantId), eq(kinetixProducts.active, true))
      : eq(kinetixProducts.tenantId, tenantId);

    const rows = await this.db
      .select({ definition: kinetixProducts.definition })
      .from(kinetixProducts)
      .where(condition);
    return rows.map((row) => row.definition);
  }

  async saveRuleSet(tenantId: string, ruleSet: RuleSet): Promise<RuleSet> {
    await this.db
      .insert(kinetixRuleSets)
      .values({
        tenantId,
        id: ruleSet.id,
        definition: ruleSet,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [kinetixRuleSets.tenantId, kinetixRuleSets.id],
        set: {
          definition: ruleSet,
          updatedAt: new Date(),
        },
      });
    return ruleSet;
  }

  async getRuleSetById(tenantId: string, ruleSetId: string): Promise<RuleSet | null> {
    const rows = await this.db
      .select({ definition: kinetixRuleSets.definition })
      .from(kinetixRuleSets)
      .where(and(eq(kinetixRuleSets.tenantId, tenantId), eq(kinetixRuleSets.id, ruleSetId)))
      .limit(1);
    return rows[0]?.definition ?? null;
  }

  async listRuleSets(tenantId: string): Promise<RuleSet[]> {
    const rows = await this.db
      .select({ definition: kinetixRuleSets.definition })
      .from(kinetixRuleSets)
      .where(eq(kinetixRuleSets.tenantId, tenantId));
    return rows.map((row) => row.definition);
  }

  async saveWorkflow(tenantId: string, workflow: CheckoutWorkflow): Promise<CheckoutWorkflow> {
    await this.db
      .insert(kinetixWorkflows)
      .values({
        tenantId,
        id: workflow.id,
        definition: workflow,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [kinetixWorkflows.tenantId, kinetixWorkflows.id],
        set: {
          definition: workflow,
          updatedAt: new Date(),
        },
      });
    return workflow;
  }

  async getWorkflowById(tenantId: string, workflowId: string): Promise<CheckoutWorkflow | null> {
    const rows = await this.db
      .select({ definition: kinetixWorkflows.definition })
      .from(kinetixWorkflows)
      .where(and(eq(kinetixWorkflows.tenantId, tenantId), eq(kinetixWorkflows.id, workflowId)))
      .limit(1);
    return rows[0]?.definition ?? null;
  }

  async listWorkflows(tenantId: string): Promise<CheckoutWorkflow[]> {
    const rows = await this.db
      .select({ definition: kinetixWorkflows.definition })
      .from(kinetixWorkflows)
      .where(eq(kinetixWorkflows.tenantId, tenantId));
    return rows.map((row) => row.definition);
  }

  async saveQuote(tenantId: string, quote: StoredQuote): Promise<StoredQuote> {
    await this.db
      .insert(kinetixQuotes)
      .values({
        tenantId,
        id: quote.id,
        productId: quote.productId,
        expiresAt: new Date(quote.expiresAt),
        payload: quote,
        createdAt: new Date(quote.createdAt),
      })
      .onConflictDoUpdate({
        target: [kinetixQuotes.tenantId, kinetixQuotes.id],
        set: {
          productId: quote.productId,
          expiresAt: new Date(quote.expiresAt),
          payload: quote,
        },
      });
    return quote;
  }

  async getQuoteById(tenantId: string, quoteId: string): Promise<StoredQuote | null> {
    const rows = await this.db
      .select({ payload: kinetixQuotes.payload })
      .from(kinetixQuotes)
      .where(and(eq(kinetixQuotes.tenantId, tenantId), eq(kinetixQuotes.id, quoteId)))
      .limit(1);
    return rows[0]?.payload ?? null;
  }

  async saveSession(tenantId: string, session: CheckoutSession): Promise<CheckoutSession> {
    await this.db
      .insert(kinetixSessions)
      .values({
        tenantId,
        id: session.id,
        workflowId: session.workflowId,
        productId: session.productId,
        currentState: session.currentState,
        status: session.status,
        payload: session,
        updatedAt: new Date(session.updatedAt),
      })
      .onConflictDoUpdate({
        target: [kinetixSessions.tenantId, kinetixSessions.id],
        set: {
          workflowId: session.workflowId,
          productId: session.productId,
          currentState: session.currentState,
          status: session.status,
          payload: session,
          updatedAt: new Date(session.updatedAt),
        },
      });
    return session;
  }

  async compareAndSaveSession(
    tenantId: string,
    session: CheckoutSession,
    expectedRevision: number | null,
  ): Promise<boolean> {
    const values = {
      workflowId: session.workflowId,
      productId: session.productId,
      currentState: session.currentState,
      status: session.status,
      payload: session,
      updatedAt: new Date(session.updatedAt),
    };

    if (expectedRevision === null) {
      const inserted = await this.db
        .insert(kinetixSessions)
        .values({ tenantId, id: session.id, ...values })
        .onConflictDoNothing()
        .returning({ id: kinetixSessions.id });
      return inserted.length > 0;
    }

    const updated = await this.db
      .update(kinetixSessions)
      .set(values)
      .where(
        and(
          eq(kinetixSessions.tenantId, tenantId),
          eq(kinetixSessions.id, session.id),
          sql`coalesce((${kinetixSessions.payload}->>'revision')::integer, 0) = ${expectedRevision}`,
        ),
      )
      .returning({ id: kinetixSessions.id });
    return updated.length > 0;
  }

  async getSessionById(tenantId: string, sessionId: string): Promise<CheckoutSession | null> {
    const rows = await this.db
      .select({ payload: kinetixSessions.payload })
      .from(kinetixSessions)
      .where(and(eq(kinetixSessions.tenantId, tenantId), eq(kinetixSessions.id, sessionId)))
      .limit(1);
    return rows[0]?.payload ?? null;
  }

  async getIdempotencyRecord(
    tenantId: string,
    scope: string,
    key: string,
  ): Promise<IdempotencyRecord | null> {
    const rows = await this.db
      .select({
        key: kinetixIdempotencyKeys.key,
        tenantId: kinetixIdempotencyKeys.tenantId,
        scope: kinetixIdempotencyKeys.scope,
        statusCode: kinetixIdempotencyKeys.statusCode,
        requestHash: kinetixIdempotencyKeys.requestHash,
        responseBody: kinetixIdempotencyKeys.responseBody,
        createdAt: kinetixIdempotencyKeys.createdAt,
      })
      .from(kinetixIdempotencyKeys)
      .where(
        and(
          eq(kinetixIdempotencyKeys.tenantId, tenantId),
          eq(kinetixIdempotencyKeys.scope, scope),
          eq(kinetixIdempotencyKeys.key, key),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      key: row.key,
      tenantId: row.tenantId,
      scope: row.scope,
      statusCode: row.statusCode,
      ...(row.requestHash ? { requestHash: row.requestHash } : {}),
      responseBody: row.responseBody,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async claimIdempotencyRecord(tenantId: string, record: IdempotencyRecord): Promise<boolean> {
    const inserted = await this.db
      .insert(kinetixIdempotencyKeys)
      .values({
        tenantId,
        scope: record.scope,
        key: record.key,
        statusCode: record.statusCode,
        requestHash: record.requestHash,
        responseBody: record.responseBody,
        createdAt: new Date(record.createdAt),
      })
      .onConflictDoNothing()
      .returning({ key: kinetixIdempotencyKeys.key });
    return inserted.length > 0;
  }

  async saveIdempotencyRecord(
    tenantId: string,
    record: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    await this.db
      .insert(kinetixIdempotencyKeys)
      .values({
        tenantId,
        scope: record.scope,
        key: record.key,
        statusCode: record.statusCode,
        requestHash: record.requestHash,
        responseBody: record.responseBody,
        createdAt: new Date(record.createdAt),
      })
      .onConflictDoUpdate({
        target: [
          kinetixIdempotencyKeys.tenantId,
          kinetixIdempotencyKeys.scope,
          kinetixIdempotencyKeys.key,
        ],
        set: {
          statusCode: record.statusCode,
          requestHash: record.requestHash,
          responseBody: record.responseBody,
        },
      });
    return record;
  }
}
