import { KINETIK_TOKENS, type KinetikUiTarget } from '@maetek/kinetik-tokens';
import type { ReactNode } from 'react';
import { useKinetikTarget } from '../target-provider';

export interface KinetikActionProps {
  label: string;
  onClick?: () => void;
  type?: 'button' | 'submit' | 'reset';
  fab?: boolean;
  shortcut?: string;
  icon?: ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  ariaLabel?: string;
  target?: KinetikUiTarget;
  className?: string;
}

/**
 * Target-adaptive action button:
 * - `desktop`: compact `32px` toolbar button with `<kbd>` shortcut hint
 * - `mobile`: `>= 48px` touch target (`fab` pill when `fab={true}`)
 * - `web`: standard `40px` button
 */
export function KinetikAction({
  label,
  onClick,
  type = 'button',
  fab = false,
  shortcut,
  icon,
  variant = 'primary',
  disabled = false,
  ariaLabel,
  target,
  className,
}: KinetikActionProps) {
  const { target: resolvedTarget, preset } = useKinetikTarget(target);

  const mode =
    resolvedTarget === 'desktop'
      ? 'toolbar-button'
      : resolvedTarget === 'mobile'
        ? fab
          ? 'fab'
          : 'touch-cta'
        : 'button';

  const backgroundColor =
    variant === 'danger'
      ? 'var(--kinetik-color-status-error)'
      : variant === 'secondary'
        ? 'var(--kinetik-color-surface-elevated)'
        : 'var(--kinetik-color-brand-primary)';

  const color =
    variant === 'danger'
      ? 'var(--kinetik-color-status-error-foreground)'
      : variant === 'secondary'
        ? 'var(--kinetik-color-text-primary)'
        : 'var(--kinetik-color-brand-foreground)';

  return (
    <button
      type={type}
      className={className}
      disabled={disabled}
      aria-label={ariaLabel}
      title={resolvedTarget === 'desktop' && shortcut ? `${label} (${shortcut})` : undefined}
      onClick={onClick}
      data-kinetik-component="action"
      data-kinetik-target={resolvedTarget}
      data-kinetik-action-mode={mode}
      data-kinetik-variant={variant}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: KINETIK_TOKENS.spacing.xs,
        minHeight: preset.controlMinHeight,
        minWidth: resolvedTarget === 'mobile' ? KINETIK_TOKENS.touch.minTarget : undefined,
        padding: `0 ${KINETIK_TOKENS.spacing.md}`,
        borderRadius:
          resolvedTarget === 'mobile' && fab
            ? KINETIK_TOKENS.radius.full
            : KINETIK_TOKENS.radius.sm,
        border:
          variant === 'secondary'
            ? '1px solid var(--kinetik-color-border-default)'
            : '1px solid transparent',
        backgroundColor,
        color,
        fontWeight: 600,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      <span>{label}</span>
      {resolvedTarget === 'desktop' && shortcut ? (
        <kbd
          data-kinetik-shortcut="true"
          style={{
            fontFamily: KINETIK_TOKENS.typography.fontMono,
            fontSize: KINETIK_TOKENS.typography.bodySm,
            marginLeft: KINETIK_TOKENS.spacing.xs,
          }}
        >
          {shortcut}
        </kbd>
      ) : null}
    </button>
  );
}
