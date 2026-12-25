import { BRAND_PALETTE, type KinetikUiTarget } from './brand';

export interface W3cToken<TType extends string = string> {
  $value: string | number;
  $type: TType;
  $description?: string;
}

export interface W3cTokenGroup {
  [key: string]: W3cToken | W3cTokenGroup;
}

export interface FlatToken {
  path: string;
  cssVar: string;
  value: string | number;
  type: string;
  description?: string;
}

export interface TargetTokenPreset {
  target: KinetikUiTarget;
  accentHex: string;
  brandForegroundHex: string;
  density: 'compact' | 'comfortable' | 'touch';
  controlMinHeight: string;
  rowHeight: string;
  containerPadding: string;
}

/**
 * Canonical W3C Design Tokens Community Group definition for Kinetik.
 * Zero-IO single source of truth shared across Web, Desktop, Mobile, and Agent CLI surfaces.
 */
export const KINETIK_W3C_TOKENS = {
  color: {
    brand: {
      primary: {
        $value: BRAND_PALETTE.primary,
        $type: 'color',
        $description: 'Primary Kinetik brand accent (defaults to Desktop blue).',
      },
      foreground: {
        $value: '#F8FAFC',
        $type: 'color',
        $description: 'Foreground text color paired with the default primary brand accent.',
      },
      web: {
        $value: BRAND_PALETTE.web,
        $type: 'color',
        $description: 'Kinetik Web sub-mark accent.',
      },
      desktop: {
        $value: BRAND_PALETTE.desktop,
        $type: 'color',
        $description: 'Kinetik Desktop sub-mark accent.',
      },
      mobile: {
        $value: BRAND_PALETTE.mobile,
        $type: 'color',
        $description: 'Kinetik Mobile sub-mark accent.',
      },
      agent: {
        $value: BRAND_PALETTE.agent,
        $type: 'color',
        $description: 'Kinetik Agent & CLI orchestration accent.',
      },
    },
    surface: {
      canvas: { $value: '#F8FAFC', $type: 'color' },
      elevated: { $value: '#FFFFFF', $type: 'color' },
      subtle: { $value: '#F1F5F9', $type: 'color' },
      inverse: { $value: '#0F172A', $type: 'color' },
    },
    text: {
      primary: { $value: '#0F172A', $type: 'color' },
      secondary: { $value: '#334155', $type: 'color' },
      muted: { $value: '#64748B', $type: 'color' },
      inverse: { $value: '#F8FAFC', $type: 'color' },
    },
    border: {
      subtle: { $value: '#E2E8F0', $type: 'color' },
      default: { $value: '#CBD5E1', $type: 'color' },
      strong: { $value: '#94A3B8', $type: 'color' },
    },
    status: {
      success: { $value: '#16A34A', $type: 'color' },
      warning: { $value: '#D97706', $type: 'color' },
      error: { $value: '#DC2626', $type: 'color' },
      errorForeground: { $value: '#F8FAFC', $type: 'color' },
      info: { $value: '#0284C7', $type: 'color' },
    },
  },
  spacing: {
    xs: { $value: '4px', $type: 'dimension' },
    sm: { $value: '8px', $type: 'dimension' },
    md: { $value: '16px', $type: 'dimension' },
    lg: { $value: '24px', $type: 'dimension' },
    xl: { $value: '32px', $type: 'dimension' },
    '2xl': { $value: '48px', $type: 'dimension' },
  },
  typography: {
    fontSans: {
      $value: 'Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      $type: 'fontFamily',
    },
    fontMono: {
      $value: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      $type: 'fontFamily',
    },
    headingSm: { $value: '16px', $type: 'dimension' },
    headingMd: { $value: '20px', $type: 'dimension' },
    headingLg: { $value: '28px', $type: 'dimension' },
    bodySm: { $value: '13px', $type: 'dimension' },
    bodyMd: { $value: '15px', $type: 'dimension' },
  },
  radius: {
    sm: { $value: '6px', $type: 'dimension' },
    md: { $value: '10px', $type: 'dimension' },
    lg: { $value: '16px', $type: 'dimension' },
    full: { $value: '9999px', $type: 'dimension' },
  },
  elevation: {
    sm: { $value: '0 1px 2px 0 rgba(15, 23, 42, 0.06)', $type: 'shadow' },
    md: { $value: '0 4px 12px -2px rgba(15, 23, 42, 0.10)', $type: 'shadow' },
    lg: { $value: '0 12px 32px -4px rgba(15, 23, 42, 0.16)', $type: 'shadow' },
  },
  density: {
    compactRowHeight: { $value: '32px', $type: 'dimension' },
    comfortableRowHeight: { $value: '44px', $type: 'dimension' },
    touchRowHeight: { $value: '56px', $type: 'dimension' },
    compactControlHeight: { $value: '32px', $type: 'dimension' },
    comfortableControlHeight: { $value: '40px', $type: 'dimension' },
    touchControlHeight: { $value: '48px', $type: 'dimension' },
  },
  touch: {
    minTarget: {
      $value: '48px',
      $type: 'dimension',
      $description: 'Minimum interactive target size (48px / 48dp) for mobile touch surfaces.',
    },
  },
} as const satisfies W3cTokenGroup;

export const KINETIK_DARK_THEME_OVERRIDES = {
  color: {
    surface: {
      canvas: { $value: '#020617', $type: 'color' },
      elevated: { $value: '#0F172A', $type: 'color' },
      subtle: { $value: '#1E293B', $type: 'color' },
      inverse: { $value: '#F8FAFC', $type: 'color' },
    },
    text: {
      primary: { $value: '#F8FAFC', $type: 'color' },
      secondary: { $value: '#CBD5E1', $type: 'color' },
      muted: { $value: '#94A3B8', $type: 'color' },
      inverse: { $value: '#0F172A', $type: 'color' },
    },
    border: {
      subtle: { $value: '#1E293B', $type: 'color' },
      default: { $value: '#334155', $type: 'color' },
      strong: { $value: '#475569', $type: 'color' },
    },
  },
} as const satisfies W3cTokenGroup;

export const KINETIK_TARGET_PRESETS: Readonly<Record<KinetikUiTarget, TargetTokenPreset>> = {
  web: {
    target: 'web',
    accentHex: BRAND_PALETTE.web,
    brandForegroundHex: '#0F172A',
    density: 'comfortable',
    controlMinHeight: '40px',
    rowHeight: '44px',
    containerPadding: '24px',
  },
  desktop: {
    target: 'desktop',
    accentHex: BRAND_PALETTE.desktop,
    brandForegroundHex: '#F8FAFC',
    density: 'compact',
    controlMinHeight: '32px',
    rowHeight: '32px',
    containerPadding: '16px',
  },
  mobile: {
    target: 'mobile',
    accentHex: BRAND_PALETTE.mobile,
    brandForegroundHex: '#0F172A',
    density: 'touch',
    controlMinHeight: '48px',
    rowHeight: '56px',
    containerPadding: '16px',
  },
};

function parseHexRgb(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, '');
  const normalized =
    cleaned.length === 3
      ? `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    throw new Error(`Invalid hex color "${hex}". Expected #RGB or #RRGGBB.`);
  }
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return [r, g, b];
}

function srgbChannelToLinear(channel8Bit: number): number {
  const srgb = channel8Bit / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function computeRelativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/**
 * Computes the WCAG 2.1 contrast ratio (`1` to `21`) between two hex colors.
 */
export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const fgLum = computeRelativeLuminance(fgHex);
  const bgLum = computeRelativeLuminance(bgHex);
  const lighter = Math.max(fgLum, bgLum);
  const darker = Math.min(fgLum, bgLum);
  return (lighter + 0.05) / (darker + 0.05);
}

function isW3cToken(value: unknown): value is W3cToken {
  return typeof value === 'object' && value !== null && '$value' in value && '$type' in value;
}

/** Converts a dot-delimited token path (e.g. `color.brand.web`) to a CSS custom property name. */
export function tokenPathToCssVar(path: string): string {
  const kebab = path
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/\./g, '-')
    .toLowerCase();
  return `--kinetik-${kebab}`;
}

export function flattenTokens(group: W3cTokenGroup = KINETIK_W3C_TOKENS, prefix = ''): FlatToken[] {
  const results: FlatToken[] = [];
  for (const [key, entry] of Object.entries(group)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isW3cToken(entry)) {
      results.push({
        path,
        cssVar: tokenPathToCssVar(path),
        value: entry.$value,
        type: entry.$type,
        ...(entry.$description ? { description: entry.$description } : {}),
      });
    } else {
      results.push(...flattenTokens(entry, path));
    }
  }
  return results;
}

const ALL_FLAT_TOKENS = flattenTokens(KINETIK_W3C_TOKENS);

export const TOKEN_MAP: Readonly<Record<string, FlatToken>> = Object.fromEntries(
  ALL_FLAT_TOKENS.map((token) => [token.path, token]),
);

export function listTokenPaths(): string[] {
  return ALL_FLAT_TOKENS.map((token) => token.path);
}

export function isValidTokenPath(path: string): boolean {
  return Object.hasOwn(TOKEN_MAP, path);
}

export function resolveToken(path: string): FlatToken | undefined {
  return Object.hasOwn(TOKEN_MAP, path) ? TOKEN_MAP[path] : undefined;
}

/** Plain nested token value lookup for TypeScript/React consumers. */
export const KINETIK_TOKENS = {
  color: {
    brand: {
      primary: KINETIK_W3C_TOKENS.color.brand.primary.$value,
      foreground: KINETIK_W3C_TOKENS.color.brand.foreground.$value,
      web: KINETIK_W3C_TOKENS.color.brand.web.$value,
      desktop: KINETIK_W3C_TOKENS.color.brand.desktop.$value,
      mobile: KINETIK_W3C_TOKENS.color.brand.mobile.$value,
      agent: KINETIK_W3C_TOKENS.color.brand.agent.$value,
    },
    surface: {
      canvas: KINETIK_W3C_TOKENS.color.surface.canvas.$value,
      elevated: KINETIK_W3C_TOKENS.color.surface.elevated.$value,
      subtle: KINETIK_W3C_TOKENS.color.surface.subtle.$value,
      inverse: KINETIK_W3C_TOKENS.color.surface.inverse.$value,
    },
    text: {
      primary: KINETIK_W3C_TOKENS.color.text.primary.$value,
      secondary: KINETIK_W3C_TOKENS.color.text.secondary.$value,
      muted: KINETIK_W3C_TOKENS.color.text.muted.$value,
      inverse: KINETIK_W3C_TOKENS.color.text.inverse.$value,
    },
    border: {
      subtle: KINETIK_W3C_TOKENS.color.border.subtle.$value,
      default: KINETIK_W3C_TOKENS.color.border.default.$value,
      strong: KINETIK_W3C_TOKENS.color.border.strong.$value,
    },
    status: {
      success: KINETIK_W3C_TOKENS.color.status.success.$value,
      warning: KINETIK_W3C_TOKENS.color.status.warning.$value,
      error: KINETIK_W3C_TOKENS.color.status.error.$value,
      errorForeground: KINETIK_W3C_TOKENS.color.status.errorForeground.$value,
      info: KINETIK_W3C_TOKENS.color.status.info.$value,
    },
  },
  spacing: {
    xs: KINETIK_W3C_TOKENS.spacing.xs.$value,
    sm: KINETIK_W3C_TOKENS.spacing.sm.$value,
    md: KINETIK_W3C_TOKENS.spacing.md.$value,
    lg: KINETIK_W3C_TOKENS.spacing.lg.$value,
    xl: KINETIK_W3C_TOKENS.spacing.xl.$value,
    '2xl': KINETIK_W3C_TOKENS.spacing['2xl'].$value,
  },
  typography: {
    fontSans: KINETIK_W3C_TOKENS.typography.fontSans.$value,
    fontMono: KINETIK_W3C_TOKENS.typography.fontMono.$value,
    headingSm: KINETIK_W3C_TOKENS.typography.headingSm.$value,
    headingMd: KINETIK_W3C_TOKENS.typography.headingMd.$value,
    headingLg: KINETIK_W3C_TOKENS.typography.headingLg.$value,
    bodySm: KINETIK_W3C_TOKENS.typography.bodySm.$value,
    bodyMd: KINETIK_W3C_TOKENS.typography.bodyMd.$value,
  },
  radius: {
    sm: KINETIK_W3C_TOKENS.radius.sm.$value,
    md: KINETIK_W3C_TOKENS.radius.md.$value,
    lg: KINETIK_W3C_TOKENS.radius.lg.$value,
    full: KINETIK_W3C_TOKENS.radius.full.$value,
  },
  elevation: {
    sm: KINETIK_W3C_TOKENS.elevation.sm.$value,
    md: KINETIK_W3C_TOKENS.elevation.md.$value,
    lg: KINETIK_W3C_TOKENS.elevation.lg.$value,
  },
  density: {
    compactRowHeight: KINETIK_W3C_TOKENS.density.compactRowHeight.$value,
    comfortableRowHeight: KINETIK_W3C_TOKENS.density.comfortableRowHeight.$value,
    touchRowHeight: KINETIK_W3C_TOKENS.density.touchRowHeight.$value,
    compactControlHeight: KINETIK_W3C_TOKENS.density.compactControlHeight.$value,
    comfortableControlHeight: KINETIK_W3C_TOKENS.density.comfortableControlHeight.$value,
    touchControlHeight: KINETIK_W3C_TOKENS.density.touchControlHeight.$value,
  },
  touch: {
    minTarget: KINETIK_W3C_TOKENS.touch.minTarget.$value,
  },
} as const;
