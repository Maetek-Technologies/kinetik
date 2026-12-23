import type {
  CheckoutSession,
  EventBusAdapter,
  PaymentAdapter,
  StorageAdapter,
  ValidationIssue,
  WorkflowActorRole,
  WorkflowEffect,
  WorkflowEffectType,
} from '@kinetix/core';

export interface KinetixAuthContext {
  userId: string;
  role: WorkflowActorRole;
  tenantId: string;
  metadata?: Record<string, unknown>;
}

export interface KinetixAuthConfig {
  verifyRequest: (
    request: Request,
  ) => Promise<KinetixAuthContext | null> | KinetixAuthContext | null;
}

export interface ExecutedEffectRecord {
  type: WorkflowEffectType;
  status: 'executed' | 'skipped';
  details?: Record<string, unknown>;
}

export interface EffectExecutionContext {
  tenantId: string;
  session: CheckoutSession;
  effect: WorkflowEffect;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  timestamp: string;
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: EventBusAdapter;
  generateId: (prefix: string) => string;
}

export type CustomEffectHandler = (
  ctx: EffectExecutionContext,
) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;

export interface KinetixServerConfig {
  storage: StorageAdapter;
  payments: PaymentAdapter;
  eventBus: EventBusAdapter;
  auth: KinetixAuthConfig;
  now?: () => string;
  generateId?: (prefix: string) => string;
  defaultQuoteTtlSeconds?: number;
  customEffectHandlers?: Record<string, CustomEffectHandler>;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  issues?: ValidationIssue[];
}

export interface ApiErrorEnvelope {
  ok: false;
  error: ApiErrorPayload;
}
