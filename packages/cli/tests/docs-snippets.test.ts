import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type ExtractedDocSnippet,
  extractTypeScriptSnippets,
  typecheckSnippets,
} from './snippet-typecheck';

describe('docs/DEVELOPERS_GUIDE.md TypeScript snippet gate', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const guidePath = path.join(repoRoot, 'docs/DEVELOPERS_GUIDE.md');

  it('typechecks every fenced ts/tsx code block in docs/DEVELOPERS_GUIDE.md with zero errors', () => {
    const markdown = readFileSync(guidePath, 'utf8');
    const snippets = extractTypeScriptSnippets(markdown);
    expect(snippets.length).toBeGreaterThanOrEqual(20);

    const result = typecheckSnippets(repoRoot, snippets);
    if (!result.ok) {
      throw new Error(
        `TypeScript errors in docs/DEVELOPERS_GUIDE.md snippets:\n${result.diagnostics}`,
      );
    }
    expect(result.ok).toBe(true);
  }, 30_000);

  it('fails when a snippet calls non-existent or mismatched KinetikClient / useQuote signatures', () => {
    const brokenSnippets: ExtractedDocSnippet[] = [
      {
        index: 1,
        lang: 'ts',
        startLine: 10,
        code: `
await client.dispatchEvent(sessionId, 'AUTHORIZE_PAYMENT', { paymentMethodId });
await client.abandonPendingPayment(sessionId);
`,
      },
      {
        index: 2,
        lang: 'tsx',
        startLine: 30,
        code: `
import { useQuote } from '@maetek/kinetik-react';
export function BadQuote() {
  const { quote } = useQuote({ productSlug: 'day-pass', quantity: 1 });
  return <pre>{JSON.stringify(quote)}</pre>;
}
`,
      },
    ];

    const result = typecheckSnippets(repoRoot, brokenSnippets, 'synthetic.md');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContain('abandonPendingPayment');
      expect(result.diagnostics).toContain('synthetic.md:11:');
      expect(result.diagnostics).toContain('synthetic.md:33:');
    }
  }, 30_000);
});
