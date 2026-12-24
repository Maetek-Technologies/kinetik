// Errors
export {
  type EligibilityRejection,
  KinetikEligibilityError,
  KinetikError,
  KinetikRuleError,
  KinetikValidationError,
  KinetikWorkflowError,
  type ValidationIssue,
  type WorkflowErrorCode,
  type WorkflowErrorContext,
} from './errors';

// Primitives: Money
export {
  type CurrencyCode,
  CurrencyCodeSchema,
  type MinorUnits,
  MinorUnitsSchema,
  type Money,
  MoneySchema,
  multiplyMinorUnits,
  type RoundingMode,
  RoundingModeSchema,
  roundMinorUnits,
} from './primitives/money';

// Primitives: Geo
export {
  type GeoPoint,
  GeoPointSchema,
  type GeoPolygon,
  GeoPolygonSchema,
  haversineDistanceKm,
  haversineDistanceMiles,
  isPointInPolygon,
  isPointWithinRadiusKm,
} from './primitives/geo';

// Primitives: JSON Schema
export {
  type JsonSchemaFormat,
  JsonSchemaFormatSchema,
  type JsonSchemaObject,
  JsonSchemaObjectSchema,
  type JsonSchemaPrimitiveType,
  JsonSchemaPrimitiveTypeSchema,
  type JsonSchemaProperty,
  JsonSchemaPropertySchema,
  type JsonSchemaValidationIssue,
  type JsonSchemaValidationResult,
  validateAgainstJsonSchema,
} from './primitives/json-schema';

// Products
export {
  type CancellationPolicy,
  CancellationPolicySchema,
  DigitalFulfillmentConfigSchema,
  type DigitalProduct,
  DigitalProductSchema,
  type OnDemandService,
  OnDemandServiceFulfillmentConfigSchema,
  OnDemandServiceSchema,
  type PhysicalGood,
  PhysicalFulfillmentConfigSchema,
  PhysicalGoodSchema,
  type Product,
  type ProductArchetype,
  ProductArchetypeSchema,
  type ProductDefinition,
  ProductDefinitionSchema,
  ProductSchema,
  type ServiceTier,
  ServiceTierSchema,
  type TimeSlotResource,
  TimeSlotResourceFulfillmentConfigSchema,
  TimeSlotResourceSchema,
} from './products/schema';
export {
  type SafeValidationResult,
  safeValidateProduct,
  validateProduct,
  validateProductInputs,
} from './products/validator';

// Pricing & Rules Engine
export {
  type CartContext,
  CartContextSchema,
  type CommerceRule,
  CommerceRuleSchema,
  type ConditionGroup,
  ConditionGroupSchema,
  type ConditionOperator,
  ConditionOperatorSchema,
  type EnvironmentContext,
  EnvironmentContextSchema,
  type PricingAction,
  PricingActionSchema,
  type PricingPhase,
  PricingPhaseSchema,
  type RuleCondition,
  RuleConditionSchema,
  type RuleSet,
  RuleSetSchema,
} from './pricing/schema';
export {
  type ConditionEvalDetail,
  type ConditionEvaluationResult,
  type EvaluatePricingOptions,
  evaluateConditionGroup,
  evaluatePricing,
  PRICING_PHASE_ORDER,
  type QuoteLineItem,
  type QuotePhaseTotals,
  type QuoteResult,
  resolveFact,
  RuleEngine,
  type RuleTraceEntry,
  safeValidateRuleSet,
  validateRuleSet,
} from './pricing/engine';
export {
  type BuildPricingAuditInput,
  type LineItemDiff,
  type PricingAuditRecord,
  type PricingAuditSignature,
  type PricingReplayDelta,
  type ReplaySessionPricingInput,
  type SessionReplayResult,
  buildPricingAuditRecord,
  replaySessionPricing,
  verifyPricingAuditRecord,
} from './pricing/audit';
export {
  type MonotonicityCheck,
  type RuleInvariantOptions,
  type RuleInvariantReport,
  type RuleInvariantScenario,
  type RuleInvariantViolation,
  type RuleRegressionDiff,
  type RuleRegressionOptions,
  type RuleRegressionReport,
  checkRuleInvariants,
  compareRuleSetRegression,
} from './pricing/invariants';

// Checkout Workflow State Machine
export {
  type CheckoutSession,
  CheckoutSessionSchema,
  type CheckoutWorkflow,
  CheckoutWorkflowSchema,
  findReservedContextKeys,
  type PendingTransition,
  PendingTransitionSchema,
  RESERVED_CONTEXT_KEYS,
  type SessionPaymentEntry,
  SessionPaymentEntrySchema,
  type SessionPaymentKind,
  SessionPaymentKindSchema,
  SessionPaymentStatusSchema,
  type TransitionHistoryEntry,
  TransitionHistoryEntrySchema,
  type UiStep,
  UiStepSchema,
  type UiStepType,
  UiStepTypeSchema,
  validateWorkflowGraph,
  type WorkflowActor,
  type WorkflowActorRole,
  WorkflowActorRoleSchema,
  WorkflowActorSchema,
  type WorkflowEffect,
  WorkflowEffectSchema,
  type WorkflowEffectType,
  WorkflowEffectTypeSchema,
  type WorkflowGraphIssue,
  type WorkflowStateNode,
  WorkflowStateNodeSchema,
  type WorkflowTransition,
  WorkflowTransitionSchema,
} from './workflow/schema';
export {
  type CanTransitionResult,
  type CreateCheckoutSessionParams,
  type CreateCheckoutSessionResult,
  canTransition,
  createCheckoutSession,
  getAvailableTransitions,
  safeValidateWorkflow,
  type TransitionRequest,
  type TransitionResult,
  transitionSession,
  validateWorkflow,
  WorkflowEngine,
} from './workflow/engine';

// Customers & Multi-IdP Identities
export {
  type Customer,
  type CustomerIdentity,
  CustomerIdentitySchema,
  type CustomerProfile,
  CustomerProfileSchema,
  CustomerSchema,
  type CustomerStatus,
  CustomerStatusSchema,
  type SavedAddress,
  SavedAddressSchema,
  safeValidateCustomer,
  validateCustomer,
} from './customers/schema';

// Adapter Contracts
export type {
  CapturePaymentInput,
  CreatePaymentHoldInput,
  EnsurePaymentCustomerInput,
  EventBusAdapter,
  EventSubscriber,
  IdempotencyRecord,
  KinetikStreamEvent,
  KinetikStreamEventType,
  ListCustomersOptions,
  ListProductsOptions,
  ListSessionsOptions,
  PaymentAdapter,
  PaymentCustomerRecord,
  PaymentIntentRecord,
  PaymentIntentStatus,
  PaymentWebhookEvent,
  PaymentWebhookRequest,
  RefundPaymentInput,
  ReleasePaymentHoldInput,
  StorageAdapter,
  StoredQuote,
} from './adapters/contracts';
export {
  type InventoryReservation,
  type ReservationStatus,
  type StockLevel,
  formatSlotSku,
  isReservationActive,
  planReservation,
} from './inventory/reservations';
export type {
  ExpiringHoldItem,
  ReconciledTransitionItem,
  ReconciliationOptions,
  ReconciliationReport,
  ReconciliationStuckOutcome,
  ReconciliationSummary,
  ShortfallItem,
} from './reconciliation/types';
export { canonicalJson } from './primitives/canonical-json';
export { planRuleSetVersion, planWorkflowVersion } from './primitives/versioning';
