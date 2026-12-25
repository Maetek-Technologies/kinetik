# `@maetek/kinetik-core`

Zero-IO domain engine for the Kinetik commerce and fulfillment framework. Runs identically in Node.js, Bun, Cloudflare Workers, browsers, and Tauri v2 WebViews.

## Features

- **Product & Resource Schemas:** Discriminated union supporting `physical`, `on_demand_service`, `time_slot_resource`, and `digital` archetypes with tenant-defined JSON Schema input validation.
- **Customer & Multi-IdP Identity Schemas:** Canonical `CustomerSchema`, `CustomerIdentitySchema`, `CustomerProfileSchema`, `SavedAddressSchema`, and `validateCustomer` / `safeValidateCustomer` supporting saved addresses, PSP customer IDs (`paymentCustomers`), and tenant-defined loyalty/eligibility `attributes`.
- **Deterministic Pricing & Rules Engine:** Stateless 4-phase evaluator (`eligibility` → `base_rate` → `modifiers` → `fees_and_taxes`) producing auditable itemized quote traces in integer minor units.
- **Checkout Workflow State Machine:** Declarative directed state graph validator (supporting terminal-to-terminal transitions such as `REFUND`) and pure transition engine with `ASSIGN_OPERATOR`, `COLLECT_PAYMENT_SHORTFALL`, declarative `WorkflowState.timeout`, `WorkflowTransition.label`, `initialContextSchema`, `RESERVED_CONTEXT_KEYS`, strict payload filtering (`additionalProperties: false` default), role-based actor authorization, `valueFromFact` guards, idempotency replay, and ordered side-effect emission.
- **Adapter Contracts, Inventory Reservations, Pagination & Immutable Versioning:** Pure TypeScript interfaces (`StorageAdapter` including `listSessionsPage`, `listCustomersPage`, `listWorkflowVersions`, `listRuleSetVersions`, and customer/identity methods; `PaymentAdapter` with `ensureCustomer` and optional `paymentCustomerId`; `EventBusAdapter` with `subscribeTenant`) plus portable keyset cursors (`cursor.ts`) and deterministic planners (`planReservation`, `planProductVersion`, `planWorkflowVersion`, `planRuleSetVersion`).
- **Pure Geospatial & Money Primitives:** Deterministic rounding (`half_even`, `half_up`, `floor`, `ceil`), haversine distance calculations, and ray-casting polygon geofencing.

## Runtime Dependencies

- `zod` (no Node-only or native dependencies)

## License

MIT
