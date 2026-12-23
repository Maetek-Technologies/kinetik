import {
  KINETIK_TARGET_PRESETS,
  type KinetikUiTarget,
  type TargetTokenPreset,
} from '@maetek/kinetik-tokens';
import { type CSSProperties, type ReactNode, createContext, useContext, useMemo } from 'react';

export type KinetikTheme = 'light' | 'dark';

export interface KinetikTargetContextValue {
  target: KinetikUiTarget;
  theme: KinetikTheme;
  preset: TargetTokenPreset;
  accentHex: string;
}

export interface KinetikTargetProviderProps {
  target?: KinetikUiTarget;
  theme?: KinetikTheme;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

const DEFAULT_CONTEXT: KinetikTargetContextValue = {
  target: 'web',
  theme: 'light',
  preset: KINETIK_TARGET_PRESETS.web,
  accentHex: KINETIK_TARGET_PRESETS.web.accentHex,
};

const KinetikTargetContext = createContext<KinetikTargetContextValue>(DEFAULT_CONTEXT);

/**
 * Detects the best Kinetik UI target from the runtime environment.
 * Returns `'web'` safely during SSR or when browser APIs are unavailable.
 */
export function detectKinetikTarget(): KinetikUiTarget {
  if (typeof window === 'undefined') {
    return 'web';
  }

  const isTauri = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const isNarrowViewport = window.innerWidth > 0 && window.innerWidth < 768;

  if (isTauri) {
    return isCoarsePointer || isNarrowViewport ? 'mobile' : 'desktop';
  }

  if (isCoarsePointer && isNarrowViewport) {
    return 'mobile';
  }

  return 'web';
}

type CssVarStyle = CSSProperties & Record<`--${string}`, string>;

/**
 * Provides the active Kinetik target (`web` | `desktop` | `mobile`) and theme (`light` | `dark`)
 * to descendant adaptive primitives, injecting target CSS custom properties automatically.
 */
export function KinetikTargetProvider({
  target,
  theme = 'light',
  className,
  style,
  children,
}: KinetikTargetProviderProps) {
  const resolvedTarget = target ?? detectKinetikTarget();
  const preset = KINETIK_TARGET_PRESETS[resolvedTarget];

  const contextValue = useMemo<KinetikTargetContextValue>(
    () => ({
      target: resolvedTarget,
      theme,
      preset,
      accentHex: preset.accentHex,
    }),
    [preset, resolvedTarget, theme],
  );

  const mergedStyle: CssVarStyle = {
    '--kinetik-color-brand-primary': preset.accentHex,
    '--kinetik-control-min-height': preset.controlMinHeight,
    '--kinetik-row-height': preset.rowHeight,
    '--kinetik-container-padding': preset.containerPadding,
    ...style,
  };

  return (
    <KinetikTargetContext.Provider value={contextValue}>
      <div
        className={className}
        data-kinetik-target={resolvedTarget}
        data-kinetik-theme={theme}
        style={mergedStyle}
      >
        {children}
      </div>
    </KinetikTargetContext.Provider>
  );
}

/**
 * Reads the active Kinetik target context. Safely falls back to the `'web'` preset
 * when called outside `<KinetikTargetProvider>`.
 */
export function useKinetikTarget(override?: KinetikUiTarget): KinetikTargetContextValue {
  const ctx = useContext(KinetikTargetContext);
  if (!override || override === ctx.target) {
    return ctx;
  }
  const preset = KINETIK_TARGET_PRESETS[override];
  return {
    target: override,
    theme: ctx.theme,
    preset,
    accentHex: preset.accentHex,
  };
}
