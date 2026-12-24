import { readFileSync } from 'node:fs';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  KINETIK_UI_TAXONOMY,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  handleMcpRequest,
  runCli,
  startMcpStdioServer,
} from '../src';

const cliPackageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const sampleProduct = {
  id: 'p1',
  tenantId: 't1',
  slug: 'item',
  name: 'Item',
  archetype: 'digital',
  baseCurrency: 'USD',
  active: true,
  inputSchema: { type: 'object', properties: { qty: { type: 'number' } }, required: ['qty'] },
  fulfillmentConfig: { deliveryMethod: 'download' },
};

const sampleRuleSet = {
  id: 'r1',
  tenantId: 't1',
  name: 'Rules',
  version: 1,
  currency: 'USD',
  rules: [
    {
      id: 'base',
      name: 'Base',
      phase: 'base_rate',
      priority: 1,
      enabled: true,
      conditions: { all: [] },
      actions: [
        {
          type: 'add_per_unit',
          code: 'UNIT',
          label: 'Unit',
          fact: 'inputs.qty',
          rateMinor: 1000,
        },
      ],
    },
  ],
};

const sampleWorkflow = {
  id: 'w1',
  tenantId: 't1',
  name: 'WF',
  version: 1,
  initialState: 'Open',
  states: {
    Open: {
      id: 'Open',
      label: 'Open',
      terminal: false,
      uiStepSchema: { stepType: 'collect_inputs' },
      transitions: [{ event: 'FINISH', target: 'Done', allowedActors: ['customer'], effects: [] }],
    },
    Done: {
      id: 'Done',
      label: 'Done',
      terminal: true,
      uiStepSchema: { stepType: 'receipt' },
      transitions: [],
    },
  },
};

function parseToolText(res: ReturnType<typeof handleMcpRequest>) {
  const content = (res?.result as { content: Array<{ text: string }> }).content[0]?.text;
  return JSON.parse(content ?? '{}') as Record<string, unknown>;
}

describe('kinetik mcp server', () => {
  it('reports the real package.json version in MCP initialize and CLI --version', async () => {
    expect(MCP_SERVER_VERSION).toBe(cliPackageJson.version);

    const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: {
        name: '@maetek/kinetik-cli',
        version: cliPackageJson.version,
      },
    });

    let stdout = '';
    const exitCode = await runCli(['--version'], {
      stdout: (chunk) => {
        stdout += chunk;
      },
    });
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe(cliPackageJson.version);
  });

  it('handles tools/list, resources/list, resources/read, notifications, and unknown methods', () => {
    // No notification should ever receive a response per JSON-RPC 2.0
    expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(
      handleMcpRequest({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 1 },
      }),
    ).toBeNull();
    expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/custom' })).toBeNull();

    const tools = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect((tools?.result as { tools: unknown[] }).tools).toHaveLength(MCP_TOOLS.length);

    const resources = handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    expect((resources?.result as { resources: unknown[] }).resources).toHaveLength(3);

    const readTokens = handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/read',
      params: { uri: 'kinetik://tokens/w3c' },
    });
    expect(
      (readTokens?.result as { contents: Array<{ mimeType: string }> }).contents[0]?.mimeType,
    ).toBe('application/json');

    const unknown = handleMcpRequest({ jsonrpc: '2.0', id: 5, method: 'does/not-exist' });
    expect(unknown?.error?.code).toBe(-32601);
  });

  it('exposes accurate component props matching real @maetek/kinetik-ui types', () => {
    const configurator = KINETIK_UI_TAXONOMY.find((c) => c.name === 'DynamicProductConfigurator');
    expect(configurator?.keyProps).toContain('onSubmit');
    expect(configurator?.keyProps).not.toContain('onValidationChange');

    const receipt = KINETIK_UI_TAXONOMY.find((c) => c.name === 'QuoteReceiptCard');
    expect(receipt?.keyProps).toContain('locale');
    expect(receipt?.keyProps).toContain('title');
    expect(receipt?.keyProps).not.toContain('currency');

    const orchestrator = KINETIK_UI_TAXONOMY.find((c) => c.name === 'CheckoutOrchestrator');
    expect(orchestrator?.keyProps).toContain('locale');
  });

  it('describes cart, environment, and events shapes in simulation tool schemas', () => {
    const pricing = MCP_TOOLS.find((t) => t.name === 'kinetik_simulate_pricing');
    const pricingProps = pricing?.inputSchema.properties as Record<
      string,
      { properties?: Record<string, unknown>; required?: string[] }
    >;
    expect(pricingProps.cart?.properties).toHaveProperty('inputs');
    expect(pricingProps.cart?.properties).toHaveProperty('metrics');
    expect(pricingProps.cart?.properties).toHaveProperty('quantity');
    expect(pricingProps.environment?.required).toContain('timestamp');
    expect(pricingProps.environment?.properties).toHaveProperty('geofences');

    const workflowTool = MCP_TOOLS.find((t) => t.name === 'kinetik_simulate_workflow');
    const wfProps = workflowTool?.inputSchema.properties as Record<
      string,
      { items?: { properties?: Record<string, unknown>; required?: string[] } }
    >;
    expect(wfProps.events?.items?.required).toEqual(['event', 'actor']);
    expect(wfProps.events?.items?.properties).toHaveProperty('actor');
  });

  it('executes all 7 MCP tools cleanly and preserves optional argument omission', () => {
    const tokensRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'kinetik_list_tokens', arguments: { prefix: 'color.brand' } },
    });
    expect((parseToolText(tokensRes).tokens as unknown[]).length).toBeGreaterThanOrEqual(4);

    // Omitting optional category returns all 9 components
    const allComps = handleMcpRequest({
      jsonrpc: '2.0',
      id: 110,
      method: 'tools/call',
      params: { name: 'kinetik_list_components', arguments: {} },
    });
    expect((parseToolText(allComps).components as unknown[]).length).toBe(
      KINETIK_UI_TAXONOMY.length,
    );

    const compsRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'kinetik_list_components', arguments: { category: 'adaptive_primitive' } },
    });
    expect((parseToolText(compsRes).components as unknown[]).length).toBe(5);

    // Omitting optional target returns rules for all 3 targets
    const allRules = handleMcpRequest({
      jsonrpc: '2.0',
      id: 120,
      method: 'tools/call',
      params: { name: 'kinetik_get_archetype_rules', arguments: {} },
    });
    const allRulesObj = parseToolText(allRules).rules as Record<string, unknown>;
    expect(Object.keys(allRulesObj).sort()).toEqual(['desktop', 'mobile', 'web']);

    const rulesRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'kinetik_get_archetype_rules', arguments: { target: 'mobile' } },
    });
    expect(parseToolText(rulesRes).rules).toHaveProperty('mobile');

    const badScreen = handleMcpRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'kinetik_validate_screen',
        arguments: {
          screen: {
            id: 'bad',
            title: 'Bad',
            target: 'desktop',
            patterns: ['floating_action_button'],
          },
        },
      },
    });
    expect((badScreen?.result as { isError?: boolean }).isError).toBe(true);
    expect(parseToolText(badScreen).valid).toBe(false);

    const domainRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'kinetik_validate_domain',
        arguments: {
          kind: 'config',
          document: { name: 'demo' },
        },
      },
    });
    expect(parseToolText(domainRes).valid).toBe(true);

    const pricingRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: {
        name: 'kinetik_simulate_pricing',
        arguments: { product: sampleProduct, ruleSet: sampleRuleSet, cart: { inputs: { qty: 2 } } },
      },
    });
    expect((parseToolText(pricingRes).quote as { totalMinor: number }).totalMinor).toBe(2000);

    const wfRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: {
        name: 'kinetik_simulate_workflow',
        arguments: {
          product: sampleProduct,
          ruleSet: sampleRuleSet,
          cart: { inputs: { qty: 2 } },
          workflow: sampleWorkflow,
          events: [{ event: 'FINISH', actor: { id: 'u1', role: 'customer' } }],
        },
      },
    });
    expect((parseToolText(wfRes).workflowRun as { finalState: string }).finalState).toBe('Done');
  });

  it('rejects bad tool arguments with isError: true and clear messages', () => {
    const badTarget = handleMcpRequest({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'kinetik_get_archetype_rules', arguments: { target: 'watch' } },
    });
    expect((badTarget?.result as { isError?: boolean }).isError).toBe(true);
    const badTargetMsg = String(parseToolText(badTarget).error);
    expect(badTargetMsg).toContain('web');
    expect(badTargetMsg).toContain('desktop');
    expect(badTargetMsg).toContain('mobile');

    const badCategory = handleMcpRequest({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'kinetik_list_components', arguments: { category: 'nope' } },
    });
    expect((badCategory?.result as { isError?: boolean }).isError).toBe(true);
    const badCatMsg = String(parseToolText(badCategory).error);
    expect(badCatMsg).toContain('provider');
    expect(badCatMsg).toContain('adaptive_primitive');
    expect(badCatMsg).toContain('commerce_component');

    const missingWorkflow = handleMcpRequest({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: {
        name: 'kinetik_simulate_workflow',
        arguments: { product: sampleProduct, ruleSet: sampleRuleSet, cart: { inputs: { qty: 2 } } },
      },
    });
    expect((missingWorkflow?.result as { isError?: boolean }).isError).toBe(true);
    expect(String(parseToolText(missingWorkflow).error)).toContain('workflow');

    const badArgsContainer = handleMcpRequest({
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: { name: 'kinetik_list_tokens', arguments: 'not-an-object' },
    });
    expect(badArgsContainer?.error?.code).toBe(-32602);
  });

  it('survives malformed JSON, non-object JSON values, and notifications over stdio', async () => {
    const input = Readable.from([
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } })}\n`,
      'null\n',
      '42\n',
      '"hello"\n',
      '[]\n',
      '{bad json}\n',
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
    ]);
    const output = new PassThrough();
    let collected = '';
    output.on('data', (chunk: Buffer) => {
      collected += chunk.toString('utf8');
    });

    await startMcpStdioServer({ input, output });
    output.end();

    const lines = collected.trim().split('\n');
    // 4 Invalid Requests + 1 Parse error + 1 ping response (notification emits nothing)
    expect(lines).toHaveLength(6);
    expect(JSON.parse(lines[0] ?? '{}').error.code).toBe(-32600);
    expect(JSON.parse(lines[1] ?? '{}').error.code).toBe(-32600);
    expect(JSON.parse(lines[2] ?? '{}').error.code).toBe(-32600);
    expect(JSON.parse(lines[3] ?? '{}').error.code).toBe(-32600);
    expect(JSON.parse(lines[4] ?? '{}').error.code).toBe(-32700);
    expect(JSON.parse(lines[5] ?? '{}')).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });
});
