import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { KinetikUiTarget } from '@maetek/kinetik-tokens';
import {
  type ScreenArchetypeDefinition,
  validateScreenArchetype,
} from '@maetek/kinetik-ui/archetypes';
import { KINETIK_CONFIG_FILENAME, loadKinetikConfig } from '../config';

export interface GenerateScreenOptions {
  cwd: string;
  name: string;
  targets?: readonly KinetikUiTarget[];
  outDir?: string;
  screensDir?: string;
  force?: boolean;
}

export interface GeneratedScreenFile {
  path: string;
  kind: 'shared_logic' | 'component' | 'archetype';
  target?: KinetikUiTarget;
}

export interface GenerateScreenResult {
  ok: true;
  command: 'generate.screen';
  screenId: string;
  componentName: string;
  targets: KinetikUiTarget[];
  files: GeneratedScreenFile[];
}

export interface GenerateScreenFailure {
  ok: false;
  command: 'generate.screen';
  error: {
    code: 'INVALID_SCREEN_NAME' | 'FILE_EXISTS';
    message: string;
    path?: string;
  };
}

function toKebabCase(value: string): string {
  return value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

function toPascalCase(kebab: string): string {
  return kebab
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function toTitle(kebab: string): string {
  return kebab
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function buildArchetypeForTarget(
  screenId: string,
  title: string,
  target: KinetikUiTarget,
): ScreenArchetypeDefinition {
  if (target === 'desktop') {
    return {
      id: `${screenId}-desktop`,
      title: `${title} (Desktop)`,
      target: 'desktop',
      patterns: [
        'split_pane',
        'collapsible_sidebar',
        'persistent_filter_panel',
        'keyboard_shortcuts',
        'data_export',
        'multi_sort_grid',
      ],
      components: [
        'Kinetik.Page',
        'Kinetik.DataGrid',
        'Kinetik.Action',
        'Kinetik.Sheet',
        'Kinetik.StatusBanner',
      ],
      tokenPaths: [
        'color.brand.desktop',
        'color.surface.canvas',
        'density.compactRowHeight',
        'density.compactControlHeight',
      ],
    };
  }

  if (target === 'mobile') {
    return {
      id: `${screenId}-mobile`,
      title: `${title} (Mobile)`,
      target: 'mobile',
      patterns: [
        'bottom_sheet',
        'swipe_actions',
        'offline_status_banner',
        'floating_action_button',
      ],
      minTouchTargetPx: 48,
      requiresNativePlugin: true,
      hasWebFallback: true,
      components: [
        'Kinetik.Page',
        'Kinetik.DataGrid',
        'Kinetik.Action',
        'Kinetik.Sheet',
        'Kinetik.StatusBanner',
      ],
      tokenPaths: [
        'color.brand.mobile',
        'touch.minTarget',
        'density.touchRowHeight',
        'density.touchControlHeight',
      ],
    };
  }

  return {
    id: `${screenId}-web`,
    title: `${title} (Web)`,
    target: 'web',
    patterns: ['progressive_disclosure', 'responsive_breakpoints', 'seo_headings'],
    hasWebFallback: true,
    components: [
      'Kinetik.Page',
      'Kinetik.DataGrid',
      'Kinetik.Action',
      'Kinetik.Sheet',
      'Kinetik.StatusBanner',
    ],
    tokenPaths: [
      'color.brand.web',
      'color.surface.elevated',
      'density.comfortableRowHeight',
      'density.comfortableControlHeight',
    ],
  };
}

function buildSharedLogicSource(componentName: string, title: string): string {
  return `export interface ${componentName}Record {
  id: string;
  label: string;
  status: 'active' | 'pending' | 'archived';
}

export interface ${componentName}Controller {
  title: string;
  records: ${componentName}Record[];
  selectRecord: (record: ${componentName}Record) => void;
  createRecord: () => void;
}

export function createDefault${componentName}Records(): ${componentName}Record[] {
  return [
    { id: 'rec_1', label: '${title} Item 1', status: 'active' },
    { id: 'rec_2', label: '${title} Item 2', status: 'pending' },
  ];
}
`;
}

function buildComponentSource(
  screenId: string,
  componentName: string,
  title: string,
  target: KinetikUiTarget,
): string {
  const columnsDef = `const COLUMNS = [
  { key: 'label', header: 'Name', sortable: true },
  { key: 'status', header: 'Status', sortable: true },
] as const;`;

  if (target === 'desktop') {
    return `import { Kinetik } from '@maetek/kinetik-ui';
import { useState } from 'react';
import { type ${componentName}Record, createDefault${componentName}Records } from '../shared/${screenId}.logic';

${columnsDef}

export function ${componentName}DesktopScreen() {
  const [records] = useState<${componentName}Record[]>(createDefault${componentName}Records);
  const [selected, setSelected] = useState<${componentName}Record | null>(null);

  return (
    <Kinetik.TargetProvider target="desktop">
      <Kinetik.Page
        title="${title}"
        sidebar={<aside>Filter Panel</aside>}
        headerActions={<Kinetik.Action label="New Record" shortcut="⌘K" onClick={() => {}} />}
        footer={<Kinetik.StatusBanner status="info" message="Ready" />}
      >
        <Kinetik.DataGrid
          data={records}
          columns={COLUMNS}
          getRowKey={(row) => row.id}
          onRowSelect={setSelected}
          onExport={() => {}}
        />
        <Kinetik.Sheet open={selected !== null} onClose={() => setSelected(null)} title="${title} Inspector">
          <p>{selected?.label}</p>
        </Kinetik.Sheet>
      </Kinetik.Page>
    </Kinetik.TargetProvider>
  );
}
`;
  }

  if (target === 'mobile') {
    return `import { Kinetik } from '@maetek/kinetik-ui';
import { useState } from 'react';
import { type ${componentName}Record, createDefault${componentName}Records } from '../shared/${screenId}.logic';

${columnsDef}

export function ${componentName}MobileScreen() {
  const [records] = useState<${componentName}Record[]>(createDefault${componentName}Records);
  const [selected, setSelected] = useState<${componentName}Record | null>(null);

  return (
    <Kinetik.TargetProvider target="mobile">
      <Kinetik.Page
        title="${title}"
        bottomSheet={
          <Kinetik.Sheet open={selected !== null} onClose={() => setSelected(null)} title="${title} Details">
            <p>{selected?.label}</p>
          </Kinetik.Sheet>
        }
      >
        <Kinetik.StatusBanner status="offline" message="Offline sync ready" pendingQueueCount={0} />
        <Kinetik.DataGrid
          data={records}
          columns={COLUMNS}
          getRowKey={(row) => row.id}
          onRowSelect={setSelected}
          swipeActions={[{ id: 'open', label: 'Open', onSelect: setSelected }]}
        />
        <Kinetik.Action fab label="New" onClick={() => {}} />
      </Kinetik.Page>
    </Kinetik.TargetProvider>
  );
}
`;
  }

  return `import { Kinetik } from '@maetek/kinetik-ui';
import { useState } from 'react';
import { type ${componentName}Record, createDefault${componentName}Records } from '../shared/${screenId}.logic';

${columnsDef}

export function ${componentName}WebScreen() {
  const [records] = useState<${componentName}Record[]>(createDefault${componentName}Records);
  const [selected, setSelected] = useState<${componentName}Record | null>(null);

  return (
    <Kinetik.TargetProvider target="web">
      <Kinetik.Page
        title="${title}"
        headerActions={<Kinetik.Action label="New Record" onClick={() => {}} />}
      >
        <Kinetik.StatusBanner status="info" message="Synced with Kinetik API" />
        <Kinetik.DataGrid
          data={records}
          columns={COLUMNS}
          getRowKey={(row) => row.id}
          onRowSelect={setSelected}
        />
        <Kinetik.Sheet open={selected !== null} onClose={() => setSelected(null)} title="${title} Details">
          <p>{selected?.label}</p>
        </Kinetik.Sheet>
      </Kinetik.Page>
    </Kinetik.TargetProvider>
  );
}
`;
}

function resolveArchetypeDir(cwd: string, outRoot: string, explicitScreensDir?: string): string {
  if (explicitScreensDir) {
    return path.resolve(cwd, explicitScreensDir);
  }
  const resolvedCwd = path.resolve(cwd);
  if (existsSync(path.join(resolvedCwd, KINETIK_CONFIG_FILENAME))) {
    const loaded = loadKinetikConfig(resolvedCwd);
    return path.resolve(resolvedCwd, loaded.config.domain.screensDir);
  }
  return path.join(outRoot, 'screens');
}

/** Scaffolds shared logic, archetype-validated JSON specs, and React templates per target. */
export function runGenerateScreenCommand(
  options: GenerateScreenOptions,
): GenerateScreenResult | GenerateScreenFailure {
  const screenId = toKebabCase(options.name);
  if (!screenId) {
    return {
      ok: false,
      command: 'generate.screen',
      error: {
        code: 'INVALID_SCREEN_NAME',
        message: `Screen name "${options.name}" must contain at least one letter or digit.`,
      },
    };
  }

  const componentName = toPascalCase(screenId);
  const title = toTitle(screenId);
  const targets: KinetikUiTarget[] =
    options.targets && options.targets.length > 0
      ? [...new Set(options.targets)]
      : ['web', 'desktop', 'mobile'];
  const outRoot = path.resolve(options.cwd, options.outDir ?? 'generated/screens');
  const archetypeDir = resolveArchetypeDir(options.cwd, outRoot, options.screensDir);

  const planned: Array<{ absPath: string; content: string; meta: GeneratedScreenFile }> = [];

  const sharedPath = path.join(outRoot, 'shared', `${screenId}.logic.ts`);
  planned.push({
    absPath: sharedPath,
    content: buildSharedLogicSource(componentName, title),
    meta: { path: sharedPath, kind: 'shared_logic' },
  });

  for (const target of targets) {
    const archetype = buildArchetypeForTarget(screenId, title, target);
    // Guarantee every scaffolded screen conforms to its target blueprint before writing.
    validateScreenArchetype(archetype);

    const componentPath = path.join(outRoot, target, `${componentName}Screen.tsx`);
    planned.push({
      absPath: componentPath,
      content: buildComponentSource(screenId, componentName, title, target),
      meta: { path: componentPath, kind: 'component', target },
    });

    const archetypePath = path.join(archetypeDir, `${screenId}.${target}.json`);
    planned.push({
      absPath: archetypePath,
      content: `${JSON.stringify(archetype, null, 2)}\n`,
      meta: { path: archetypePath, kind: 'archetype', target },
    });
  }

  if (!options.force) {
    for (const file of planned) {
      if (existsSync(file.absPath)) {
        return {
          ok: false,
          command: 'generate.screen',
          error: {
            code: 'FILE_EXISTS',
            message: `Refusing to overwrite existing file ${file.absPath}. Re-run with --force to overwrite.`,
            path: file.absPath,
          },
        };
      }
    }
  }

  for (const file of planned) {
    mkdirSync(path.dirname(file.absPath), { recursive: true });
    writeFileSync(file.absPath, file.content, 'utf8');
  }

  return {
    ok: true,
    command: 'generate.screen',
    screenId,
    componentName,
    targets,
    files: planned.map((item) => item.meta),
  };
}
