import readline from 'node:readline';
import {
  BRAND_PALETTE,
  KINETIK_TARGET_PRESETS,
  KINETIK_W3C_TOKENS,
  flattenTokens,
} from '@maetek/kinetik-tokens';
import {
  LAYOUT_ARCHETYPE_RULES,
  REFERENCE_SCREEN_ARCHETYPES,
  safeValidateScreenArchetype,
} from '@maetek/kinetik-ui/archetypes';
import { z } from 'zod';
import { runReplayInProcess } from './commands/replay';
import { runInvariantsInProcess, runSimulateInProcess } from './commands/simulate';
import { type ValidationKind, validateDomainDocument } from './commands/validate';
import { KINETIK_UI_TAXONOMY } from './taxonomy';
import { CLI_VERSION } from './version';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = '@maetek/kinetik-cli';
export const MCP_SERVER_VERSION = CLI_VERSION;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const CART_INPUT_SCHEMA = {
  type: 'object',
  description: 'Cart context passed to evaluatePricing().',
  properties: {
    quantity: { type: 'integer', minimum: 1, default: 1 },
    inputs: {
      type: 'object',
      description: 'Customer input fields matching product.inputSchema (e.g. origin, vehicleTier).',
    },
    metrics: {
      type: 'object',
      description: 'Metered numeric facts (e.g. { distanceMiles: 4, durationMinutes: 12 }).',
    },
    promoCodes: { type: 'array', items: { type: 'string' } },
    customer: { type: 'object', description: 'Optional trusted customer attributes.' },
    metadata: { type: 'object' },
  },
} as const;

const ENVIRONMENT_INPUT_SCHEMA = {
  type: 'object',
  description:
    'Optional environment context. When provided, `timestamp` is required and `geofences` is an object keyed by fence name (not an array).',
  required: ['timestamp'],
  properties: {
    timestamp: { type: 'string', description: 'ISO-8601 timestamp string.' },
    hourOfDay: { type: 'integer', minimum: 0, maximum: 23 },
    dayOfWeek: { type: 'integer', minimum: 0, maximum: 6 },
    demandRatio: { type: 'number', minimum: 0 },
    region: { type: 'string' },
    geofences: {
      type: 'object',
      description: 'Map of geofence name -> polygon array of { lat, lng } points.',
    },
    metadata: { type: 'object' },
  },
} as const;

const SIMULATION_EVENT_INPUT_SCHEMA = {
  type: 'object',
  required: ['event', 'actor'],
  properties: {
    event: { type: 'string', description: 'Workflow transition event name (e.g. "TRIP_STARTED").' },
    actor: {
      type: 'object',
      required: ['id', 'role'],
      properties: {
        id: { type: 'string' },
        role: { type: 'string', enum: ['customer', 'operator', 'admin', 'system'] },
      },
    },
    payload: { type: 'object' },
    idempotencyKey: { type: 'string' },
    timestamp: { type: 'string' },
  },
} as const;

const SIMULATION_SESSION_INPUT_SCHEMA = {
  type: 'object',
  description: 'Optional starting session overrides for workflow simulation.',
  properties: {
    id: { type: 'string' },
    productId: { type: 'string' },
    quoteId: { type: 'string' },
    timestamp: { type: 'string' },
    initialContext: { type: 'object' },
  },
} as const;

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'kinetik_list_tokens',
    description:
      'Lists canonical @maetek/kinetik-tokens W3C tokens, CSS variables, and target presets.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prefix: { type: 'string', description: 'Optional dot-path filter (e.g. "color.brand").' },
      },
    },
  },
  {
    name: 'kinetik_list_components',
    description:
      'Returns the @maetek/kinetik-ui adaptive primitives and commerce component taxonomy.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        category: {
          type: 'string',
          enum: ['provider', 'adaptive_primitive', 'commerce_component'],
        },
      },
    },
  },
  {
    name: 'kinetik_get_archetype_rules',
    description: 'Returns enforceable Zod layout archetype rules and reference screens per target.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: { type: 'string', enum: ['web', 'desktop', 'mobile'] },
      },
    },
  },
  {
    name: 'kinetik_validate_screen',
    description: 'Validates a screen definition against @maetek/kinetik-ui/archetypes.',
    inputSchema: {
      type: 'object',
      required: ['screen'],
      properties: {
        screen: { type: 'object', description: 'ScreenArchetypeDefinition payload.' },
      },
    },
  },
  {
    name: 'kinetik_validate_domain',
    description: 'Validates a config, product, ruleset, workflow, or screen JSON document.',
    inputSchema: {
      type: 'object',
      required: ['kind', 'document'],
      properties: {
        kind: { type: 'string', enum: ['config', 'product', 'ruleset', 'workflow', 'screen'] },
        document: { description: 'Raw JSON value to validate.' },
      },
    },
  },
  {
    name: 'kinetik_simulate_pricing',
    description:
      'Runs deterministic in-process pricing evaluation via @maetek/kinetik-core. Example cart: { inputs: { vehicleTier: "standard" }, metrics: { distanceMiles: 4 }, quantity: 1 }. Example environment: { timestamp: "2026-12-24T18:00:00Z", hourOfDay: 18, geofences: { downtown: [{ lat: 37.7, lng: -122.5 }] } }.',
    inputSchema: {
      type: 'object',
      required: ['product', 'ruleSet', 'cart'],
      properties: {
        product: { type: 'object', description: 'Product definition matching ProductSchema.' },
        ruleSet: { type: 'object', description: 'RuleSet definition matching RuleSetSchema.' },
        cart: CART_INPUT_SCHEMA,
        environment: ENVIRONMENT_INPUT_SCHEMA,
      },
    },
  },
  {
    name: 'kinetik_simulate_workflow',
    description:
      'Runs in-process pricing + checkout workflow state machine transitions via @maetek/kinetik-core. Example events: [{ event: "AUTHORIZE_PAYMENT", actor: { id: "u1", role: "customer" }, payload: { paymentMethodId: "pm_card" } }].',
    inputSchema: {
      type: 'object',
      required: ['product', 'ruleSet', 'cart', 'workflow'],
      properties: {
        product: { type: 'object', description: 'Product definition matching ProductSchema.' },
        ruleSet: { type: 'object', description: 'RuleSet definition matching RuleSetSchema.' },
        cart: CART_INPUT_SCHEMA,
        environment: ENVIRONMENT_INPUT_SCHEMA,
        workflow: {
          type: 'object',
          description: 'CheckoutWorkflow definition matching CheckoutWorkflowSchema.',
        },
        session: SIMULATION_SESSION_INPUT_SCHEMA,
        events: {
          type: 'array',
          description: 'Ordered sequence of transition events to simulate.',
          items: SIMULATION_EVENT_INPUT_SCHEMA,
        },
      },
    },
  },
  {
    name: 'kinetik_replay_pricing',
    description:
      'Re-evaluates a checkout session quote (and optional metered final quote) against its pinned ruleset version to verify zero drift, and optionally diffs against a candidateRuleSet.',
    inputSchema: {
      type: 'object',
      required: ['session', 'quote', 'product', 'pinnedRuleSet'],
      properties: {
        session: { type: 'object', description: 'CheckoutSession JSON object.' },
        quote: { type: 'object', description: 'StoredQuote JSON object.' },
        product: { type: 'object', description: 'Product definition matching ProductSchema.' },
        pinnedRuleSet: {
          type: 'object',
          description: 'Original RuleSet version pinned when the quote was created.',
        },
        candidateRuleSet: {
          type: 'object',
          description: 'Optional candidate RuleSet to diff line items and totals against.',
        },
      },
    },
  },
  {
    name: 'kinetik_check_rule_invariants',
    description:
      'Checks deterministic pricing invariants (non-negative totals, line-item sum equality, expected eligibility, min/max bounds, and monotonicity) across a batch of scenarios.',
    inputSchema: {
      type: 'object',
      required: ['product', 'ruleSet', 'scenarios'],
      properties: {
        product: { type: 'object', description: 'Product definition matching ProductSchema.' },
        ruleSet: { type: 'object', description: 'RuleSet definition matching RuleSetSchema.' },
        scenarios: {
          type: 'array',
          description:
            'Array of { id, cart, environment?, expectEligible?, minTotalMinor?, maxTotalMinor? }.',
          items: { type: 'object' },
        },
        options: {
          type: 'object',
          description:
            'Optional { requireNonNegativeTotals, requireLineItemSumMatch, monotonicity }.',
        },
      },
    },
  },
];

export const MCP_RESOURCES = [
  {
    uri: 'kinetik://tokens/w3c',
    name: 'Kinetik W3C Design Tokens',
    description: 'Canonical @maetek/kinetik-tokens W3C JSON definition and brand palette.',
    mimeType: 'application/json',
  },
  {
    uri: 'kinetik://archetypes/rules',
    name: 'Kinetik Layout Archetype Rules',
    description: 'Enforceable layout archetype constraints for web, desktop, and mobile.',
    mimeType: 'application/json',
  },
  {
    uri: 'kinetik://ui/taxonomy',
    name: 'Kinetik UI Component Taxonomy',
    description: 'Adaptive Kinetik.* primitives and commerce components catalog.',
    mimeType: 'application/json',
  },
] as const;

const ListTokensArgsSchema = z.object({ prefix: z.string().optional() }).strict();
const ListComponentsArgsSchema = z
  .object({
    category: z.enum(['provider', 'adaptive_primitive', 'commerce_component']).optional(),
  })
  .strict();
const GetArchetypeRulesArgsSchema = z
  .object({
    target: z.enum(['web', 'desktop', 'mobile']).optional(),
  })
  .strict();
const ValidateScreenArgsSchema = z.object({
  screen: z.record(z.string(), z.unknown()),
});
const ValidateDomainArgsSchema = z.object({
  kind: z.enum(['config', 'product', 'ruleset', 'workflow', 'screen']),
  document: z.unknown().refine((v) => v !== undefined, { message: 'document is required' }),
});
const SimulatePricingArgsSchema = z.object({
  product: z.record(z.string(), z.unknown()),
  ruleSet: z.record(z.string(), z.unknown()),
  cart: z.record(z.string(), z.unknown()),
  environment: z.record(z.string(), z.unknown()).optional(),
});
const SimulateWorkflowArgsSchema = z.object({
  product: z.record(z.string(), z.unknown()),
  ruleSet: z.record(z.string(), z.unknown()),
  cart: z.record(z.string(), z.unknown()),
  environment: z.record(z.string(), z.unknown()).optional(),
  workflow: z.record(z.string(), z.unknown()),
  session: z.record(z.string(), z.unknown()).optional(),
  events: z.array(z.record(z.string(), z.unknown())).optional(),
});
const ReplayPricingArgsSchema = z.object({
  session: z.record(z.string(), z.unknown()),
  quote: z.record(z.string(), z.unknown()),
  product: z.record(z.string(), z.unknown()),
  pinnedRuleSet: z.record(z.string(), z.unknown()),
  candidateRuleSet: z.record(z.string(), z.unknown()).optional(),
});
const CheckRuleInvariantsArgsSchema = z.object({
  product: z.record(z.string(), z.unknown()),
  ruleSet: z.record(z.string(), z.unknown()),
  scenarios: z.array(z.record(z.string(), z.unknown())),
  options: z.record(z.string(), z.unknown()).optional(),
});

function toolTextResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function invalidArgsResult(toolName: string, error: z.ZodError) {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join('.') || 'arguments',
    message: issue.message,
  }));
  const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  return toolTextResult(
    {
      ok: false,
      error: `Invalid arguments for "${toolName}": ${summary}`,
      issues,
    },
    true,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function callTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'kinetik_list_tokens': {
      const parsed = ListTokensArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const { prefix } = parsed.data;
      const tokens = flattenTokens(KINETIK_W3C_TOKENS).filter((token) =>
        prefix ? token.path.startsWith(prefix) : true,
      );
      return toolTextResult({
        brandPalette: BRAND_PALETTE,
        targetPresets: KINETIK_TARGET_PRESETS,
        tokens,
      });
    }
    case 'kinetik_list_components': {
      const parsed = ListComponentsArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const { category } = parsed.data;
      const components = KINETIK_UI_TAXONOMY.filter((entry) =>
        category ? entry.category === category : true,
      );
      return toolTextResult({ components });
    }
    case 'kinetik_get_archetype_rules': {
      const parsed = GetArchetypeRulesArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const { target } = parsed.data;
      return toolTextResult({
        rules: target ? { [target]: LAYOUT_ARCHETYPE_RULES[target] } : LAYOUT_ARCHETYPE_RULES,
        references: target
          ? Object.values(REFERENCE_SCREEN_ARCHETYPES).filter((item) => item.target === target)
          : REFERENCE_SCREEN_ARCHETYPES,
      });
    }
    case 'kinetik_validate_screen': {
      const parsed = ValidateScreenArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = safeValidateScreenArchetype(parsed.data.screen);
      return toolTextResult(result, !result.valid);
    }
    case 'kinetik_validate_domain': {
      const parsed = ValidateDomainArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = validateDomainDocument(
        parsed.data.kind as ValidationKind,
        parsed.data.document,
      );
      return toolTextResult(result, !result.valid);
    }
    case 'kinetik_simulate_pricing': {
      const parsed = SimulatePricingArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = runSimulateInProcess({
        product: parsed.data.product,
        ruleSet: parsed.data.ruleSet,
        cart: parsed.data.cart,
        environment: parsed.data.environment,
      });
      return toolTextResult(result, !result.ok);
    }
    case 'kinetik_simulate_workflow': {
      const parsed = SimulateWorkflowArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = runSimulateInProcess({
        product: parsed.data.product,
        ruleSet: parsed.data.ruleSet,
        cart: parsed.data.cart,
        environment: parsed.data.environment,
        workflow: parsed.data.workflow,
        session: parsed.data.session,
        events: parsed.data.events,
      });
      return toolTextResult(result, !result.ok);
    }
    case 'kinetik_replay_pricing': {
      const parsed = ReplayPricingArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = runReplayInProcess({
        session: parsed.data.session,
        quote: parsed.data.quote,
        product: parsed.data.product,
        pinnedRuleSet: parsed.data.pinnedRuleSet,
        candidateRuleSet: parsed.data.candidateRuleSet,
      });
      return toolTextResult(result, !result.ok);
    }
    case 'kinetik_check_rule_invariants': {
      const parsed = CheckRuleInvariantsArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgsResult(name, parsed.error);
      }
      const result = runInvariantsInProcess({
        product: parsed.data.product,
        ruleSet: parsed.data.ruleSet,
        scenarios: parsed.data.scenarios,
        options: parsed.data.options,
      });
      return toolTextResult(result, !result.ok);
    }
    default:
      return null;
  }
}

/** Pure JSON-RPC 2.0 request handler for the built-in Kinetik MCP server. */
export function handleMcpRequest(raw: unknown): JsonRpcResponse | null {
  if (!isPlainRecord(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  // Per JSON-RPC 2.0, any message without an `id` member is a notification and gets no reply.
  if (!Object.hasOwn(raw, 'id') || raw.id === undefined) {
    return null;
  }

  const rawId = raw.id;
  if (rawId !== null && typeof rawId !== 'string' && typeof rawId !== 'number') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const id = rawId;
  const method = raw.method;
  const params = isPlainRecord(raw.params) ? raw.params : undefined;

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call': {
      const name = typeof params?.name === 'string' ? params.name : '';
      const rawArgs = params?.arguments;
      if (rawArgs !== undefined && !isPlainRecord(rawArgs)) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: arguments must be an object' },
        };
      }
      const result = callTool(name, rawArgs ?? {});
      if (!result) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${name}` },
        };
      }
      return { jsonrpc: '2.0', id, result };
    }
    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };
    case 'resources/read': {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      let payload: unknown;
      if (uri === 'kinetik://tokens/w3c') {
        payload = { brandPalette: BRAND_PALETTE, tokens: KINETIK_W3C_TOKENS };
      } else if (uri === 'kinetik://archetypes/rules') {
        payload = { rules: LAYOUT_ARCHETYPE_RULES, references: REFERENCE_SCREEN_ARCHETYPES };
      } else if (uri === 'kinetik://ui/taxonomy') {
        payload = { components: KINETIK_UI_TAXONOMY };
      } else {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        },
      };
    }
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

export interface McpStdioOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/** Starts a newline-delimited JSON-RPC 2.0 MCP server over stdio streams. */
export async function startMcpStdioServer(options: McpStdioOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const rl = readline.createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      const errorResponse: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      output.write(`${JSON.stringify(errorResponse)}\n`);
      continue;
    }

    let response: JsonRpcResponse | null;
    try {
      response = handleMcpRequest(parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      response = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message },
      };
    }
    if (response !== null) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}
