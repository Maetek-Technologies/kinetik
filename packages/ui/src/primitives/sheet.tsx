import { KINETIK_TOKENS, type KinetikUiTarget } from '@maetek/kinetik-tokens';
import { type ReactNode, useEffect } from 'react';
import { useKinetikTarget } from '../target-provider';

export interface KinetikSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  target?: KinetikUiTarget;
  className?: string;
  children: ReactNode;
}

/**
 * Target-adaptive overlay container:
 * - `desktop`: non-modal `docked-inspector` side panel (`<aside role="region">`)
 * - `mobile`: fixed `bottom-sheet` drawer with safe-area bottom padding and `>= 48px` close button
 * - `web`: centered `modal` dialog with `aria-modal="true"`
 */
export function KinetikSheet({
  open,
  onClose,
  title,
  target,
  className,
  children,
}: KinetikSheetProps) {
  const { target: resolvedTarget, preset } = useKinetikTarget(target);

  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const sheetBody = (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: KINETIK_TOKENS.spacing.sm,
        }}
      >
        <h2 style={{ margin: 0, fontSize: KINETIK_TOKENS.typography.headingSm }}>{title}</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          style={{
            minHeight: preset.controlMinHeight,
            minWidth: resolvedTarget === 'mobile' ? KINETIK_TOKENS.touch.minTarget : undefined,
            padding: `0 ${KINETIK_TOKENS.spacing.sm}`,
            cursor: 'pointer',
          }}
        >
          Close
        </button>
      </div>
      <div>{children}</div>
    </>
  );

  if (resolvedTarget === 'desktop') {
    return (
      <aside
        // biome-ignore lint/a11y/useSemanticElements: docked inspector uses <aside role="region"> landmark contract
        role="region"
        aria-label={title}
        className={className}
        data-kinetik-component="sheet"
        data-kinetik-target="desktop"
        data-kinetik-sheet-mode="docked-inspector"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: KINETIK_TOKENS.spacing.sm,
          padding: preset.containerPadding,
          backgroundColor: 'var(--kinetik-color-surface-elevated, #FFFFFF)',
          color: 'var(--kinetik-color-text-primary, #0F172A)',
          border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
          borderRadius: KINETIK_TOKENS.radius.md,
          boxShadow: KINETIK_TOKENS.elevation.lg,
        }}
      >
        {sheetBody}
      </aside>
    );
  }

  const sheetMode = resolvedTarget === 'mobile' ? 'bottom-sheet' : 'modal';

  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: aria-hidden backdrop; keyboard dismissal uses Escape and Close button */}
      <div
        aria-hidden="true"
        data-kinetik-sheet-backdrop="true"
        onClick={onClose}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 49,
          backgroundColor: 'rgba(15, 23, 42, 0.45)',
        }}
      />
      <dialog
        open
        className={className}
        aria-modal="true"
        aria-label={title}
        data-kinetik-component="sheet"
        data-kinetik-target={resolvedTarget}
        data-kinetik-sheet-mode={sheetMode}
        style={
          resolvedTarget === 'mobile'
            ? {
                position: 'fixed',
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: 50,
                margin: 0,
                width: '100%',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                gap: KINETIK_TOKENS.spacing.sm,
                paddingTop: preset.containerPadding,
                paddingRight: preset.containerPadding,
                paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
                paddingLeft: preset.containerPadding,
                backgroundColor: 'var(--kinetik-color-surface-elevated, #FFFFFF)',
                color: 'var(--kinetik-color-text-primary, #0F172A)',
                border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
                borderRadius: `${KINETIK_TOKENS.radius.lg} ${KINETIK_TOKENS.radius.lg} 0 0`,
                boxShadow: KINETIK_TOKENS.elevation.lg,
              }
            : {
                position: 'fixed',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                zIndex: 50,
                margin: 0,
                width: 'min(560px, calc(100vw - 32px))',
                maxWidth: '100%',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                gap: KINETIK_TOKENS.spacing.sm,
                paddingTop: preset.containerPadding,
                paddingRight: preset.containerPadding,
                paddingBottom: preset.containerPadding,
                paddingLeft: preset.containerPadding,
                backgroundColor: 'var(--kinetik-color-surface-elevated, #FFFFFF)',
                color: 'var(--kinetik-color-text-primary, #0F172A)',
                border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
                borderRadius: KINETIK_TOKENS.radius.md,
                boxShadow: KINETIK_TOKENS.elevation.lg,
              }
        }
      >
        {sheetBody}
      </dialog>
    </>
  );
}
