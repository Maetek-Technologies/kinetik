import {
  KINETIK_DARK_THEME_OVERRIDES,
  KINETIK_TARGET_PRESETS,
  KINETIK_W3C_TOKENS,
  type KinetikUiTarget,
  type TargetTokenPreset,
  computeContrastRatio,
  flattenTokens,
} from '@maetek/kinetik-tokens';
import { type CSSProperties, type ReactNode, createContext, useContext, useMemo } from 'react';

export type KinetikTheme = 'light' | 'dark';

export interface KinetikTargetContextValue {
  target: KinetikUiTarget;
  theme: KinetikTheme;
  preset: TargetTokenPreset;
  accentHex: string;
}

export interface KinetikBrandConfig {
  primary?: string;
  foreground?: string;
}

export interface KinetikTargetProviderProps {
  target?: KinetikUiTarget;
  theme?: KinetikTheme;
  brand?: KinetikBrandConfig;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

function pickContrastingForeground(primary: string, fallback: string): string {
  try {
    const darkContrast = computeContrastRatio('#0F172A', primary);
    const lightContrast = computeContrastRatio('#F8FAFC', primary);
    return darkContrast >= lightContrast ? '#0F172A' : '#F8FAFC';
  } catch {
    return fallback;
  }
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

type CssVarMap = Record<`--${string}`, string>;
type CssVarStyle = CSSProperties & CssVarMap;

const LIGHT_COLOR_CSS_VARS: CssVarMap = Object.fromEntries(
  flattenTokens(KINETIK_W3C_TOKENS.color, 'color').map((token) => [
    token.cssVar as `--${string}`,
    String(token.value),
  ]),
);

const DARK_COLOR_CSS_VARS: CssVarMap = {
  ...LIGHT_COLOR_CSS_VARS,
  ...Object.fromEntries(
    flattenTokens(KINETIK_DARK_THEME_OVERRIDES).map((token) => [
      token.cssVar as `--${string}`,
      String(token.value),
    ]),
  ),
};

/**
 * Provides the active Kinetik target (`web` | `desktop` | `mobile`) and theme (`light` | `dark`)
 * to descendant adaptive primitives, injecting target CSS custom properties automatically.
 */
export function KinetikTargetProvider({
  target,
  theme = 'light',
  brand,
  className,
  style,
  children,
}: KinetikTargetProviderProps) {
  const resolvedTarget = target ?? detectKinetikTarget();
  const preset = KINETIK_TARGET_PRESETS[resolvedTarget];
  const resolvedBrandPrimary = brand?.primary ?? preset.accentHex;
  const resolvedBrandForeground =
    brand?.foreground ??
    (brand?.primary
      ? pickContrastingForeground(brand.primary, preset.brandForegroundHex)
      : preset.brandForegroundHex);

  const contextValue = useMemo<KinetikTargetContextValue>(
    () => ({
      target: resolvedTarget,
      theme,
      preset,
      accentHex: resolvedBrandPrimary,
    }),
    [preset, resolvedBrandPrimary, resolvedTarget, theme],
  );

  const themeColorVars = theme === 'dark' ? DARK_COLOR_CSS_VARS : LIGHT_COLOR_CSS_VARS;

  const mergedStyle: CssVarStyle = {
    ...themeColorVars,
    '--kinetik-color-brand-primary': resolvedBrandPrimary,
    '--kinetik-color-brand-foreground': resolvedBrandForeground,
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
