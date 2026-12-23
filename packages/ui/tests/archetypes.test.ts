import { describe, expect, it } from 'vitest';
import {
  KinetikArchetypeError,
  LAYOUT_ARCHETYPE_RULES,
  MOBILE_MIN_TOUCH_TARGET_PX,
  REFERENCE_SCREEN_ARCHETYPES,
  safeValidateScreenArchetype,
  validateScreenArchetype,
} from '../src/archetypes';

describe('@maetek/kinetik-ui/archetypes', () => {
  it('accepts all canonical Kinetik reference screen archetypes', () => {
    for (const [name, definition] of Object.entries(REFERENCE_SCREEN_ARCHETYPES)) {
      const result = safeValidateScreenArchetype(definition);
      expect(result.valid, `${name} should be valid`).toBe(true);
      if (result.valid) {
        expect(result.data.id).toBe(definition.id);
        expect(result.preset.target).toBe(definition.target);
      }

      const validated = validateScreenArchetype(definition);
      expect(validated.data.target).toBe(definition.target);
    }
  });

  it('rejects disallowed mobile navigation patterns on desktop', () => {
    const result = safeValidateScreenArchetype({
      id: 'bad-desktop',
      title: 'Invalid Desktop Screen',
      target: 'desktop',
      patterns: ['split_pane', 'bottom_sheet_primary_nav', 'floating_action_button'],
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.map((i) => i.code)).toEqual([
        'DISALLOWED_PATTERN',
        'DISALLOWED_PATTERN',
      ]);
      expect(result.issues.map((i) => i.path)).toEqual(['patterns.1', 'patterns.2']);
    }
    expect(LAYOUT_ARCHETYPE_RULES.desktop.disallowedPatterns).toContain('bottom_sheet_primary_nav');
  });

  it('rejects desktop-heavy patterns and undersized touch targets on mobile', () => {
    const result = safeValidateScreenArchetype({
      id: 'bad-mobile',
      title: 'Invalid Mobile Screen',
      target: 'mobile',
      patterns: ['persistent_filter_panel', 'hover_only_controls', 'multi_sort_grid'],
      minTouchTargetPx: 36,
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'DISALLOWED_PATTERN', path: 'patterns.0' }),
          expect.objectContaining({ code: 'DISALLOWED_PATTERN', path: 'patterns.1' }),
          expect.objectContaining({ code: 'DISALLOWED_PATTERN', path: 'patterns.2' }),
          expect.objectContaining({
            code: 'TOUCH_TARGET_TOO_SMALL',
            path: 'minTouchTargetPx',
          }),
        ]),
      );
    }
    expect(MOBILE_MIN_TOUCH_TARGET_PX).toBe(48);
  });

  it('rejects native-only patterns and missing web fallbacks on web', () => {
    const result = safeValidateScreenArchetype({
      id: 'bad-web',
      title: 'Invalid Web Screen',
      target: 'web',
      patterns: ['os_window_chrome', 'native_plugin_without_fallback'],
      requiresNativePlugin: true,
      hasWebFallback: false,
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.map((i) => i.code)).toEqual([
        'DISALLOWED_PATTERN',
        'DISALLOWED_PATTERN',
        'MISSING_WEB_FALLBACK',
      ]);
    }
  });

  it('validates tokenPaths against @maetek/kinetik-tokens', () => {
    const valid = safeValidateScreenArchetype({
      id: 'tokens-ok',
      title: 'Tokens Valid',
      target: 'mobile',
      patterns: ['bottom_sheet'],
      tokenPaths: ['color.brand.mobile', 'touch.minTarget'],
    });
    expect(valid.valid).toBe(true);

    const invalid = safeValidateScreenArchetype({
      id: 'tokens-bad',
      title: 'Tokens Invalid',
      target: 'web',
      patterns: ['responsive_breakpoints'],
      tokenPaths: ['color.brand.web', 'color.brand.neon'],
    });
    expect(invalid.valid).toBe(false);
    if (!invalid.valid) {
      expect(invalid.issues).toEqual([
        expect.objectContaining({
          code: 'INVALID_TOKEN_PATH',
          path: 'tokenPaths.1',
        }),
      ]);
    }
  });

  it('throws KinetikArchetypeError with structured issues from validateScreenArchetype', () => {
    expect(() =>
      validateScreenArchetype({
        id: '',
        title: 'Missing ID',
        target: 'desktop',
      }),
    ).toThrowError(KinetikArchetypeError);

    try {
      validateScreenArchetype({
        id: 'throws-desktop',
        title: 'Bad Desktop',
        target: 'desktop',
        patterns: ['floating_action_button'],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(KinetikArchetypeError);
      expect((error as KinetikArchetypeError).issues).toHaveLength(1);
      expect((error as KinetikArchetypeError).issues[0]?.code).toBe('DISALLOWED_PATTERN');
    }
  });
});
