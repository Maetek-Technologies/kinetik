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
 * - `desktop`: `docked-inspector` side panel
 * - `mobile`: `bottom-sheet` drawer with `>= 48px` close button
 * - `web`: centered `modal` dialog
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

  const sheetMode =
    resolvedTarget === 'desktop'
      ? 'docked-inspector'
      : resolvedTarget === 'mobile'
        ? 'bottom-sheet'
        : 'modal';

  return (
    <dialog
      open
      className={className}
      aria-modal="true"
      aria-label={title}
      data-kinetik-component="sheet"
      data-kinetik-target={resolvedTarget}
      data-kinetik-sheet-mode={sheetMode}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: KINETIK_TOKENS.spacing.sm,
        padding: preset.containerPadding,
        backgroundColor: KINETIK_TOKENS.color.surface.elevated,
        border: `1px solid ${KINETIK_TOKENS.color.border.default}`,
        borderRadius:
          resolvedTarget === 'mobile'
            ? `${KINETIK_TOKENS.radius.lg} ${KINETIK_TOKENS.radius.lg} 0 0`
            : KINETIK_TOKENS.radius.md,
        boxShadow: KINETIK_TOKENS.elevation.lg,
      }}
    >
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
    </dialog>
  );
}
