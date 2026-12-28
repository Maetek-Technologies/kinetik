import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import {
  type CheckoutWorkflow,
  type Product,
  type RuleSet,
  WorkflowEffectTypeSchema,
  getBuiltInEffectParamKeys,
} from '@maetek/kinetik-core';
import {
  type CustomEffectHandler,
  type KinetikAuthRole,
  createKinetikServer,
} from '@maetek/kinetik-server';
import { describe, expect, it } from 'vitest';
import {
  MCP_TOOLS,
  type ValidationKind,
  runChaosSimulation,
  runInvariantsInProcess,
  runSimulateInProcess,
  validateDomainDocument,
} from '../src';
import { extractTypeScriptSnippets, typecheckSnippets } from './snippet-typecheck';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
const MODEL_SKILL = path.join(SKILLS_DIR, 'kinetik-model-domain');
const SLOT_HANDLERS = path.join(MODEL_SKILL, 'assets/consecutive-slots.ts');
const STARTERS = ['rides', 'delivery', 'bookings', 'retail', 'digital'] as const;
type Starter = (typeof STARTERS)[number];

const skillNames = readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

function listMarkdown(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => path.join(dir, file))
    .sort();
}

const markdownFiles = listMarkdown(SKILLS_DIR);
const relative = (file: string) => path.relative(REPO_ROOT, file);

function readStarter<T = Record<string, unknown>>(starter: Starter, file: string): T {
  const fullPath = path.join(MODEL_SKILL, 'assets/starters', starter, `${file}.json`);
  return JSON.parse(readFileSync(fullPath, 'utf8')) as T;
}

/** Runs the bundled script, so the documented way of building simulation input is covered too. */
function composeInput(starter: Starter, withFile: 'run' | 'scenarios'): unknown {
  const stdout = execFileSync(
    process.execPath,
    [
      path.join(MODEL_SKILL, 'scripts/compose-sim.mjs'),
      '--dir',
      path.join(MODEL_SKILL, 'assets/starters', starter),
      '--with',
      `${withFile}.json`,
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(stdout) as unknown;
}

describe('skills: documents', () => {
  it.each(skillNames)('%s has a name matching its folder and a usable description', (name) => {
    const text = readFileSync(path.join(SKILLS_DIR, name, 'SKILL.md'), 'utf8');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
    const description = /^description: (.+)$/m.exec(frontmatter)?.[1] ?? '';
    expect(/^name: (.+)$/m.exec(frontmatter)?.[1]).toBe(name);
    expect(description.length).toBeGreaterThan(100);
    expect(description.length).toBeLessThanOrEqual(1024);
    // An unquoted YAML value may not contain ": ".
    expect(description).not.toContain(': ');
    expect(readFileSync(path.join(SKILLS_DIR, 'README.md'), 'utf8')).toContain(`${name}/SKILL.md`);
  });

  it('has no broken relative links, unknown skills, MCP tools or packages', () => {
    const toolNames = new Set(MCP_TOOLS.map((tool) => tool.name));
    const packageNames = new Set(
      readdirSync(path.join(REPO_ROOT, 'packages')).map((dir) => `@maetek/kinetik-${dir}`),
    );
    const problems: string[] = [];
    for (const file of markdownFiles) {
      const text = readFileSync(file, 'utf8');
      for (const [, target = ''] of text.matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)) {
        if (!existsSync(path.resolve(path.dirname(file), target))) {
          problems.push(`${relative(file)}: broken link ${target}`);
        }
      }
      for (const [tool] of text.matchAll(/\bkinetik_[a-z_]+[a-z]\b/g)) {
        if (!toolNames.has(tool) && tool !== 'kinetik_live' && tool !== 'kinetik_role') {
          problems.push(`${relative(file)}: unknown MCP tool ${tool}`);
        }
      }
      for (const [pkg] of text.matchAll(/@maetek\/kinetik-[a-z-]*[a-z]/g)) {
        if (!packageNames.has(pkg)) {
          problems.push(`${relative(file)}: unknown package ${pkg}`);
        }
      }
      for (const [, skill = ''] of text.matchAll(/`(kinetik-[a-z-]+)`/g)) {
        if (!skillNames.includes(skill)) {
          problems.push(`${relative(file)}: unknown skill ${skill}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('documents every effect and exactly its parameters', () => {
    const file = path.join(SKILLS_DIR, 'kinetik-workflows/references/effects.md');
    const rows = new Map(
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => /^\| `([A-Z_]+)` \| (.+?) \|/.exec(line))
        .filter((match) => match !== null)
        .map((match) => [match[1] ?? '', match[2] ?? '']),
    );
    expect([...rows.keys()].sort()).toEqual([...WorkflowEffectTypeSchema.options].sort());
    for (const type of WorkflowEffectTypeSchema.options) {
      const allowed = getBuiltInEffectParamKeys(type);
      if (!allowed) {
        continue;
      }
      // Drop "(values)" after a parameter, leaving only parameter names in backticks.
      const cell = (rows.get(type) ?? '').replace(/\([^)]*\)/g, '');
      const documented = [...cell.matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1]);
      expect(documented.sort(), type).toEqual([...allowed].sort());
    }
  });

  it('typechecks every ts/tsx example against the workspace sources', () => {
    const owners: Array<{ file: string; startLine: number }> = [];
    const slotHandlers = {
      index: 0,
      lang: 'ts' as const,
      startLine: 1,
      code: readFileSync(SLOT_HANDLERS, 'utf8'),
    };
    const snippets = markdownFiles
      .flatMap((file) =>
        extractTypeScriptSnippets(readFileSync(file, 'utf8')).map((snippet) => {
          owners.push({ file: relative(file), startLine: snippet.startLine });
          return snippet;
        }),
      )
      .concat(slotHandlers)
      .map((snippet, index) => ({ ...snippet, index: index + 1 }));
    owners.push({ file: relative(SLOT_HANDLERS), startLine: 1 });
    expect(snippets.length).toBeGreaterThanOrEqual(15);

    const result = typecheckSnippets(REPO_ROOT, snippets, 'line');
    if (!result.ok) {
      const located = result.diagnostics.replace(/\(snippet-(\d+)\.tsx?\)/g, (match, index) => {
        const owner = owners[Number(index) - 1];
        return owner ? `(${owner.file}, block at line ${owner.startLine})` : match;
      });
      throw new Error(`TypeScript errors in skills:\n${located}`);
    }
  }, 60_000);

  it('has parseable json examples', () => {
    for (const file of markdownFiles) {
      for (const [, body = ''] of readFileSync(file, 'utf8').matchAll(
        /^ *```json\n([\s\S]*?)^ *```/gm,
      )) {
        expect(() => JSON.parse(body), `${relative(file)}:\n${body}`).not.toThrow();
      }
    }
  });
});

describe.each(STARTERS)('skills: %s starter', (starter) => {
  it.each(['product', 'ruleset', 'workflow'] satisfies ValidationKind[])(
    'has a valid %s with no strict-mode warnings',
    (kind) => {
      const result = validateDomainDocument(kind, readStarter(starter, kind));
      expect(result.issues).toEqual([]);
      expect(result.warnings ?? []).toEqual([]);
    },
  );

  it('completes its example order', () => {
    const result = runSimulateInProcess(composeInput(starter, 'run'));
    expect(result.error ?? result.workflowRun?.error).toBeUndefined();
    expect(result.ok).toBe(true);
    const workflow = readStarter<CheckoutWorkflow>(starter, 'workflow');
    expect(workflow.states[result.workflowRun?.finalState ?? '']?.terminal).toBe(true);
  });

  it('charges once when payments time out', async () => {
    const result = await runChaosSimulation(composeInput(starter, 'run'));
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({
      ok: true,
      stage: 'completed',
      invariants: { evaluated: true, singleChargePreserved: true },
    });
    expect(result.retriesPerformed).toBeGreaterThan(0);
  });

  it('meets its price expectations', () => {
    const result = runInvariantsInProcess(composeInput(starter, 'scenarios'));
    expect(result.error).toBeUndefined();
    expect(result.invariants?.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

const CARD = { paymentMethodId: 'pm_card_visa' };
const TENANT = 'tnt_demo';

interface ApiResult {
  status: number;
  code?: string;
  state?: string;
  context: Record<string, unknown>;
}

/** A real in-memory server with one starter published. */
async function openShop(
  starter: Starter,
  custom: {
    product?: Product;
    workflow?: CheckoutWorkflow;
    handlers?: Record<string, CustomEffectHandler>;
    slotIsOpen?: boolean;
  } = {},
) {
  let nowMs = Date.parse('2026-03-02T12:00:00Z');
  const now = () => new Date(nowMs).toISOString();
  const run = readStarter<{
    cart: { quantity: number; inputs: Record<string, unknown>; metrics?: Record<string, unknown> };
    environment: Record<string, unknown>;
  }>(starter, 'run');
  const product = custom.product ?? readStarter<Product>(starter, 'product');
  const storage = new MemoryStorageAdapter();
  await storage.saveProduct(TENANT, product);
  await storage.saveRuleSet(TENANT, readStarter<RuleSet>(starter, 'ruleset'));
  await storage.saveWorkflow(
    TENANT,
    custom.workflow ?? readStarter<CheckoutWorkflow>(starter, 'workflow'),
  );

  const server = createKinetikServer({
    storage,
    payments: new MemoryPaymentAdapter({ now }),
    eventBus: new MemoryEventBusAdapter(),
    now,
    ...(custom.handlers ? { customEffectHandlers: custom.handlers } : {}),
    auth: {
      verifyRequest: (request) => {
        const [role = '', userId = ''] = (request.headers.get('Authorization') ?? '').split(':');
        return { role: role as KinetikAuthRole, userId, tenantId: TENANT };
      },
    },
    resolvePricingContext: ({ inputs, timestamp }) => ({
      metrics: {
        ...run.cart.metrics,
        slotIsOpen: custom.slotIsOpen ?? inputs.slotStart === run.cart.inputs.slotStart,
      },
      environment: { ...run.environment, timestamp },
    }),
  });

  const post = async (who: string, url: string, body: unknown) => {
    const response = await server.app.request(url, {
      method: 'POST',
      headers: { Authorization: who, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await response.json()) as {
      data?: {
        quote?: { id: string };
        session?: { id: string; currentState: string; context: Record<string, unknown> };
      };
      error?: { code: string };
    };
    return { status: response.status, ...json };
  };

  return {
    server,
    storage,
    stock: async (sku: string) => (await storage.getStockLevel(TENANT, sku, now()))?.available,
    session: async (id: string) => storage.getSessionById(TENANT, id),
    wait: (seconds: number) => {
      nowMs += seconds * 1000;
    },
    quote: (overrides: Record<string, unknown> = {}) =>
      post('customer:c1', '/v1/quotes', {
        productSlug: product.slug,
        quantity: run.cart.quantity,
        inputs: run.cart.inputs,
        ...overrides,
      }),
    open: async (overrides: Record<string, unknown> = {}) => {
      const quoted = await post('customer:c1', '/v1/quotes', {
        productSlug: product.slug,
        quantity: run.cart.quantity,
        inputs: run.cart.inputs,
        ...overrides,
      });
      const created = await post('customer:c1', '/v1/checkout/sessions', {
        quoteId: quoted.data?.quote?.id,
      });
      const id = created.data?.session?.id;
      if (!id) {
        throw new Error(`Could not open an order: ${JSON.stringify([quoted, created])}`);
      }
      return id;
    },
    send: async (
      id: string,
      who: string,
      event: string,
      payload: Record<string, unknown> = {},
    ): Promise<ApiResult> => {
      const result = await post(who, `/v1/checkout/sessions/${id}/events`, { event, payload });
      return {
        status: result.status,
        ...(result.error ? { code: result.error.code } : {}),
        ...(result.data?.session ? { state: result.data.session.currentState } : {}),
        context: result.data?.session?.context ?? {},
      };
    },
  };
}

describe('skills: malformed conditions', () => {
  const fact = { fact: 'quantity', operator: 'gt', value: 1 };

  it.each([
    ['a bare condition', fact],
    ['an unknown operator', { all: [{ ...fact, operator: 'more_than' }] }],
    ['an empty object in a group', { all: [{}] }],
    ['a comment', { all: [fact], comment: 'large orders' }],
  ])('refuses %s in rules and guards', (_name, condition) => {
    const ruleSet = readStarter<{ rules: Array<Record<string, unknown>> }>('rides', 'ruleset');
    ruleSet.rules[0] = { ...ruleSet.rules[0], conditions: condition };
    const workflow = readStarter<CheckoutWorkflow>('rides', 'workflow');
    const transition = Object.values(workflow.states).flatMap((state) => state.transitions)[0];
    Object.assign(transition ?? {}, { guard: condition });
    for (const [kind, document] of [
      ['ruleset', ruleSet],
      ['workflow', workflow],
    ] as const) {
      expect(JSON.stringify(validateDomainDocument(kind, document).issues)).toContain(
        'MALFORMED_CONDITION',
      );
    }
  });

  it.each([{}, { all: [] }, { any: [] }])('accepts %j as "always"', (condition) => {
    const ruleSet = readStarter<{ rules: Array<Record<string, unknown>> }>('rides', 'ruleset');
    ruleSet.rules[0] = { ...ruleSet.rules[0], conditions: condition };
    expect(validateDomainDocument('ruleset', ruleSet).issues).toEqual([]);
  });
});

describe('skills: consecutive slots recipe', () => {
  async function openCourt() {
    const { reserveFollowingSlots, releaseFollowingSlots } = (await import(
      SLOT_HANDLERS
    )) as Record<string, CustomEffectHandler>;
    if (!reserveFollowingSlots || !releaseFollowingSlots) {
      throw new Error('consecutive-slots.ts no longer exports its handlers');
    }
    const product = readStarter<Extract<Product, { archetype: 'time_slot_resource' }>>(
      'bookings',
      'product',
    );
    product.inputSchema.properties = {
      ...product.inputSchema.properties,
      slotCount: { type: 'integer', minimum: 1 },
      // Without `format: date-time`, only the handler refuses times that have no zone.
      slotStart: { type: 'string' },
    };
    product.fulfillmentConfig = {
      slotDurationMinutes: 60,
      minBookingSlots: 1,
      maxBookingSlots: 3,
      capacityPerSlot: 1,
    };
    const workflow = readStarter<CheckoutWorkflow>('bookings', 'workflow');
    const review = workflow.states.Review;
    const pay = review?.transitions.find((transition) => transition.event === 'PAY');
    if (!review || !pay) {
      throw new Error('The bookings starter changed shape');
    }
    const release = [
      { type: 'RELEASE_INVENTORY' as const },
      { type: 'CUSTOM' as const, params: { name: 'release_following_slots' } },
    ];
    review.transitions = [
      {
        event: 'HOLD_SLOTS',
        target: 'AwaitingPayment',
        allowedActors: ['customer'],
        effects: [
          { type: 'RESERVE_INVENTORY', params: { ttlSeconds: 900 } },
          { type: 'CUSTOM', params: { name: 'reserve_following_slots' } },
        ],
      },
      { event: 'EXPIRE', target: 'Expired', allowedActors: ['system'] },
    ];
    workflow.states.AwaitingPayment = {
      ...review,
      id: 'AwaitingPayment',
      timeout: { afterSeconds: 900, event: 'EXPIRE' },
      transitions: [
        { ...pay, effects: [{ type: 'CAPTURE_PAYMENT' }] },
        { event: 'EXPIRE', target: 'Expired', allowedActors: ['system'], effects: release },
      ],
    };
    for (const transition of workflow.states.Confirmed?.transitions ?? []) {
      if (transition.event.startsWith('CANCEL')) {
        transition.effects = [{ type: 'REFUND_PAYMENT' }, ...release];
      }
    }
    const shop = await openShop('bookings', {
      product,
      workflow,
      slotIsOpen: true,
      handlers: {
        reserve_following_slots: reserveFollowingSlots,
        release_following_slots: releaseFollowingSlots,
      },
    });
    const prepare = (hour: string, slotCount: number, zone = 'Z') =>
      shop.open({
        quantity: 1,
        inputs: { slotStart: `2026-03-07T${hour}:00:00${zone}`, slotCount, email: 'a@example.com' },
      });
    const hold = async (hour: string, slotCount: number, zone?: string) => {
      const id = await prepare(hour, slotCount, zone);
      return { id, ...(await shop.send(id, 'customer:c1', 'HOLD_SLOTS')) };
    };
    return { shop, prepare, hold };
  }

  it('blocks every covered slot, whichever booking comes first', async () => {
    const { hold } = await openCourt();
    expect(await hold('09', 2)).toMatchObject({ state: 'AwaitingPayment' });
    expect(await hold('10', 1)).toMatchObject({ code: 'OUT_OF_STOCK' });
    expect(await hold('11', 1)).toMatchObject({ state: 'AwaitingPayment' });

    expect(await hold('15', 1)).toMatchObject({ state: 'AwaitingPayment' });
    expect(await hold('13', 3)).toMatchObject({ code: 'OUT_OF_STOCK' });
    // The refused booking must not keep the slots it had already taken.
    expect(await hold('13', 2)).toMatchObject({ state: 'AwaitingPayment' });
  });

  it('counts every spelling of a time as one slot, and refuses a time without a zone', async () => {
    const { hold } = await openCourt();
    expect(await hold('01', 2, '-08:00')).toMatchObject({ state: 'AwaitingPayment' });
    expect(await hold('10', 1, '.000Z')).toMatchObject({ code: 'OUT_OF_STOCK' });
    const refused = await hold('13', 2, '');
    expect(refused).toMatchObject({ code: 'INVALID_SLOT_BOOKING' });
  });

  it('lets exactly one of two simultaneous bookings win', async () => {
    const { shop, prepare } = await openCourt();
    const ids = [await prepare('09', 2), await prepare('10', 1)];
    const results = await Promise.all(ids.map((id) => shop.send(id, 'customer:c1', 'HOLD_SLOTS')));
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
  });

  it('frees every slot on expiry and on cancellation', async () => {
    const { shop, hold } = await openCourt();
    await hold('09', 2);
    shop.wait(901);
    await shop.server.sweep(TENANT);
    const again = await hold('09', 2);
    expect(again).toMatchObject({ state: 'AwaitingPayment' });
    expect(await shop.send(again.id, 'customer:c1', 'PAY', CARD)).toMatchObject({
      state: 'Confirmed',
    });
    expect(await hold('10', 1)).toMatchObject({ code: 'OUT_OF_STOCK' });
    expect(await shop.send(again.id, 'customer:c1', 'CANCEL')).toMatchObject({
      state: 'Cancelled',
    });
    expect(await hold('10', 1)).toMatchObject({ state: 'AwaitingPayment' });
  });
});

describe('skills: starters away from the normal path', () => {
  it('rides: claims, hand-backs, cancellation fees and no-shows', async () => {
    const shop = await openShop('rides');
    const book = async () => {
      const id = await shop.open();
      await shop.send(id, 'customer:c1', 'AUTHORIZE_PAYMENT', CARD);
      return id;
    };

    const handedBack = await book();
    await shop.send(handedBack, 'operator:o1', 'CLAIM');
    expect(await shop.send(handedBack, 'operator:o2', 'ARRIVE')).toMatchObject({
      code: 'SESSION_NOT_FOUND',
    });
    await shop.send(handedBack, 'operator:o1', 'GIVE_UP');
    expect(await shop.send(handedBack, 'operator:o2', 'CLAIM')).toMatchObject({
      state: 'DriverEnRoute',
    });
    shop.wait(60);
    expect(await shop.send(handedBack, 'customer:c1', 'CANCEL')).toMatchObject({
      state: 'Cancelled',
      context: { paymentStatus: 'released', cancellationFeeMinor: 0 },
    });

    const late = await book();
    await shop.send(late, 'operator:o1', 'CLAIM');
    shop.wait(200);
    expect(await shop.send(late, 'customer:c1', 'CANCEL')).toMatchObject({
      context: { capturedAmountMinor: 500 },
    });
    expect(await shop.send(late, 'admin:a1', 'REFUND', { fullRefund: true })).toMatchObject({
      state: 'Refunded',
      context: { refundedAmountMinor: 500 },
    });

    const noShow = await book();
    await shop.send(noShow, 'operator:o1', 'CLAIM');
    await shop.send(noShow, 'operator:o1', 'ARRIVE');
    shop.wait(10);
    expect(await shop.send(noShow, 'operator:o1', 'NO_SHOW')).toMatchObject({
      status: 422,
      code: 'NO_SHOW_WAIT_NOT_ELAPSED',
    });
    shop.wait(300);
    expect(await shop.send(noShow, 'operator:o1', 'NO_SHOW')).toMatchObject({
      state: 'NoShow',
      context: { capturedAmountMinor: 800 },
    });
  });

  it('rides: both timeouts, and a partial refund', async () => {
    const shop = await openShop('rides');
    const unmatched = await shop.open();
    await shop.send(unmatched, 'customer:c1', 'AUTHORIZE_PAYMENT', CARD);
    shop.wait(301);
    await shop.server.sweep(TENANT);
    expect(await shop.session(unmatched)).toMatchObject({
      currentState: 'Cancelled',
      context: { paymentStatus: 'released' },
    });

    const untipped = await shop.open();
    await shop.send(untipped, 'customer:c1', 'AUTHORIZE_PAYMENT', CARD);
    for (const event of ['CLAIM', 'ARRIVE', 'START_TRIP']) {
      await shop.send(untipped, 'operator:o1', event);
    }
    await shop.send(untipped, 'operator:o1', 'COMPLETE_TRIP', {
      actualDistanceMiles: 4,
      actualDurationMinutes: 12,
    });
    expect((await shop.session(untipped))?.context.capturedAmountMinor).toBeUndefined();
    shop.wait(601);
    await shop.server.sweep(TENANT);
    expect(await shop.session(untipped)).toMatchObject({
      currentState: 'Completed',
      context: { capturedAmountMinor: 1813 },
    });
    expect(
      await shop.send(untipped, 'admin:a1', 'REFUND', { refundAmountMinor: 200 }),
    ).toMatchObject({ context: { refundedAmountMinor: 200, paymentStatus: 'captured' } });
  });

  it('delivery: a failed delivery is returned and still charged', async () => {
    const shop = await openShop('delivery');
    const id = await shop.open();
    await shop.send(id, 'customer:c1', 'AUTHORIZE_PAYMENT', CARD);
    await shop.send(id, 'operator:o1', 'CLAIM');
    await shop.send(id, 'operator:o1', 'PICK_UP');
    await shop.send(id, 'operator:o1', 'DELIVERY_FAILED', { failureReason: 'refused' });
    expect(await shop.send(id, 'operator:o1', 'RETURN_TO_SENDER')).toMatchObject({
      state: 'ReturnedToSender',
      context: { capturedAmountMinor: 1553 },
    });
  });

  it('bookings: capacity, cancellation, and slots that are not on the timetable', async () => {
    const shop = await openShop('bookings');
    const sku = 'slot:prod_class:2026-03-07T18:00:00.000Z';
    const first = await shop.open();
    await shop.send(first, 'customer:c1', 'PAY', CARD);
    expect(await shop.stock(sku)).toBe(6);
    expect(await shop.send(first, 'customer:c1', 'CANCEL')).toMatchObject({
      state: 'Cancelled',
      context: { refundedAmountMinor: 11664 },
    });
    expect(await shop.stock(sku)).toBe(8);

    // The timetable lookup compares strings, so another spelling is not on it.
    const respelled = await shop.quote({
      inputs: { slotStart: '2026-03-07T18:00:00.000Z', email: 'guest@example.com' },
    });
    expect(respelled).toMatchObject({ status: 422, error: { code: 'QUOTE_INELIGIBLE' } });

    const large = await shop.open({ quantity: 6 });
    await shop.send(large, 'customer:c1', 'PAY', CARD);
    const tooMany = await shop.open({ quantity: 3 });
    expect(await shop.send(tooMany, 'customer:c1', 'PAY', CARD)).toMatchObject({
      code: 'OUT_OF_STOCK',
    });

    const lenient = await openShop('bookings', { slotIsOpen: true });
    const bookAt = async (slotStart: string, quantity: number) => {
      const inputs = { slotStart, email: 'guest@example.com' };
      const id = await lenient.open({ quantity, inputs });
      return lenient.send(id, 'customer:c1', 'PAY', CARD);
    };
    expect(await bookAt('2026-03-07T18:00:00Z', 6)).toMatchObject({ state: 'Confirmed' });
    expect(await bookAt('2026-03-07T10:00:00-08:00', 6)).toMatchObject({ code: 'OUT_OF_STOCK' });
    // Still not enforced by Kinetik itself, as the bookings reference says.
    expect(await bookAt('2020-03-07T18:00:00Z', 6)).toMatchObject({ state: 'Confirmed' });
    // The starter's `format: date-time` refuses these before any rule runs.
    for (const slotStart of ['2026-03-07T18:00:00', 'evening']) {
      expect(
        await lenient.quote({ inputs: { slotStart, email: 'guest@example.com' } }),
      ).toMatchObject({ status: 422, error: { code: 'VALIDATION_ERROR' } });
    }

    shop.wait(90_000);
    expect(await shop.send(large, 'customer:c1', 'CANCEL')).toMatchObject({
      code: 'GUARD_FAILED',
    });
    expect(
      await shop.send(large, 'admin:a1', 'CANCEL_BY_STAFF', { refundAmountMinor: 100 }),
    ).toMatchObject({ state: 'Cancelled', context: { refundedAmountMinor: 100 } });
  });

  it('retail: stock is sold, restocked on return, and never oversold', async () => {
    const shop = await openShop('retail');
    await shop.storage.setStockOnHand(TENANT, 'AERO-RUN-42', 5);
    const id = await shop.open();
    await shop.send(id, 'customer:c1', 'START_CHECKOUT');
    await shop.send(id, 'customer:c1', 'PAY', CARD);
    expect(await shop.stock('AERO-RUN-42')).toBe(3);
    await shop.send(id, 'admin:a1', 'SHIP', { trackingNumber: 'TRK-1' });
    expect(
      await shop.send(id, 'admin:a1', 'ACCEPT_RETURN', { refundAmountMinor: 1000 }),
    ).toMatchObject({ state: 'Returned', context: { refundedAmountMinor: 1000 } });
    expect(await shop.stock('AERO-RUN-42')).toBe(5);

    const tooMany = await shop.open({ quantity: 6 });
    expect(await shop.send(tooMany, 'customer:c1', 'START_CHECKOUT')).toMatchObject({
      status: 409,
      code: 'OUT_OF_STOCK',
    });
  });

  it('digital: a license that cannot be issued is refunded', async () => {
    const shop = await openShop('digital');
    const id = await shop.open();
    await shop.send(id, 'customer:c1', 'PAY', CARD);
    expect(
      await shop.send(id, 'system:worker', 'ISSUE_FAILED', { reason: 'no keys left' }),
    ).toMatchObject({ state: 'Refunded', context: { refundedAmountMinor: 28836 } });
  });
});
