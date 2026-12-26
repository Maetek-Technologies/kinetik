import { KINETIK_TOKENS, type KinetikUiTarget } from '@maetek/kinetik-tokens';
import { type ReactNode, useState } from 'react';
import { useKinetikTarget } from '../target-provider';
import { KINETIK_SECONDARY_BUTTON_STYLE } from './styles';

export interface KinetikPageProps {
  title: string;
  subtitle?: string;
  sidebar?: ReactNode;
  defaultSidebarOpen?: boolean;
  hideSidebarLabel?: string;
  showSidebarLabel?: string;
  headerActions?: ReactNode;
  footer?: ReactNode;
  bottomSheet?: ReactNode;
  target?: KinetikUiTarget;
  className?: string;
  children: ReactNode;
}

/**
 * Target-adaptive page shell:
 * - `desktop`: multi-pane split layout with collapsible sidebar toggle and persistent toolbar
 * - `mobile`: single-column touch stack with safe-area padding and bottom-sheet slot (no desktop sidebar)
 * - `web`: responsive container with semantic header, main, and footer landmarks
 */
export function KinetikPage({
  title,
  subtitle,
  sidebar,
  defaultSidebarOpen = true,
  hideSidebarLabel = 'Hide Sidebar',
  showSidebarLabel = 'Show Sidebar',
  headerActions,
  footer,
  bottomSheet,
  target,
  className,
  children,
}: KinetikPageProps) {
  const { target: resolvedTarget, preset } = useKinetikTarget(target);
  const [sidebarOpen, setSidebarOpen] = useState(defaultSidebarOpen);

  if (resolvedTarget === 'desktop') {
    return (
      <div
        className={className}
        data-kinetik-component="page"
        data-kinetik-target="desktop"
        data-kinetik-layout="desktop-split"
        style={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: '100%',
          gap: KINETIK_TOKENS.spacing.sm,
        }}
      >
        <header
          data-kinetik-slot="header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: KINETIK_TOKENS.spacing.md,
            padding: preset.containerPadding,
            borderBottom: `1px solid ${KINETIK_TOKENS.color.border.subtle}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: KINETIK_TOKENS.spacing.sm }}>
            {sidebar ? (
              <button
                type="button"
                aria-expanded={sidebarOpen}
                data-kinetik-action="toggle-sidebar"
                onClick={() => setSidebarOpen((open) => !open)}
                style={{
                  ...KINETIK_SECONDARY_BUTTON_STYLE,
                  minHeight: preset.controlMinHeight,
                  padding: `0 ${KINETIK_TOKENS.spacing.sm}`,
                  borderColor: 'var(--kinetik-color-brand-primary)',
                }}
              >
                {sidebarOpen ? hideSidebarLabel : showSidebarLabel}
              </button>
            ) : null}
            <div>
              <h1 style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.headingMd }}>{title}</h1>
              {subtitle ? (
                <p style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.bodySm }}>{subtitle}</p>
              ) : null}
            </div>
          </div>
          {headerActions ? <div data-kinetik-slot="header-actions">{headerActions}</div> : null}
        </header>

        <div
          style={{
            display: 'flex',
            flex: 1,
            gap: KINETIK_TOKENS.spacing.md,
            padding: `0 ${preset.containerPadding}`,
          }}
        >
          {sidebar && sidebarOpen ? (
            <aside
              data-kinetik-slot="sidebar"
              style={{
                width: '260px',
                flexShrink: 0,
                borderRight: `1px solid ${KINETIK_TOKENS.color.border.subtle}`,
                paddingRight: KINETIK_TOKENS.spacing.md,
              }}
            >
              {sidebar}
            </aside>
          ) : null}
          <main style={{ flex: 1, minWidth: 0 }}>{children}</main>
        </div>

        {footer ? (
          <footer
            data-kinetik-slot="footer"
            style={{
              padding: preset.containerPadding,
              borderTop: `1px solid ${KINETIK_TOKENS.color.border.subtle}`,
            }}
          >
            {footer}
          </footer>
        ) : null}
      </div>
    );
  }

  if (resolvedTarget === 'mobile') {
    return (
      <div
        className={className}
        data-kinetik-component="page"
        data-kinetik-target="mobile"
        data-kinetik-layout="mobile-stack"
        style={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: '100%',
          padding: preset.containerPadding,
          paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
          gap: KINETIK_TOKENS.spacing.md,
        }}
      >
        <header
          data-kinetik-slot="header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: KINETIK_TOKENS.spacing.sm,
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.headingMd }}>{title}</h1>
            {subtitle ? (
              <p style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.bodySm }}>{subtitle}</p>
            ) : null}
          </div>
          {headerActions ? <div data-kinetik-slot="header-actions">{headerActions}</div> : null}
        </header>

        <main style={{ flex: 1, minWidth: 0 }}>{children}</main>

        {bottomSheet ? <div data-kinetik-slot="bottom-sheet">{bottomSheet}</div> : null}
        {footer ? <footer data-kinetik-slot="footer">{footer}</footer> : null}
      </div>
    );
  }

  return (
    <div
      className={className}
      data-kinetik-component="page"
      data-kinetik-target="web"
      data-kinetik-layout="web-responsive"
      style={{
        maxWidth: '1200px',
        margin: '0 auto',
        padding: preset.containerPadding,
        display: 'flex',
        flexDirection: 'column',
        gap: KINETIK_TOKENS.spacing.lg,
      }}
    >
      <header
        data-kinetik-slot="header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: KINETIK_TOKENS.spacing.md,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.headingLg }}>{title}</h1>
          {subtitle ? (
            <p style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.bodyMd }}>{subtitle}</p>
          ) : null}
        </div>
        {headerActions ? <div data-kinetik-slot="header-actions">{headerActions}</div> : null}
      </header>

      <main style={{ flex: 1, minWidth: 0 }}>{children}</main>

      {footer ? <footer data-kinetik-slot="footer">{footer}</footer> : null}
    </div>
  );
}
