import { KINETIK_TOKENS } from '@maetek/kinetik-tokens';
import type { CSSProperties } from 'react';

/**
 * Shared secondary button styles aligned with `Kinetik.Action` (`variant="secondary"`).
 */
export const KINETIK_SECONDARY_BUTTON_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: KINETIK_TOKENS.radius.sm,
  border: '1px solid var(--kinetik-color-border-default)',
  backgroundColor: 'var(--kinetik-color-surface-elevated)',
  color: 'var(--kinetik-color-text-primary)',
  font: 'inherit',
  fontFamily: 'inherit',
  fontSize: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
};
