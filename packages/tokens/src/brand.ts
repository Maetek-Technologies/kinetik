export const KINETIK_TARGETS = ['web', 'desktop', 'mobile', 'agent'] as const;

export type KinetikTarget = (typeof KINETIK_TARGETS)[number];

export type KinetikUiTarget = Exclude<KinetikTarget, 'agent'>;

export const BRAND_PALETTE = {
  primary: '#0052FF',
  web: '#00C6FF',
  desktop: '#0052FF',
  mobile: '#FF5500',
  agent: '#7B2CBF',
} as const;

export interface BrandSubmark {
  id: KinetikTarget;
  name: string;
  hex: string;
  role: string;
  summary: string;
}

export const BRAND_SUBMARKS: Readonly<Record<KinetikTarget, BrandSubmark>> = {
  web: {
    id: 'web',
    name: 'Kinetik Web',
    hex: BRAND_PALETTE.web,
    role: 'Browser SPAs, responsive dashboards & SEO portals',
    summary: 'Progressive disclosure, flexible grid breakpoints, and fast onboarding.',
  },
  desktop: {
    id: 'desktop',
    name: 'Kinetik Desktop',
    hex: BRAND_PALETTE.desktop,
    role: 'Native administrative apps & high-density data views',
    summary: 'Multi-pane split layouts, keyboard shortcuts, and persistent filters.',
  },
  mobile: {
    id: 'mobile',
    name: 'Kinetik Mobile',
    hex: BRAND_PALETTE.mobile,
    role: 'Touch-first native client & operator experiences',
    summary: 'Bottom-sheet drawers, 48px+ touch targets, and offline-first banners.',
  },
  agent: {
    id: 'agent',
    name: 'Kinetik Agent',
    hex: BRAND_PALETTE.agent,
    role: 'Orchestration engine, CLI tooling & MCP server',
    summary: 'Structured schemas, deterministic validators, and autonomous codegen.',
  },
};

export interface BrandMarkSvgOptions {
  /** Target accent mark or `'master'` for the core connector-node emblem. Default: `'master'`. */
  target?: KinetikTarget | 'master';
  /** Width and height in pixels. Default: `32`. */
  size?: number;
  /** Renders in `currentColor` for favicons, templates, and single-color prints. Default: `false`. */
  monochrome?: boolean;
  /** Uses heavier strokes optimized for 16×16 favicons and terminal-sized badges. Auto-enabled when `size <= 20`. */
  compact?: boolean;
  /** Accessible SVG `<title>` label. */
  title?: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '');
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return [r, g, b];
}

/**
 * Generates the canonical geometric Kinetik "K" brand mark with an agent-driven connector node
 * at its pivot point (`cx="14" cy="16"`).
 */
export function renderBrandMarkSvg(options: BrandMarkSvgOptions = {}): string {
  const target = options.target ?? 'master';
  const size = options.size ?? 32;
  const monochrome = options.monochrome ?? false;
  const compact = options.compact ?? size <= 20;

  const accent = monochrome
    ? 'currentColor'
    : target === 'master'
      ? BRAND_PALETTE.primary
      : BRAND_PALETTE[target];
  const nodeFill = monochrome
    ? 'currentColor'
    : target === 'master'
      ? BRAND_PALETTE.agent
      : BRAND_PALETTE[target];

  const strokeWidth = compact ? 4 : 3;
  const nodeRadius = compact ? 3.5 : 3;
  const title = options.title ?? (target === 'master' ? 'Kinetik' : BRAND_SUBMARKS[target].name);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" role="img" aria-label="${escapeXml(title)}">`,
    `<title>${escapeXml(title)}</title>`,
    `<path d="M8 6V26M14 16L24 6M14 16L24 26" stroke="${accent}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<circle cx="14" cy="16" r="${nodeRadius}" fill="${nodeFill}"/>`,
    '</svg>',
  ].join('');
}

export interface AnsiBadgeOptions {
  /** Set `false` to emit plain text without ANSI escape codes. Default: `true`. */
  color?: boolean;
}

/** Renders a compact CLI / terminal badge for a Kinetik target platform. */
export function renderAnsiBadge(
  target: KinetikTarget,
  label?: string,
  options: AnsiBadgeOptions = {},
): string {
  const submark = BRAND_SUBMARKS[target];
  const useColor = options.color ?? true;
  const text = label ?? submark.name;

  if (!useColor) {
    return `[kinetik:${target}] ${text}`;
  }

  const [r, g, b] = hexToRgb(submark.hex);
  return `\x1b[38;2;${r};${g};${b}m■\x1b[0m ${text}`;
}
