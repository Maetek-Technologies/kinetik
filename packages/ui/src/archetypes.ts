import {
  KINETIK_TARGET_PRESETS,
  type KinetikUiTarget,
  type TargetTokenPreset,
  isValidTokenPath,
} from '@maetek/kinetik-tokens';
import { z } from 'zod';

/** Supported UI deployment targets for Kinetik layout archetype validation. */
export const KinetikUiTargetSchema = z.enum(['web', 'desktop', 'mobile']);

/** Canonical structural UI patterns referenced by screen definitions and agent blueprints. */
export const ScreenPatternSchema = z.enum([
  // Desktop patterns
  'split_pane',
  'collapsible_sidebar',
  'persistent_filter_panel',
  'keyboard_shortcuts',
  'data_export',
  'multi_sort_grid',
  'os_window_chrome',
  // Mobile patterns
  'bottom_sheet',
  'bottom_sheet_primary_nav',
  'swipe_actions',
  'biometric_auth',
  'offline_status_banner',
  'floating_action_button',
  // Web patterns
  'progressive_disclosure',
  'responsive_breakpoints',
  'seo_headings',
  'public_onboarding',
  // Anti-patterns / capability flags
  'hover_only_controls',
  'native_plugin_without_fallback',
]);

export type ScreenPattern = z.infer<typeof ScreenPatternSchema>;

/** Minimum interactive touch target size (px / dp) enforced on mobile screens. */
export const MOBILE_MIN_TOUCH_TARGET_PX = 48;

export const ScreenArchetypeDefinitionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  target: KinetikUiTargetSchema,
  patterns: z.array(ScreenPatternSchema).default([]),
  minTouchTargetPx: z.number().int().positive().optional(),
  hasWebFallback: z.boolean().optional(),
  requiresNativePlugin: z.boolean().optional(),
  components: z.array(z.string().min(1)).optional(),
  tokenPaths: z.array(z.string().min(1)).optional(),
});

export type ScreenArchetypeDefinition = z.infer<typeof ScreenArchetypeDefinitionSchema>;

export interface LayoutArchetypeRule {
  target: KinetikUiTarget;
  disallowedPatterns: readonly ScreenPattern[];
  recommendedPatterns: readonly ScreenPattern[];
  minTouchTargetPx?: number;
  requireWebFallbackForNative?: boolean;
}

/** Platform-specific blueprint rules preventing cross-platform UI hallucinations. */
export const LAYOUT_ARCHETYPE_RULES: Readonly<Record<KinetikUiTarget, LayoutArchetypeRule>> = {
  desktop: {
    target: 'desktop',
    disallowedPatterns: ['bottom_sheet_primary_nav', 'floating_action_button'],
    recommendedPatterns: [
      'split_pane',
      'collapsible_sidebar',
      'persistent_filter_panel',
      'keyboard_shortcuts',
      'data_export',
      'multi_sort_grid',
    ],
  },
  mobile: {
    target: 'mobile',
    disallowedPatterns: [
      'persistent_filter_panel',
      'hover_only_controls',
      'multi_sort_grid',
      'os_window_chrome',
    ],
    recommendedPatterns: [
      'bottom_sheet',
      'swipe_actions',
      'biometric_auth',
      'offline_status_banner',
      'floating_action_button',
    ],
    minTouchTargetPx: MOBILE_MIN_TOUCH_TARGET_PX,
  },
  web: {
    target: 'web',
    disallowedPatterns: ['os_window_chrome', 'native_plugin_without_fallback'],
    recommendedPatterns: [
      'progressive_disclosure',
      'responsive_breakpoints',
      'seo_headings',
      'public_onboarding',
    ],
    requireWebFallbackForNative: true,
  },
};

export type ArchetypeViolationCode =
  | 'SCHEMA_INVALID'
  | 'DISALLOWED_PATTERN'
  | 'TOUCH_TARGET_TOO_SMALL'
  | 'MISSING_WEB_FALLBACK'
  | 'INVALID_TOKEN_PATH';

export interface ArchetypeViolation {
  code: ArchetypeViolationCode;
  path: string;
  message: string;
  target?: KinetikUiTarget;
}

export type ArchetypeValidationResult =
  | {
      valid: true;
      data: ScreenArchetypeDefinition;
      preset: TargetTokenPreset;
      issues: [];
    }
  | {
      valid: false;
      issues: ArchetypeViolation[];
    };

export class KinetikArchetypeError extends Error {
  readonly issues: readonly ArchetypeViolation[];

  constructor(issues: readonly ArchetypeViolation[], message?: string) {
    const summary =
      message ??
      `Invalid Kinetik screen archetype (${issues.length} issue${issues.length === 1 ? '' : 's'}): ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`;
    super(summary);
    this.name = 'KinetikArchetypeError';
    this.issues = issues;
  }
}

/**
 * Validates a screen definition against both its structural Zod schema and
 * target-specific Kinetik layout archetype constraints.
 */
export function safeValidateScreenArchetype(input: unknown): ArchetypeValidationResult {
  const parsed = ScreenArchetypeDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => ({
        code: 'SCHEMA_INVALID' as const,
        path: issue.path.length > 0 ? issue.path.join('.') : '$',
        message: issue.message,
      })),
    };
  }

  const data = parsed.data;
  const rule = LAYOUT_ARCHETYPE_RULES[data.target];
  const issues: ArchetypeViolation[] = [];

  for (const [index, pattern] of data.patterns.entries()) {
    if (rule.disallowedPatterns.includes(pattern)) {
      issues.push({
        code: 'DISALLOWED_PATTERN',
        path: `patterns.${index}`,
        message: `Pattern "${pattern}" is disallowed on target "${data.target}".`,
        target: data.target,
      });
    }
  }

  if (
    data.target === 'mobile' &&
    data.minTouchTargetPx !== undefined &&
    data.minTouchTargetPx < MOBILE_MIN_TOUCH_TARGET_PX
  ) {
    issues.push({
      code: 'TOUCH_TARGET_TOO_SMALL',
      path: 'minTouchTargetPx',
      message: `Mobile touch target must be at least ${MOBILE_MIN_TOUCH_TARGET_PX}px (received ${data.minTouchTargetPx}px).`,
      target: data.target,
    });
  }

  if (data.target === 'web' && data.requiresNativePlugin === true && data.hasWebFallback !== true) {
    issues.push({
      code: 'MISSING_WEB_FALLBACK',
      path: 'hasWebFallback',
      message: 'Web screens that reference native plugins must set hasWebFallback: true.',
      target: data.target,
    });
  }

  for (const [index, tokenPath] of (data.tokenPaths ?? []).entries()) {
    if (!isValidTokenPath(tokenPath)) {
      issues.push({
        code: 'INVALID_TOKEN_PATH',
        path: `tokenPaths.${index}`,
        message: `Unknown @maetek/kinetik-tokens path "${tokenPath}".`,
        target: data.target,
      });
    }
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    data,
    preset: KINETIK_TARGET_PRESETS[data.target],
    issues: [],
  };
}

/**
 * Validates a screen archetype definition, throwing `KinetikArchetypeError`
 * if any schema or target constraint fails.
 */
export function validateScreenArchetype(input: unknown): {
  data: ScreenArchetypeDefinition;
  preset: TargetTokenPreset;
} {
  const result = safeValidateScreenArchetype(input);
  if (!result.valid) {
    throw new KinetikArchetypeError(result.issues);
  }
  return { data: result.data, preset: result.preset };
}

/** Canonical reference screen archetypes mapped to the Kinetik monorepo applications. */
export const REFERENCE_SCREEN_ARCHETYPES = {
  studioDesktop: {
    id: 'studio-desktop',
    title: 'Kinetik Studio Configuration Workbench',
    target: 'desktop',
    patterns: [
      'split_pane',
      'collapsible_sidebar',
      'persistent_filter_panel',
      'keyboard_shortcuts',
      'data_export',
      'multi_sort_grid',
    ],
    components: ['Kinetik.Page', 'Kinetik.DataGrid', 'Kinetik.Action', 'Kinetik.Sheet'],
    tokenPaths: [
      'color.brand.desktop',
      'color.surface.canvas',
      'density.compactRowHeight',
      'density.compactControlHeight',
    ],
  },
  customerMobile: {
    id: 'customer-mobile',
    title: 'Kinetik Customer Ride Booking',
    target: 'mobile',
    patterns: [
      'bottom_sheet',
      'swipe_actions',
      'biometric_auth',
      'offline_status_banner',
      'floating_action_button',
    ],
    minTouchTargetPx: 48,
    requiresNativePlugin: true,
    hasWebFallback: true,
    components: ['Kinetik.Page', 'Kinetik.Sheet', 'Kinetik.Action', 'Kinetik.StatusBanner'],
    tokenPaths: [
      'color.brand.mobile',
      'touch.minTarget',
      'density.touchRowHeight',
      'density.touchControlHeight',
    ],
  },
  operatorMobile: {
    id: 'operator-mobile',
    title: 'Kinetik Operator Dispatch Queue',
    target: 'mobile',
    patterns: ['bottom_sheet', 'swipe_actions', 'offline_status_banner', 'floating_action_button'],
    minTouchTargetPx: 48,
    requiresNativePlugin: true,
    hasWebFallback: true,
    components: ['Kinetik.Page', 'Kinetik.DataGrid', 'Kinetik.StatusBanner', 'Kinetik.Action'],
    tokenPaths: ['color.brand.mobile', 'color.status.warning', 'touch.minTarget'],
  },
  webStorefront: {
    id: 'web-storefront',
    title: 'Kinetik Web Storefront & Docs',
    target: 'web',
    patterns: [
      'progressive_disclosure',
      'responsive_breakpoints',
      'seo_headings',
      'public_onboarding',
    ],
    hasWebFallback: true,
    components: ['Kinetik.Page', 'Kinetik.DataGrid', 'Kinetik.Action', 'Kinetik.StatusBanner'],
    tokenPaths: [
      'color.brand.web',
      'color.surface.elevated',
      'density.comfortableRowHeight',
      'density.comfortableControlHeight',
    ],
  },
} as const satisfies Record<string, ScreenArchetypeDefinition>;
