import type { ReactNode } from 'react';
import { CodeBlock } from './CodeBlock';

type Block =
  | { type: 'heading'; level: 2 | 3 | 4; text: string; id: string }
  | { type: 'code'; language: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'blockquote'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([a-zA-Z0-9_-]*)/.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{2,4}) (.+)$/.exec(trimmed);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length as 2 | 3 | 4;
      const text = headingMatch[2].trim();
      blocks.push({ type: 'heading', level, text, id: slugify(text) });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|?\s*:?-{2,}:?(\s*\|\s*:?-{2,}:?)+\s*\|?$/.test((lines[i + 1] ?? '').trim())
    ) {
      const headers = parseTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        rows.push(parseTableRow(lines[i] ?? ''));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    // Lists
    const ulMatch = /^[-*] (.+)$/.exec(trimmed);
    const olMatch = /^\d+\. (.+)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        const m = ordered ? /^\d+\. (.+)$/.exec(cur) : /^[-*] (.+)$/.exec(cur);
        if (!m) break;
        items.push(m[1] ?? '');
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim();
      if (
        !cur ||
        /^```/.test(cur) ||
        /^#{2,4} /.test(cur) ||
        /^>/.test(cur) ||
        /^[-*] /.test(cur) ||
        /^\d+\. /.test(cur) ||
        cur.startsWith('|') ||
        /^(-{3,}|\*{3,})$/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

function renderInline(
  text: string,
  onNavigateInternal?: (slug: string) => void,
  keyPrefix = 'in',
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match = pattern.exec(text);
  let partIdx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;

    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1] ?? '';
        const href = linkMatch[2] ?? '';
        const internalMatch = /^\/docs\/([a-z0-9/-]+)$/.exec(href);
        if (internalMatch && onNavigateInternal) {
          const targetSlug = internalMatch[1] ?? '';
          nodes.push(
            <a
              key={key}
              href={href}
              onClick={(e) => {
                e.preventDefault();
                onNavigateInternal(targetSlug);
              }}
            >
              {label}
            </a>,
          );
        } else {
          const isExternal = /^https?:\/\//.test(href);
          nodes.push(
            <a
              key={key}
              href={href}
              target={isExternal ? '_blank' : undefined}
              rel={isExternal ? 'noreferrer' : undefined}
            >
              {label}
            </a>,
          );
        }
      }
    }

    lastIndex = pattern.lastIndex;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export interface MarkdownContentProps {
  markdown: string;
  /** SVG of mermaid blocks, keyed by their source. Blocks without one are shown as code. */
  diagrams?: Record<string, string>;
  onNavigateSlug?: (slug: string) => void;
}

export function MarkdownContent({ markdown, diagrams, onNavigateSlug }: MarkdownContentProps) {
  const blocks = parseBlocks(markdown);

  return (
    <div className="md-body">
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        switch (block.type) {
          case 'heading':
            if (block.level === 2) {
              return (
                <h2 key={key} id={block.id}>
                  {renderInline(block.text, onNavigateSlug, key)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={key} id={block.id}>
                  {renderInline(block.text, onNavigateSlug, key)}
                </h3>
              );
            }
            return (
              <h4 key={key} id={block.id}>
                {renderInline(block.text, onNavigateSlug, key)}
              </h4>
            );
          case 'code': {
            const svg = block.language === 'mermaid' ? diagrams?.[block.code] : undefined;
            if (svg) {
              return (
                <div
                  key={key}
                  className="md-diagram"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: drawn from our own guide at build time
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              );
            }
            return <CodeBlock key={key} code={block.code} language={block.language} />;
          }
          case 'table':
            return (
              <div className="md-table-wrap" key={key}>
                <table className="comparison-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hIdx) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: static markdown headers
                        <th key={hIdx}>{renderInline(h, onNavigateSlug, `${key}-h-${hIdx}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: static markdown rows
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: static markdown cells
                          <td key={cIdx}>
                            {renderInline(cell, onNavigateSlug, `${key}-r${rIdx}-c${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="md-callout">
                {renderInline(block.text, onNavigateSlug, key)}
              </blockquote>
            );
          case 'list':
            return block.ordered ? (
              <ol key={key}>
                {block.items.map((item, iIdx) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static markdown list items
                  <li key={iIdx}>{renderInline(item, onNavigateSlug, `${key}-i-${iIdx}`)}</li>
                ))}
              </ol>
            ) : (
              <ul key={key}>
                {block.items.map((item, iIdx) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static markdown list items
                  <li key={iIdx}>{renderInline(item, onNavigateSlug, `${key}-i-${iIdx}`)}</li>
                ))}
              </ul>
            );
          case 'hr':
            return <hr key={key} className="panel-divider" />;
          case 'paragraph':
            return <p key={key}>{renderInline(block.text, onNavigateSlug, key)}</p>;
        }
      })}
    </div>
  );
}
