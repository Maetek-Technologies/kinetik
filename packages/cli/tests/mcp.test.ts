import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { MCP_PROTOCOL_VERSION, MCP_TOOLS, handleMcpRequest, startMcpStdioServer } from '../src';

describe('kinetik mcp server', () => {
  it('handles initialize, tools/list, resources/list, resources/read, and unknown methods', () => {
    const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: '@maetek/kinetik-cli' },
    });

    expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();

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

  it('executes all 7 MCP tools cleanly', () => {
    const parseToolText = (res: ReturnType<typeof handleMcpRequest>) => {
      const content = (res?.result as { content: Array<{ text: string }> }).content[0]?.text;
      return JSON.parse(content ?? '{}') as Record<string, unknown>;
    };

    const tokensRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'kinetik_list_tokens', arguments: { prefix: 'color.brand' } },
    });
    expect((parseToolText(tokensRes).tokens as unknown[]).length).toBeGreaterThanOrEqual(4);

    const compsRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'kinetik_list_components', arguments: { category: 'adaptive_primitive' } },
    });
    expect((parseToolText(compsRes).components as unknown[]).length).toBe(5);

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

    const product = {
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
    const ruleSet = {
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
    const workflow = {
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
          transitions: [
            { event: 'FINISH', target: 'Done', allowedActors: ['customer'], effects: [] },
          ],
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

    const pricingRes = handleMcpRequest({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: {
        name: 'kinetik_simulate_pricing',
        arguments: { product, ruleSet, cart: { inputs: { qty: 2 } } },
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
          product,
          ruleSet,
          cart: { inputs: { qty: 2 } },
          workflow,
          events: [{ event: 'FINISH', actor: { id: 'u1', role: 'customer' } }],
        },
      },
    });
    expect((parseToolText(wfRes).workflowRun as { finalState: string }).finalState).toBe('Done');
  });

  it('streams newline-delimited JSON-RPC over stdio', async () => {
    const input = Readable.from([
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
      '{bad json}\n',
    ]);
    const output = new PassThrough();
    let collected = '';
    output.on('data', (chunk: Buffer) => {
      collected += chunk.toString('utf8');
    });

    await startMcpStdioServer({ input, output });
    output.end();

    const lines = collected.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect(JSON.parse(lines[1] ?? '{}').error.code).toBe(-32700);
  });
});
