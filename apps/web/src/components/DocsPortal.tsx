import { useMemo, useState } from 'react';
import {
  DEFAULT_DOC_SLUG,
  DOC_GROUPS,
  DOC_PAGES,
  type DocPage,
  getDocBySlug,
} from '../data/generated-docs';
import { MarkdownContent } from './MarkdownContent';

export interface DocsPortalProps {
  activeSlug: string;
  onSelectSlug: (slug: string) => void;
}

const DOC_STUDIO_TEMPLATE_MAP: Record<string, string> = {
  'recipes/surge-pricing': 'rideshare',
  'recipes/deposits-and-holds': 'rental',
  'recipes/limited-stock': 'retail',
  'concepts/domain-modeling': 'coworking',
};

function studioUrlForDoc(slug: string): string {
  const tpl = DOC_STUDIO_TEMPLATE_MAP[slug];
  return tpl ? `https://studio.kinetik.build/?template=${tpl}` : 'https://studio.kinetik.build/';
}

export function DocsPortal({ activeSlug, onSelectSlug }: DocsPortalProps) {
  const [query, setQuery] = useState('');

  const activePage: DocPage =
    getDocBySlug(activeSlug) ?? getDocBySlug(DEFAULT_DOC_SLUG) ?? (DOC_PAGES[0] as DocPage);

  const filteredPages = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return DOC_PAGES;
    }
    return DOC_PAGES.filter(
      (page) =>
        page.title.toLowerCase().includes(q) ||
        page.group.toLowerCase().includes(q) ||
        page.summary.toLowerCase().includes(q) ||
        page.markdown.toLowerCase().includes(q),
    );
  }, [query]);

  const activeIndex = DOC_PAGES.findIndex((p) => p.slug === activePage.slug);
  const prevPage = activeIndex > 0 ? DOC_PAGES[activeIndex - 1] : undefined;
  const nextPage =
    activeIndex >= 0 && activeIndex < DOC_PAGES.length - 1 ? DOC_PAGES[activeIndex + 1] : undefined;
  const activeGroupLabel =
    DOC_GROUPS.find((g) => g.id === activePage.group)?.label ?? activePage.group;

  return (
    <section className="docs-layout" data-testid="docs-view">
      <aside className="docs-sidebar panel" aria-label="Documentation navigation">
        <div className="docs-sidebar-head">
          <img
            src="/logo-mark.png"
            alt=""
            aria-hidden="true"
            className="docs-logo"
            width={28}
            height={28}
          />
          <div>
            <strong>Kinetik Docs</strong>
            <div className="muted" style={{ fontSize: '0.74rem' }}>
              Generated from Developer&apos;s Guide
            </div>
          </div>
        </div>

        <input
          type="search"
          aria-label="Search documentation"
          className="docs-search-input"
          placeholder="Search docs (e.g. Stripe, MCP, Next.js)..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {filteredPages.length === 0 ? (
          <p className="muted" style={{ fontSize: '0.84rem', marginTop: '0.75rem' }}>
            No pages matched &ldquo;{query}&rdquo;.
          </p>
        ) : (
          <div className="docs-nav-groups">
            {DOC_GROUPS.map((group) => {
              const items = filteredPages.filter((p) => p.group === group.id);
              if (items.length === 0) return null;
              return (
                <div className="docs-nav-group" key={group.id}>
                  <div className="docs-nav-group-label">{group.label}</div>
                  <ul>
                    {items.map((page) => {
                      const isActive = page.slug === activePage.slug;
                      return (
                        <li key={page.slug}>
                          <a
                            href={`/docs/${page.slug}`}
                            className={isActive ? 'docs-nav-link active' : 'docs-nav-link'}
                            aria-current={isActive ? 'page' : undefined}
                            onClick={(e) => {
                              e.preventDefault();
                              onSelectSlug(page.slug);
                            }}
                          >
                            {page.title}
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}

        <div className="docs-sidebar-footer">
          <a href="/llms.txt" target="_blank" rel="noreferrer">
            /llms.txt
          </a>
          <span aria-hidden="true"> · </span>
          <a
            href="https://github.com/Maetek-Technologies/kinetik/blob/main/docs/DEVELOPERS_GUIDE.md"
            target="_blank"
            rel="noreferrer"
          >
            Source MD
          </a>
        </div>
      </aside>

      <article className="docs-article panel" data-testid={`doc-page-${activePage.slug}`}>
        <header className="docs-article-head">
          <div className="docs-article-head-top">
            <span className="tag">{activeGroupLabel}</span>
            <a
              className="studio-jump-link"
              href={studioUrlForDoc(activePage.slug)}
              target="_blank"
              rel="noreferrer"
            >
              Open in Studio ↗
            </a>
          </div>
          <h1>{activePage.title}</h1>
          <p className="muted">{activePage.summary}</p>
        </header>

        <MarkdownContent
          markdown={activePage.markdown}
          diagrams={activePage.diagrams}
          onNavigateSlug={onSelectSlug}
        />

        <nav className="docs-pager" aria-label="Documentation pagination">
          {prevPage ? (
            <button
              type="button"
              className="docs-pager-btn"
              onClick={() => onSelectSlug(prevPage.slug)}
            >
              <span className="meta-label">Previous</span>
              <strong>← {prevPage.title}</strong>
            </button>
          ) : (
            <div />
          )}
          {nextPage ? (
            <button
              type="button"
              className="docs-pager-btn docs-pager-next"
              onClick={() => onSelectSlug(nextPage.slug)}
            >
              <span className="meta-label">Next</span>
              <strong>{nextPage.title} →</strong>
            </button>
          ) : null}
        </nav>
      </article>
    </section>
  );
}
