import type {
  CheckoutOrchestratorProps,
  DynamicProductConfiguratorProps,
  KinetikActionProps,
  KinetikDataGridProps,
  KinetikPageProps,
  KinetikSheetProps,
  KinetikStatusBannerProps,
  KinetikTargetProviderProps,
  QuoteReceiptCardProps,
} from '@maetek/kinetik-ui';

export interface ComponentTaxonomyEntry {
  name: string;
  importPath: string;
  category: 'provider' | 'adaptive_primitive' | 'commerce_component';
  description: string;
  keyProps: readonly string[];
  adaptations?: {
    web: string;
    desktop: string;
    mobile: string;
  };
}

/**
 * Compile-time guard ensuring every listed prop exists on the real component's Props type.
 * Uses type-only imports so `@maetek/kinetik-cli` never loads React at runtime.
 */
function defineTaxonomyEntry<Props>(
  entry: Omit<ComponentTaxonomyEntry, 'keyProps'> & {
    keyProps: readonly (keyof Props & string)[];
  },
): ComponentTaxonomyEntry {
  return entry;
}

/** Machine-readable component taxonomy for `@maetek/kinetik-ui` exposed via `kinetik mcp`. */
export const KINETIK_UI_TAXONOMY: readonly ComponentTaxonomyEntry[] = [
  defineTaxonomyEntry<KinetikTargetProviderProps>({
    name: 'KinetikTargetProvider',
    importPath: '@maetek/kinetik-ui',
    category: 'provider',
    description:
      'Resolves active target (`web` | `desktop` | `mobile`) and theme (`light` | `dark`) and injects preset CSS custom properties.',
    keyProps: ['target', 'theme', 'className', 'style', 'children'],
  }),
  defineTaxonomyEntry<KinetikPageProps>({
    name: 'Kinetik.Page',
    importPath: '@maetek/kinetik-ui',
    category: 'adaptive_primitive',
    description: 'Target-adaptive page layout shell.',
    keyProps: [
      'title',
      'subtitle',
      'sidebar',
      'defaultSidebarOpen',
      'headerActions',
      'footer',
      'bottomSheet',
      'target',
    ],
    adaptations: {
      web: 'Responsive container with semantic header, main, and footer landmarks.',
      desktop: 'Multi-pane split layout with collapsible sidebar toggle and toolbar header.',
      mobile:
        'Single-column touch stack with safe-area padding and bottom-sheet slot (no desktop sidebar).',
    },
  }),
  defineTaxonomyEntry<KinetikDataGridProps<unknown>>({
    name: 'Kinetik.DataGrid',
    importPath: '@maetek/kinetik-ui',
    category: 'adaptive_primitive',
    description: 'Target-adaptive collection viewer and table/list component.',
    keyProps: [
      'data',
      'columns',
      'getRowKey',
      'onRowSelect',
      'onExport',
      'swipeActions',
      'emptyMessage',
      'target',
    ],
    adaptations: {
      web: 'Responsive HTML table with single-column sorting and row selection.',
      desktop:
        'High-density table with Shift+click multi-sort, keyboard navigation, and Export button.',
      mobile: 'Stacked <ul> list with >= 48px touch targets and inline swipe action buttons.',
    },
  }),
  defineTaxonomyEntry<KinetikActionProps>({
    name: 'Kinetik.Action',
    importPath: '@maetek/kinetik-ui',
    category: 'adaptive_primitive',
    description: 'Target-adaptive primary, secondary, or danger action control.',
    keyProps: ['label', 'onClick', 'fab', 'shortcut', 'icon', 'variant', 'disabled', 'target'],
    adaptations: {
      web: 'Standard 40px button.',
      desktop: 'Compact 32px toolbar button with <kbd> shortcut hint.',
      mobile: '>= 48px touch CTA or rounded FAB pill when `fab={true}`.',
    },
  }),
  defineTaxonomyEntry<KinetikSheetProps>({
    name: 'Kinetik.Sheet',
    importPath: '@maetek/kinetik-ui',
    category: 'adaptive_primitive',
    description: 'Target-adaptive overlay and inspector container across web, desktop, and mobile.',
    keyProps: ['open', 'onClose', 'title', 'target', 'children'],
    adaptations: {
      web: 'Centered modal `<dialog open aria-modal="true">` with backdrop.',
      desktop: 'Non-modal docked inspector panel (`<aside role="region">`).',
      mobile:
        'Fixed bottom-sheet drawer (`<dialog open aria-modal="true">`) with safe-area padding and >= 48px close button.',
    },
  }),
  defineTaxonomyEntry<KinetikStatusBannerProps>({
    name: 'Kinetik.StatusBanner',
    importPath: '@maetek/kinetik-ui',
    category: 'adaptive_primitive',
    description: 'Target-adaptive status and offline queue notification bar.',
    keyProps: ['status', 'message', 'pendingQueueCount', 'actionLabel', 'onAction', 'target'],
    adaptations: {
      web: 'Toast notification bar.',
      desktop: 'Compact footer status strip.',
      mobile: 'Prominent offline banner displaying queued command count when > 0.',
    },
  }),
  defineTaxonomyEntry<DynamicProductConfiguratorProps>({
    name: 'DynamicProductConfigurator',
    importPath: '@maetek/kinetik-ui',
    category: 'commerce_component',
    description: 'Renders interactive controls from `Product.inputSchema` with core validation.',
    keyProps: [
      'product',
      'initialValues',
      'onChange',
      'onSubmit',
      'submitLabel',
      'disabled',
      'className',
    ],
  }),
  defineTaxonomyEntry<QuoteReceiptCardProps>({
    name: 'QuoteReceiptCard',
    importPath: '@maetek/kinetik-ui',
    category: 'commerce_component',
    description:
      'Displays itemized quote line items, modifiers, taxes, and eligibility rejections.',
    keyProps: ['breakdown', 'rejections', 'isLoading', 'locale', 'title', 'className'],
  }),
  defineTaxonomyEntry<CheckoutOrchestratorProps>({
    name: 'CheckoutOrchestrator',
    importPath: '@maetek/kinetik-ui',
    category: 'commerce_component',
    description: 'Drives multi-stage checkout workflows with SSE updates and step overrides.',
    keyProps: [
      'sessionId',
      'customStepComponents',
      'locale',
      'stream',
      'className',
      'onEvent',
      'onPaymentAction',
    ],
  }),
];
