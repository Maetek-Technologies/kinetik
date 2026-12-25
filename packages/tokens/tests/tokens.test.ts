import { describe, expect, it } from 'vitest';
import {
  BRAND_PALETTE,
  BRAND_SUBMARKS,
  KINETIK_TARGET_PRESETS,
  KINETIK_TOKENS,
  KINETIK_W3C_TOKENS,
  computeContrastRatio,
  emitComposeTokens,
  emitCssVariables,
  emitSwiftUiTokens,
  emitW3cTokensJson,
  flattenTokens,
  isValidTokenPath,
  listTokenPaths,
  renderAnsiBadge,
  renderBrandMarkSvg,
  resolveToken,
  tokenPathToCssVar,
} from '../src';

describe('@maetek/kinetik-tokens', () => {
  it('defines canonical brand palette and W3C token values', () => {
    expect(BRAND_PALETTE).toEqual({
      primary: '#0052FF',
      web: '#00C6FF',
      desktop: '#0052FF',
      mobile: '#FF5500',
      agent: '#7B2CBF',
    });
    expect(Object.keys(BRAND_SUBMARKS)).toEqual(['web', 'desktop', 'mobile', 'agent']);
    expect(KINETIK_TOKENS.touch.minTarget).toBe('48px');

    const flat = flattenTokens(KINETIK_W3C_TOKENS);
    expect(flat.length).toBeGreaterThan(25);
    for (const token of flat) {
      expect(token.value).toBeDefined();
      expect(token.type.length).toBeGreaterThan(0);
      expect(token.cssVar.startsWith('--kinetik-')).toBe(true);
    }
  });

  it('resolves token paths and maps them to CSS custom properties', () => {
    expect(tokenPathToCssVar('color.brand.web')).toBe('--kinetik-color-brand-web');
    expect(tokenPathToCssVar('touch.minTarget')).toBe('--kinetik-touch-min-target');
    expect(isValidTokenPath('color.brand.agent')).toBe(true);
    expect(isValidTokenPath('color.doesNotExist')).toBe(false);
    expect(resolveToken('color.brand.mobile')).toEqual({
      path: 'color.brand.mobile',
      cssVar: '--kinetik-color-brand-mobile',
      value: '#FF5500',
      type: 'color',
      description: 'Kinetik Mobile sub-mark accent.',
    });
    expect(listTokenPaths()).toContain('spacing.md');
  });

  it('emits CSS custom properties for root, dark theme, and all UI targets', () => {
    const css = emitCssVariables();
    expect(css).toContain(':root {');
    expect(css).toContain('--kinetik-color-brand-web: #00C6FF;');
    expect(css).toContain('--kinetik-touch-min-target: 48px;');
    expect(css).toContain('[data-kinetik-theme="dark"] {');
    expect(css).toContain('--kinetik-color-surface-canvas: #020617;');
    expect(css).toContain('[data-kinetik-target="web"]:not([data-kinetik-component])');
    expect(css).toContain('[data-kinetik-target="desktop"]:not([data-kinetik-component])');
    expect(css).toContain('[data-kinetik-target="mobile"]:not([data-kinetik-component])');
    expect(css).not.toMatch(/\[data-kinetik-target="(?:web|desktop|mobile)"\]\s*\{/);
    expect(css).toContain('--kinetik-control-min-height: 48px;');

    const rootOnly = emitCssVariables({ includeDarkTheme: false, includeTargets: false });
    expect(rootOnly).toContain('--kinetik-color-brand-primary: #0052FF;');
    expect(rootOnly).toContain('--kinetik-color-brand-foreground: #F8FAFC;');
    expect(
      computeContrastRatio(
        KINETIK_TOKENS.color.brand.foreground,
        KINETIK_TOKENS.color.brand.primary,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(rootOnly).not.toContain('[data-kinetik-theme="dark"]');
    expect(rootOnly).not.toContain('[data-kinetik-target="mobile"]');
  });

  it('emits deterministic W3C JSON, SwiftUI, and Jetpack Compose outputs', () => {
    const json = emitW3cTokensJson();
    expect(json.endsWith('\n')).toBe(true);
    expect(JSON.parse(json).color.brand.agent.$value).toBe('#7B2CBF');

    const swift = emitSwiftUiTokens();
    expect(swift).toContain('public enum KinetikTokens');
    expect(swift).toContain('public static let colorBrandWeb = Color(hex: 0x00C6FF)');
    expect(swift).toContain('public static let touchMinTarget: CGFloat = 48');

    const compose = emitComposeTokens();
    expect(compose).toContain('object KinetikTokens');
    expect(compose).toContain('val colorBrandWeb = Color(0xFF00C6FF)');
    expect(compose).toContain('val touchMinTarget = 48.dp');
  });

  it('renders scalable brand SVG marks and ANSI terminal badges', () => {
    const master = renderBrandMarkSvg();
    expect(master).toContain('<circle cx="14" cy="16" r="3" fill="#7B2CBF"/>');
    expect(master).toContain('stroke="#0052FF"');

    const favicon = renderBrandMarkSvg({ target: 'web', size: 16 });
    expect(favicon).toContain('width="16" height="16"');
    expect(favicon).toContain('stroke-width="4"');
    expect(favicon).toContain('stroke="#00C6FF"');

    const mono = renderBrandMarkSvg({ target: 'mobile', monochrome: true, compact: true });
    expect(mono).toContain('stroke="currentColor"');
    expect(mono).toContain('fill="currentColor"');

    const ansi = renderAnsiBadge('agent', 'Kinetik CLI');
    expect(ansi).toContain('38;2;123;44;191m■');
    expect(ansi).toContain('Kinetik CLI');
    expect(renderAnsiBadge('desktop', 'Build', { color: false })).toBe('[kinetik:desktop] Build');
  });

  it('guarantees WCAG AA >= 4.5:1 contrast ratio between accentHex and brandForegroundHex for web, desktop, and mobile', () => {
    expect(computeContrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 2);
    expect(computeContrastRatio('#000', '#fff')).toBeCloseTo(21, 2);
    expect(computeContrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    expect(() => computeContrastRatio('not-a-hex', '#FFFFFF')).toThrow(/Invalid hex color/);

    expect(KINETIK_TARGET_PRESETS.web.brandForegroundHex).toBe('#0F172A');
    expect(KINETIK_TARGET_PRESETS.desktop.brandForegroundHex).toBe('#F8FAFC');
    expect(KINETIK_TARGET_PRESETS.mobile.brandForegroundHex).toBe('#0F172A');

    for (const target of ['web', 'desktop', 'mobile'] as const) {
      const preset = KINETIK_TARGET_PRESETS[target];
      const ratio = computeContrastRatio(preset.brandForegroundHex, preset.accentHex);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    expect(
      computeContrastRatio(
        KINETIK_TOKENS.color.status.errorForeground,
        KINETIK_TOKENS.color.status.error,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const css = emitCssVariables();
    expect(css).toContain('--kinetik-color-brand-foreground: #0F172A;');
    expect(css).toContain('--kinetik-color-brand-foreground: #F8FAFC;');
  });
});
