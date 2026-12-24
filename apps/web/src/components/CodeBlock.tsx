import { useMemo, useState } from 'react';

interface Token {
  type: 'plain' | 'kw' | 'str' | 'num' | 'com' | 'type' | 'prop' | 'flag';
  text: string;
}

const TS_KEYWORDS = new Set([
  'import',
  'export',
  'from',
  'const',
  'let',
  'var',
  'function',
  'async',
  'await',
  'return',
  'if',
  'else',
  'for',
  'of',
  'in',
  'try',
  'catch',
  'throw',
  'new',
  'type',
  'interface',
  'extends',
  'true',
  'false',
  'null',
  'undefined',
  'as',
  'default',
  'switch',
  'case',
  'break',
]);

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'EXTENSION',
  'IF',
  'NOT',
  'EXISTS',
  'PRIMARY',
  'KEY',
  'INDEX',
  'ON',
  'AND',
  'OR',
  'AS',
]);

function tokenizeLine(line: string, lang: string): Token[] {
  const normalized = lang.toLowerCase();
  if (normalized === 'mermaid' || normalized === 'text' || normalized === 'plain') {
    return [{ type: 'plain', text: line }];
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < line.length) {
    // Line comments
    if (
      (normalized === 'bash' || normalized === 'sh' || normalized === 'shell') &&
      line[i] === '#' &&
      (i === 0 || line[i - 1] === ' ')
    ) {
      tokens.push({ type: 'com', text: line.slice(i) });
      break;
    }
    if (
      normalized !== 'bash' &&
      normalized !== 'sh' &&
      normalized !== 'shell' &&
      line.slice(i, i + 2) === '//'
    ) {
      tokens.push({ type: 'com', text: line.slice(i) });
      break;
    }
    if (normalized === 'sql' && line.slice(i, i + 2) === '--') {
      tokens.push({ type: 'com', text: line.slice(i) });
      break;
    }

    // Strings
    const ch = line[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length && line[j] !== ch) {
        if (line[j] === '\\') j += 1;
        j += 1;
      }
      const raw = line.slice(i, Math.min(j + 1, line.length));
      // Detect JSON key
      const rest = line.slice(Math.min(j + 1, line.length));
      const isJsonKey = normalized === 'json' && /^\s*:/.test(rest);
      tokens.push({ type: isJsonKey ? 'prop' : 'str', text: raw });
      i = Math.min(j + 1, line.length);
      continue;
    }

    // CLI flags in bash
    if (
      (normalized === 'bash' || normalized === 'sh' || normalized === 'shell') &&
      ch === '-' &&
      (i === 0 || line[i - 1] === ' ')
    ) {
      const flagMatch = /^--?[a-zA-Z0-9_-]+/.exec(line.slice(i));
      if (flagMatch) {
        tokens.push({ type: 'flag', text: flagMatch[0] });
        i += flagMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (ch && /[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_]/.test(line[i - 1] ?? ''))) {
      const numMatch = /^[0-9]+(\.[0-9]+)?/.exec(line.slice(i));
      if (numMatch) {
        tokens.push({ type: 'num', text: numMatch[0] });
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers / keywords / types
    if (ch && /[a-zA-Z_$]/.test(ch)) {
      const idMatch = /^[a-zA-Z_$][a-zA-Z0-9_$]*/.exec(line.slice(i));
      if (idMatch) {
        const word = idMatch[0];
        if (normalized === 'sql' && SQL_KEYWORDS.has(word.toUpperCase())) {
          tokens.push({ type: 'kw', text: word });
        } else if (TS_KEYWORDS.has(word)) {
          tokens.push({ type: 'kw', text: word });
        } else if (
          normalized !== 'bash' &&
          normalized !== 'sh' &&
          normalized !== 'shell' &&
          /^[A-Z][a-zA-Z0-9_]*$/.test(word)
        ) {
          tokens.push({ type: 'type', text: word });
        } else {
          tokens.push({ type: 'plain', text: word });
        }
        i += word.length;
        continue;
      }
    }

    tokens.push({ type: 'plain', text: ch ?? '' });
    i += 1;
  }

  return tokens;
}

export interface CodeBlockProps {
  code: string;
  language?: string;
}

export function CodeBlock({ code, language = 'text' }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(
    () => code.split('\n').map((line) => tokenizeLine(line, language)),
    [code, language],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="code-block" data-testid="code-block" data-language={language}>
      <div className="code-block-header">
        <span className="code-lang">{language || 'text'}</span>
        <button
          type="button"
          className="code-copy-btn"
          aria-label={copied ? 'Copied code' : 'Copy code'}
          onClick={() => void handleCopy()}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>
          {lines.map((lineTokens, lineIdx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: tokenized static code lines
            <span key={lineIdx} className="code-line">
              {lineTokens.map((tok, tokIdx) =>
                tok.type === 'plain' ? (
                  tok.text
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static syntax tokens
                  <span key={tokIdx} className={`tok-${tok.type}`}>
                    {tok.text}
                  </span>
                ),
              )}
              {lineIdx < lines.length - 1 ? '\n' : null}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
