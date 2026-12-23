import {
  type CheckoutSession,
  type CheckoutWorkflow,
  type IdempotencyRecord,
  type InventoryReservation,
  KinetixError,
  type ListProductsOptions,
  type Product,
  type RuleSet,
  type StockLevel,
  type StorageAdapter,
  type StoredQuote,
  planReservation,
  planWorkflowVersion,
} from '@maetek/kinetik-core';
import { and, asc, desc, eq, lte, ne, sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import {
  kinetixIdempotencyKeys,
  kinetixProducts,
  kinetixQuotes,
  kinetixReservations,
  kinetixRuleSets,
  kinetixSessions,
  kinetixStock,
  kinetixWorkflowVersions,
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

const MAX_VERSION_ATTEMPTS = 50;

type ReservationRow = typeof kinetixReservations.$inferSelect;

function toReservation(row: ReservationRow): InventoryReservation {
  return {
    id: row.id,
    sku: row.sku,
    quantity: row.quantity,
    status: row.status,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

/** SQL counterpart of isReservationActive(). */
function isActiveSql(now: string) {
  return sql`(${kinetixReservations.status} = 'locked' OR (${kinetixReservations.status} = 'held' AND ${kinetixReservations.expiresAt} > ${now}::timestamptz))`;
}

const reservedUnitsSql = sql<number>`coalesce(sum(${kinetixReservations.quantity}), 0)::integer`;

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
    const saved = await this.insertWorkflowVersion(tenantId, workflow);
    // Also when nothing changed, in case an earlier save was interrupted before this step.
    const values = { definition: saved, updatedAt: new Date() };
    await this.db
      .insert(kinetixWorkflows)
      .values({ tenantId, id: saved.id, ...values })
      .onConflictDoUpdate({
        target: [kinetixWorkflows.tenantId, kinetixWorkflows.id],
        set: values,
        // A concurrent save may already have published a later version.
        setWhere: sql`(${kinetixWorkflows.definition}->>'version')::bigint < ${saved.version}`,
      });
    return saved;
  }

  private async insertWorkflowVersion(
    tenantId: string,
    workflow: CheckoutWorkflow,
  ): Promise<CheckoutWorkflow> {
    for (let attempt = 0; attempt < MAX_VERSION_ATTEMPTS; attempt += 1) {
      const rows = await this.db
        .select({ definition: kinetixWorkflowVersions.definition })
        .from(kinetixWorkflowVersions)
        .where(
          and(
            eq(kinetixWorkflowVersions.tenantId, tenantId),
            eq(kinetixWorkflowVersions.id, workflow.id),
          ),
        )
        .orderBy(desc(kinetixWorkflowVersions.version))
        .limit(1);
      const latest = rows[0]?.definition ?? null;
      const next = planWorkflowVersion(latest, workflow);
      if (next === latest) {
        return latest;
      }
      const inserted = await this.db
        .insert(kinetixWorkflowVersions)
        .values({ tenantId, id: next.id, version: next.version, definition: next })
        .onConflictDoNothing()
        .returning({ version: kinetixWorkflowVersions.version });
      if (inserted.length > 0) {
        return next;
      }
      // Another save took this version number.
    }
    throw new KinetixError(
      'CONFLICT',
      `Workflow "${workflow.id}" is being changed by other requests; try again`,
    );
  }

  async getWorkflowById(tenantId: string, workflowId: string): Promise<CheckoutWorkflow | null> {
    const rows = await this.db
      .select({ definition: kinetixWorkflows.definition })
      .from(kinetixWorkflows)
      .where(and(eq(kinetixWorkflows.tenantId, tenantId), eq(kinetixWorkflows.id, workflowId)))
      .limit(1);
    return rows[0]?.definition ?? null;
  }

  async getWorkflowVersion(
    tenantId: string,
    workflowId: string,
    version: number,
  ): Promise<CheckoutWorkflow | null> {
    const rows = await this.db
      .select({ definition: kinetixWorkflowVersions.definition })
      .from(kinetixWorkflowVersions)
      .where(
        and(
          eq(kinetixWorkflowVersions.tenantId, tenantId),
          eq(kinetixWorkflowVersions.id, workflowId),
          eq(kinetixWorkflowVersions.version, version),
        ),
      )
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

  async getStockLevel(tenantId: string, sku: string, now: string): Promise<StockLevel | null> {
    const levels = await this.queryStockLevels(tenantId, now, sku);
    return levels[0] ?? null;
  }

  async listStockLevels(tenantId: string, now: string): Promise<StockLevel[]> {
    return this.queryStockLevels(tenantId, now);
  }

  private async queryStockLevels(
    tenantId: string,
    now: string,
    sku?: string,
  ): Promise<StockLevel[]> {
    const rows = await this.db
      .select({
        sku: kinetixStock.sku,
        onHand: kinetixStock.onHand,
        reserved: reservedUnitsSql,
      })
      .from(kinetixStock)
      .leftJoin(
        kinetixReservations,
        and(
          eq(kinetixReservations.tenantId, kinetixStock.tenantId),
          eq(kinetixReservations.sku, kinetixStock.sku),
          isActiveSql(now),
        ),
      )
      .where(and(eq(kinetixStock.tenantId, tenantId), sku ? eq(kinetixStock.sku, sku) : undefined))
      .groupBy(kinetixStock.sku, kinetixStock.onHand)
      .orderBy(asc(kinetixStock.sku));
    return rows.map((row) => ({ ...row, available: Math.max(0, row.onHand - row.reserved) }));
  }

  async setStockOnHand(tenantId: string, sku: string, onHand: number): Promise<void> {
    const values = { onHand, updatedAt: new Date() };
    await this.db
      .insert(kinetixStock)
      .values({ tenantId, sku, ...values })
      .onConflictDoUpdate({ target: [kinetixStock.tenantId, kinetixStock.sku], set: values });
  }

  async adjustStockOnHand(tenantId: string, sku: string, delta: number): Promise<boolean> {
    const set = { onHand: sql`${kinetixStock.onHand} + ${delta}`, updatedAt: new Date() };
    if (delta >= 0) {
      await this.db
        .insert(kinetixStock)
        .values({ tenantId, sku, onHand: delta })
        .onConflictDoUpdate({ target: [kinetixStock.tenantId, kinetixStock.sku], set });
      return true;
    }
    const updated = await this.db
      .update(kinetixStock)
      .set(set)
      .where(
        and(
          eq(kinetixStock.tenantId, tenantId),
          eq(kinetixStock.sku, sku),
          sql`${kinetixStock.onHand} + ${delta} >= 0`,
        ),
      )
      .returning({ sku: kinetixStock.sku });
    return updated.length > 0;
  }

  async getReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<InventoryReservation | null> {
    const rows = await this.db
      .select()
      .from(kinetixReservations)
      .where(
        and(eq(kinetixReservations.tenantId, tenantId), eq(kinetixReservations.id, reservationId)),
      )
      .limit(1);
    return rows[0] ? toReservation(rows[0]) : null;
  }

  async applyReservation(
    tenantId: string,
    next: InventoryReservation,
    now: string,
  ): Promise<boolean> {
    const isStock = and(eq(kinetixStock.tenantId, tenantId), eq(kinetixStock.sku, next.sku));
    // Read committed, so that the reads after the row lock see what earlier holders of it wrote.
    return this.db.transaction(
      async (tx) => {
        const [stock] = await tx
          .select({ onHand: kinetixStock.onHand })
          .from(kinetixStock)
          .where(isStock)
          .for('update');
        const [previous] = await tx
          .select()
          .from(kinetixReservations)
          .where(
            and(eq(kinetixReservations.tenantId, tenantId), eq(kinetixReservations.id, next.id)),
          );
        const [others] = await tx
          .select({ units: reservedUnitsSql })
          .from(kinetixReservations)
          .where(
            and(
              eq(kinetixReservations.tenantId, tenantId),
              eq(kinetixReservations.sku, next.sku),
              ne(kinetixReservations.id, next.id),
              isActiveSql(now),
            ),
          );

        const plan = planReservation({
          onHand: stock?.onHand ?? 0,
          reservedByOthers: others?.units ?? 0,
          previous: previous ? toReservation(previous) : null,
          next,
          now,
        });
        if (!plan) {
          return false;
        }

        if (stock && plan.onHand !== stock.onHand) {
          await tx
            .update(kinetixStock)
            .set({ onHand: plan.onHand, updatedAt: new Date() })
            .where(isStock);
        }
        const values = {
          sku: next.sku,
          quantity: next.quantity,
          status: next.status,
          expiresAt: next.expiresAt ? new Date(next.expiresAt) : null,
          updatedAt: new Date(),
        };
        await tx
          .insert(kinetixReservations)
          .values({ tenantId, id: next.id, ...values })
          .onConflictDoUpdate({
            target: [kinetixReservations.tenantId, kinetixReservations.id],
            set: values,
          });
        return true;
      },
      { isolationLevel: 'read committed' },
    );
  }

  async listOverdueReservations(
    tenantId: string,
    sku: string,
    now: string,
    limit: number,
  ): Promise<InventoryReservation[]> {
    const rows = await this.db
      .select()
      .from(kinetixReservations)
      .where(
        and(
          eq(kinetixReservations.tenantId, tenantId),
          eq(kinetixReservations.sku, sku),
          eq(kinetixReservations.status, 'locked'),
          lte(kinetixReservations.expiresAt, new Date(now)),
        ),
      )
      .orderBy(asc(kinetixReservations.expiresAt))
      .limit(limit);
    return rows.map(toReservation);
  }
}
