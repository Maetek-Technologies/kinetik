import { KINETIK_TOKENS, type KinetikUiTarget } from '@maetek/kinetik-tokens';
import { type ReactNode, useEffect, useRef } from 'react';
import { useKinetikTarget } from '../target-provider';

export interface KinetikSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel?: string;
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
  closeLabel = 'Close',
  target,
  className,
  children,
}: KinetikSheetProps) {
  const { target: resolvedTarget, preset } = useKinetikTarget(target);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const supportsNativeModal =
    resolvedTarget !== 'desktop' &&
    typeof HTMLDialogElement !== 'undefined' &&
    typeof HTMLDialogElement.prototype.showModal === 'function';

  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return undefined;
    }
    const dialog = resolvedTarget === 'desktop' ? null : dialogRef.current;
    const useNativeModal = Boolean(dialog && typeof dialog.showModal === 'function');

    if (dialog) {
      if (useNativeModal) {
        if (!dialog.open) {
          dialog.showModal();
        }
        // Fallback for minimal dialog mocks in test environments that do not set `open`.
        if (!dialog.hasAttribute('open')) {
          dialog.setAttribute('open', '');
        }
      } else if (!dialog.hasAttribute('open')) {
        dialog.setAttribute('open', '');
      }
    }

    const handleCancel = (event: Event) => {
      event.preventDefault();
      onCloseRef.current();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
      }
    };

    if (dialog && useNativeModal) {
      dialog.addEventListener('cancel', handleCancel);
    } else {
      window.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      if (dialog && useNativeModal) {
        dialog.removeEventListener('cancel', handleCancel);
        if (typeof dialog.close === 'function' && (dialog.open || dialog.hasAttribute('open'))) {
          dialog.close();
        }
      } else {
        window.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [open, resolvedTarget]);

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
          aria-label={closeLabel}
          onClick={onClose}
          style={{
            minHeight: preset.controlMinHeight,
            minWidth: resolvedTarget === 'mobile' ? KINETIK_TOKENS.touch.minTarget : undefined,
            padding: `0 ${KINETIK_TOKENS.spacing.sm}`,
            backgroundColor: 'var(--kinetik-color-surface-subtle, #F1F5F9)',
            color: 'var(--kinetik-color-text-primary, #0F172A)',
            border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
            borderRadius: KINETIK_TOKENS.radius.sm,
            font: 'inherit',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          {closeLabel}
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
  const paddingStyle = {
    paddingTop: preset.containerPadding,
    paddingRight: preset.containerPadding,
    paddingBottom:
      resolvedTarget === 'mobile'
        ? 'max(16px, env(safe-area-inset-bottom, 0px))'
        : preset.containerPadding,
    paddingLeft: preset.containerPadding,
  };
  const baseDialogStyle =
    resolvedTarget === 'mobile'
      ? {
          position: 'fixed' as const,
          top: 'auto',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 50,
          margin: 0,
          width: '100%',
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - env(safe-area-inset-top, 0px))',
          overflowY: 'auto' as const,
          boxSizing: 'border-box' as const,
          backgroundColor: 'var(--kinetik-color-surface-elevated, #FFFFFF)',
          color: 'var(--kinetik-color-text-primary, #0F172A)',
          border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
          borderRadius: `${KINETIK_TOKENS.radius.lg} ${KINETIK_TOKENS.radius.lg} 0 0`,
          boxShadow: KINETIK_TOKENS.elevation.lg,
        }
      : {
          position: 'fixed' as const,
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 50,
          margin: 0,
          width: 'min(560px, calc(100vw - 32px))',
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - 32px)',
          overflowY: 'auto' as const,
          boxSizing: 'border-box' as const,
          backgroundColor: 'var(--kinetik-color-surface-elevated, #FFFFFF)',
          color: 'var(--kinetik-color-text-primary, #0F172A)',
          border: '1px solid var(--kinetik-color-border-default, #CBD5E1)',
          borderRadius: KINETIK_TOKENS.radius.md,
          boxShadow: KINETIK_TOKENS.elevation.lg,
        };

  return (
    <>
      {supportsNativeModal ? null : (
        /* biome-ignore lint/a11y/useKeyWithClickEvents: aria-hidden backdrop; keyboard dismissal uses Escape and Close button */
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
      )}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: native modal backdrop click; keyboard dismissal uses cancel/Escape and Close button */}
      <dialog
        ref={dialogRef}
        className={className}
        aria-modal="true"
        aria-label={title}
        data-kinetik-component="sheet"
        data-kinetik-target={resolvedTarget}
        data-kinetik-sheet-mode={sheetMode}
        onClick={(event) => {
          if (supportsNativeModal && event.target === event.currentTarget) {
            onCloseRef.current();
          }
        }}
        style={
          supportsNativeModal
            ? { ...baseDialogStyle, padding: 0 }
            : {
                ...baseDialogStyle,
                display: 'flex',
                flexDirection: 'column',
                gap: KINETIK_TOKENS.spacing.sm,
                ...paddingStyle,
              }
        }
      >
        {supportsNativeModal ? (
          <div
            data-kinetik-sheet-body="true"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: KINETIK_TOKENS.spacing.sm,
              width: '100%',
              boxSizing: 'border-box',
              ...paddingStyle,
            }}
          >
            {sheetBody}
          </div>
        ) : (
          sheetBody
        )}
      </dialog>
    </>
  );
}
