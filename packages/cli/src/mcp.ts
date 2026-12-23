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
import { runSimulateInProcess } from './commands/simulate';
import { type ValidationKind, validateDomainDocument } from './commands/validate';
import { KINETIK_UI_TAXONOMY } from './taxonomy';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = '@maetek/kinetik-cli';
export const MCP_SERVER_VERSION = '0.1.0';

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
    description: 'Runs deterministic in-process pricing evaluation via @maetek/kinetik-core.',
    inputSchema: {
      type: 'object',
      required: ['product', 'ruleSet', 'cart'],
      properties: {
        product: { type: 'object' },
        ruleSet: { type: 'object' },
        cart: { type: 'object' },
        environment: { type: 'object' },
      },
    },
  },
  {
    name: 'kinetik_simulate_workflow',
    description:
      'Runs in-process pricing + checkout workflow state machine transitions via @maetek/kinetik-core.',
    inputSchema: {
      type: 'object',
      required: ['product', 'ruleSet', 'cart', 'workflow'],
      properties: {
        product: { type: 'object' },
        ruleSet: { type: 'object' },
        cart: { type: 'object' },
        environment: { type: 'object' },
        workflow: { type: 'object' },
        session: { type: 'object' },
        events: { type: 'array', items: { type: 'object' } },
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

function toolTextResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function callTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'kinetik_list_tokens': {
      const prefix = typeof args.prefix === 'string' ? args.prefix : undefined;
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
      const category = typeof args.category === 'string' ? args.category : undefined;
      const components = KINETIK_UI_TAXONOMY.filter((entry) =>
        category ? entry.category === category : true,
      );
      return toolTextResult({ components });
    }
    case 'kinetik_get_archetype_rules': {
      const target =
        args.target === 'web' || args.target === 'desktop' || args.target === 'mobile'
          ? args.target
          : undefined;
      return toolTextResult({
        rules: target ? { [target]: LAYOUT_ARCHETYPE_RULES[target] } : LAYOUT_ARCHETYPE_RULES,
        references: target
          ? Object.values(REFERENCE_SCREEN_ARCHETYPES).filter((item) => item.target === target)
          : REFERENCE_SCREEN_ARCHETYPES,
      });
    }
    case 'kinetik_validate_screen': {
      const result = safeValidateScreenArchetype(args.screen);
      return toolTextResult(result, !result.valid);
    }
    case 'kinetik_validate_domain': {
      const kind = args.kind;
      if (
        kind !== 'config' &&
        kind !== 'product' &&
        kind !== 'ruleset' &&
        kind !== 'workflow' &&
        kind !== 'screen'
      ) {
        return toolTextResult(
          { valid: false, error: `Unsupported validation kind "${String(kind)}".` },
          true,
        );
      }
      const result = validateDomainDocument(kind as ValidationKind, args.document);
      return toolTextResult(result, !result.valid);
    }
    case 'kinetik_simulate_pricing': {
      const result = runSimulateInProcess({
        product: args.product,
        ruleSet: args.ruleSet,
        cart: args.cart,
        environment: args.environment,
      });
      return toolTextResult(result, !result.ok);
    }
    case 'kinetik_simulate_workflow': {
      const result = runSimulateInProcess({
        product: args.product,
        ruleSet: args.ruleSet,
        cart: args.cart,
        environment: args.environment,
        workflow: args.workflow,
        session: args.session,
        events: args.events,
      });
      return toolTextResult(result, !result.ok);
    }
    default:
      return null;
  }
}

/** Pure JSON-RPC 2.0 request handler for the built-in Kinetik MCP server. */
export function handleMcpRequest(request: JsonRpcRequest): JsonRpcResponse | null {
  const id = request.id ?? null;

  if (request.method === 'notifications/initialized') {
    return null;
  }

  switch (request.method) {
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
      const name = typeof request.params?.name === 'string' ? request.params.name : '';
      const rawArgs = request.params?.arguments;
      const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      const result = callTool(name, args);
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
      const uri = typeof request.params?.uri === 'string' ? request.params.uri : '';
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
        error: { code: -32601, message: `Method not found: ${request.method}` },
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

    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      const errorResponse: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      output.write(`${JSON.stringify(errorResponse)}\n`);
      continue;
    }

    const response = handleMcpRequest(parsed);
    if (response !== null) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}
