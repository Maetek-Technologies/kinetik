import type { RuleSet, StoredQuote, WorkflowEffect } from '@maetek/kinetik-core';
import { describe, expect, it } from 'vitest';
import { PRICE, TENANT, setup } from './harness';

const RECALCULATE_AND_PAY: WorkflowEffect[] = [
  { type: 'RECALCULATE_FINAL_QUOTE' },
  { type: 'CAPTURE_PAYMENT' },
];
const CARD = { paymentMethodId: 'pm_1' };

async function setupShop(options: Parameters<typeof setup>[0] = {}) {
  const t = await setup({ effects: RECALCULATE_AND_PAY, ...options });
  return {
    ...t,
    /** Publishes a new item price as "version 1" again. */
    publishPrice: async (amountMinor: number) => {
      const current = (await t.storage.getRuleSetById(TENANT, 'default')) as RuleSet;
      const [rule] = current.rules;
      const rules = [
        { ...rule, actions: [{ type: 'add_fixed', code: 'ITEM', label: 'Item', amountMinor }] },
      ];
      return t.call('admin', 'POST', '/v1/admin/rulesets', {
        ...current,
        version: 1,
        allowAutoIncrement: true,
        rules,
      });
    },
    charged: () => t.payments.listIntents(TENANT).map((intent) => intent.capturedAmountMinor),
  };
}

describe('ruleset versions', () => {
  it('charges the final price under the rules the customer was quoted', async () => {
    const t = await setupShop();
    const { id } = await t.session();
    const published = await t.publishPrice(PRICE * 2);
    expect(published.body.data).toMatchObject({ ruleSet: { version: 2 } });

    const paid = await t.send(id, 'PAY', CARD);
    expect(paid.body.data.session.context).toMatchObject({
      finalTotalMinor: PRICE,
      finalQuote: { ruleSetVersion: 1 },
    });

    await t.send((await t.session()).id, 'PAY', CARD);
    expect(t.charged()).toEqual([PRICE, PRICE * 2]);
  });

  it('uses the rules of the quote, even if the price changed before checkout began', async () => {
    const t = await setupShop();
    const quoteId = (await t.quote()).body.data.quote.id;
    await t.publishPrice(1);
    const { id } = (await t.create({ quoteId })).body.data.session;
    await t.send(id, 'PAY', CARD);
    expect(t.charged()).toEqual([PRICE]);
  });

  it('still measures actual usage, at the quoted rate', async () => {
    const t = await setupShop({
      config: {
        resolvePricingContext: () => ({ metrics: { km: 10 } }),
        allowClientPricingContext: true,
      },
    });
    const quoted = await t.quote({ productId: 'metered' });
    const { id } = (await t.create({ quoteId: quoted.body.data.quote.id })).body.data.session;
    const rules = (await t.storage.getRuleSetById(TENANT, 'metered')) as RuleSet;
    await t.storage.saveRuleSet(
      TENANT,
      JSON.parse(JSON.stringify(rules).replace('"rateMinor":100', '"rateMinor":900')),
      { allowAutoIncrement: true },
    );
    await t.send(id, 'PAY', { ...CARD, actualMetrics: { km: 12 } });
    expect(t.charged()).toEqual([1200]);
  });

  it('uses the current rules for quotes whose version was never kept', async () => {
    const t = await setupShop();
    const quoteId = (await t.quote()).body.data.quote.id;
    const stored = (await t.storage.getQuoteById(TENANT, quoteId)) as StoredQuote;
    await t.storage.saveQuote(TENANT, { ...stored, ruleSetVersion: 99 });
    const { id } = (await t.create({ quoteId })).body.data.session;
    await t.send(id, 'PAY', CARD);
    expect(t.charged()).toEqual([PRICE]);
  });
});
