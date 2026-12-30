import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin, Rollup } from 'vite';

/**
 * Start-graph rules (#4380): the file every page loads before anything else — the module scripts and module preloads of `index.html` and the
 * chunks they import statically — has a size budget and may not contain some module groups. Pure so it can be unit-tested; `startGraphGuard()`
 * feeds it the build output. Lazy chunks (dynamic imports) and stylesheets are not part of it.
 */

/**
 * The start may not exceed this, gzip, in whole KB. Never raise it. The room below it is for the changes to come (#5106); when it runs low, the
 * build's group table names the group that grew. CI's Linux x64 reading decides. The same bytes compress about 1.6 KB smaller on macOS arm64.
 */
export const START_BUDGET_GZIP_KB = 456;

/** A `start-text.ts` holds the few words the start reads; a table over this size carries a screen's words under that name (#4648). */
export const START_TEXT_LIMIT_KB = 4;

/**
 * What draws a query's result (`StateView.tsx` and the files only it brings), and the words of the components. Nearly every page needs it and the
 * start does not (#5106). The build keeps it in one file: over HTTP/1.1 a page would wait longer for the thirteen small files it splits into.
 */
export const isQueryRead = (id: string): boolean => /\/packages\/sdk\/components\/src\/(StateView\.tsx|messages\.ts|archetypes\/(AnalysisSectionContext\.tsx|headerYield\.ts)|chart\/chartHeights\.ts|dock\/(DockChartHead\.tsx|panelGeometry\.ts)|filters\/(OutcomeScope|QueryBarStatus)\.tsx|filters\/paneRouteKey\.ts|state\/((QueryPanel|OutcomeActions|RecoverButton|QueryRefreshNotice|DataTrustIndicator)\.tsx|(outcomeRecovery|outcomePresentation|emptyCause|trustFormat|useElementSize|usePanelSeconds)\.ts)|workspace\/WorkspaceQueryHeads\.tsx)$/.test(id.replaceAll('\\', '/'));

const FORBIDDEN: { label: string; test: (id: string, renderedBytes: number) => boolean }[] = [
  // Menus live at menus/<system>/<group>/ and platform/<feature>/ (#4648).
  { label: 'menu message table', test: id => /\/(menus\/[^/]+|platform)\/[^/]+\/src\/messages\.ts$/.test(id) },
  { label: 'menu screen', test: id => /\/(menus\/[^/]+|platform)\/[^/]+\/src\/pages\//.test(id) },
  { label: `start words over ${START_TEXT_LIMIT_KB} KB`, test: (id, renderedBytes) => id.endsWith('/start-text.ts') && renderedBytes > START_TEXT_LIMIT_KB * 1024 },
  // The parts that left the start in the second cut (#4380): each loads in its own chunk beside the screen that draws it. Their words go with them (#4639).
  { label: 'shell condition bar', test: id => /\/packages\/sdk\/shell\/src\/context\/((QueryBar|TargetPicker|ShareControl|QueryHistoryControl|ContextBarLayout|GlobalContextBar)\.tsx|text\.ts)$/.test(id) },
  { label: 'saved views', test: id => /\/packages\/sdk\/shell\/src\/saved-view\/(SavedViewControl\.tsx|text\.ts)$/.test(id) || /\/packages\/sdk\/components\/src\/saved-view\/((ViewSelector|ShareTargetPicker|SaveViewDialog|ViewManagement)\.tsx|text\.ts)$/.test(id) },
  // Their readers are lazy already, so a static import of these words is the only way back into the start (#4648, #4900).
  { label: 'component words', test: id => /\/packages\/sdk\/components\/src\/((table|file-attach|chart|filters|drawer|activity|action-outcome|status-change|people|dock|workspace\/panels)\/messages|chart\/nextAnalysisMessages|state\/statCardMessages)\.ts$/.test(id) },
  // The shell reads a few contexts of the page frame (`pageHost.ts`); the frame itself loads with the first page. New files of the folder too.
  { label: 'page frame', test: id => /\/packages\/sdk\/components\/src\/archetypes\/(?!(pageHost|headerYield)\.ts$|(HeaderOverflowItem|Panel|AnalysisSectionContext)\.tsx$)/.test(id) },
  // The shell draws only the small parts of `state/StateMessage.tsx`; the query reads and the words of the components load with the pages (#5106).
  { label: 'query reads', test: isQueryRead },
  { label: 'chart drawing', test: id => /\/packages\/sdk\/components\/src\/chart\/chartMarks\.ts$/.test(id) },
  { label: 'page condition editor', test: id => /\/packages\/sdk\/components\/src\/filters\/PageCondition(Categories|Tree)\.tsx$/.test(id) },
  { label: 'module screen frame', test: id => /\/packages\/sdk\/shell\/src\/routing\/(ModuleScreen\.tsx|moduleText\.ts)$/.test(id) },
  // The frame of the settings window opens at once; everything else in its folder loads on first use, new files too (#4648).
  { label: 'settings window', test: id => /\/packages\/sdk\/shell\/src\/settings\/(?!(SettingsWindowHost|SettingsMenuItem)\.tsx$|windowText\.ts$)/.test(id) },
  { label: 'board destination dialog', test: id => /\/packages\/sdk\/shell\/src\/board\/OpenInBoardDialog\.tsx$/.test(id) },
  { label: 'board text', test: id => /\/packages\/sdk\/shell\/src\/board\/text\.ts$/.test(id) },
  { label: 'board storage', test: id => /\/packages\/sdk\/shell\/src\/board\/board(Model|Session|Store)\.ts$/.test(id) },
  // The reads of the start load their response schemas with `start-parsers.ts`, so no static import may bring the library back (#4924).
  { label: 'zod', test: id => /\/node_modules\/zod\//.test(id) },
];

export type StartModule = { id: string; renderedBytes: number };
export type StartGraph = { file: string; rawBytes: number; gzipBytes: number; modules: StartModule[] };
export type StartOffence = { overBudget: { rawBytes: number; gzipBytes: number; budgetBytes: number }[]; modules: (StartModule & { rule: string })[] };

const TAG = /<(?:script|link)\b[^>]*>/g;
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** The JavaScript files the HTML loads before anything else: its module scripts first, then its module preloads. */
function htmlRoots(source: string): { scripts: string[]; preloads: string[] } {
  const tags = source.match(TAG) ?? [];
  const named = (kind: string, key: string, value: string, url: string) =>
    tags.filter(tag => tag.startsWith(`<${kind}`) && attribute(tag, key) === value).flatMap(tag => attribute(tag, url) ?? []);
  return { scripts: named('script', 'type', 'module', 'src'), preloads: named('link', 'rel', 'modulepreload', 'href') };
}

/** The bundle key an HTML `src` or a chunk import names: the same fileName, or that fileName behind a base path. */
function bundleKey(bundle: Record<string, Rollup.OutputChunk | Rollup.OutputAsset>, name: string): string {
  const key = Object.keys(bundle).find(k => k === name || name.endsWith(`/${k}`));
  if (key === undefined) throw new Error(`the start graph names "${name}", which the build did not emit as a chunk`);
  return key;
}

/**
 * The static import closure of what `index.html` loads: its code size (UTF-8 raw, and gzip of the chunks as one text) and the modules the
 * chunks were rendered from. Throws when the HTML names no module script or the bundle lacks a chunk it or a static import names.
 */
export function startGraph(bundle: Record<string, Rollup.OutputChunk | Rollup.OutputAsset>): StartGraph {
  const html = Object.values(bundle).find(item => item.type === 'asset' && item.fileName === 'index.html');
  const source = html?.type === 'asset' && typeof html.source === 'string' ? html.source : undefined;
  const { scripts, preloads } = htmlRoots(source ?? '');
  const entry = scripts[0];
  if (entry === undefined) throw new Error('the start graph needs index.html to name one module script');
  const chunks = new Map<string, Rollup.OutputChunk>();
  const visit = (fileName: string): void => {
    if (chunks.has(fileName)) return;
    chunks.set(fileName, bundle[fileName] as Rollup.OutputChunk);
    for (const name of (bundle[fileName] as Rollup.OutputChunk).imports) visit(bundleKey(bundle, name));
  };
  for (const root of [...scripts, ...preloads]) visit(bundleKey(bundle, root));
  const files = [...chunks.values()];
  const modules = new Map<string, number>();
  for (const file of files) {
    for (const [id, info] of Object.entries(file.modules)) modules.set(id, (modules.get(id) ?? 0) + info.renderedLength);
  }
  return {
    file: bundleKey(bundle, entry),
    rawBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.code), 0),
    gzipBytes: gzipSync(files.map(file => file.code).join('\n')).byteLength,
    modules: [...modules].map(([id, renderedBytes]) => ({ id, renderedBytes })),
  };
}

/**
 * The start by group when it was last cut (#5106), in KB before minifying: that size is the same on every machine. The build prints each
 * group beside it, so a start that grows again names its group. Take the new numbers from the build's table when a cut lands.
 */
const GROUPS_AT_LAST_CUT_KB: Record<string, number> = {
  npm: 981.6,
  'packages/sdk/kernel': 719.4,
  'packages/sdk/shell': 248.7,
  menus: 157.1,
  'packages/sdk/ui': 96.6,
  'packages/sdk/contracts': 92,
  'packages/host/http-adapter': 59,
  'apps/platform-web': 52.4,
  'packages/sdk/components': 50.8,
  platform: 48.8,
  'packages/feature/screens': 47.8,
  'packages/feature/bridge': 31.2,
  'packages/host/app-host': 10.6,
  'packages/feature/shared': 10.3,
  other: 6.2,
};

const REPOSITORY = `${resolve(import.meta.dirname, '../../..')}/`;

/** The package a module belongs to. Only the path below the repository counts. Menus, platform features and npm packages are one group each. */
function startGroup(id: string, repository: string): string {
  const [path, root] = [id, repository].map(text => text.replaceAll('\\', '/')) as [string, string];
  const local = path.startsWith(root) ? path.slice(root.length) : path;
  if (/(^|\/)node_modules\//.test(local)) return 'npm';
  return /^(packages\/[^/]+\/[^/]+|apps\/[^/]+|menus|platform)\//.exec(local)?.[1] ?? 'other';
}

/** One line for each group, largest first, with its change since the last cut. */
export function startGroupTable(modules: StartModule[], before: Record<string, number> = GROUPS_AT_LAST_CUT_KB, repository = REPOSITORY): string[] {
  const bytes = new Map(Object.keys(before).map(group => [group, 0]));
  for (const module of modules) {
    const group = startGroup(module.id, repository);
    bytes.set(group, (bytes.get(group) ?? 0) + module.renderedBytes);
  }
  return [...bytes].sort(([, a], [, b]) => b - a).map(([group, size]) => {
    const change = (size / 1024 - (before[group] ?? 0)).toFixed(1).replace('-0.0', '0.0');
    return `  ${group}: ${kb(size)} KB (${change.startsWith('-') ? '' : '+'}${change})`;
  });
}

const kb = (bytes: number) => (bytes / 1024).toFixed(1);

/** What keeps this start out of the rules: the budget it exceeds, and each forbidden module with its rule. */
export function findStartOffenders(graph: StartGraph): StartOffence {
  const budgetBytes = START_BUDGET_GZIP_KB * 1024;
  return {
    overBudget: graph.gzipBytes > budgetBytes ? [{ rawBytes: graph.rawBytes, gzipBytes: graph.gzipBytes, budgetBytes }] : [],
    modules: graph.modules.flatMap(module => {
      const rule = FORBIDDEN.find(f => f.test(module.id.replaceAll('\\', '/'), module.renderedBytes))?.label;
      return rule === undefined ? [] : [{ ...module, rule }];
    }),
  };
}

/**
 * Build-time guard (#4380): every non-mock build measures its own start; vite.config.ts adds it, no flag turns it off. It runs in
 * `writeBundle`, after Vite has written the dependency lists into the chunks, so it measures the bytes the browser receives.
 */
export function startGraphGuard(): Plugin {
  return {
    name: 'ap:start-graph-guard',
    apply: 'build',
    enforce: 'post',
    writeBundle(_options, bundle) {
      const graph = startGraph(bundle as Record<string, Rollup.OutputChunk | Rollup.OutputAsset>);
      const { overBudget, modules } = findStartOffenders(graph);
      this.info([
        `the start is ${kb(graph.gzipBytes)} KB gzip of ${START_BUDGET_GZIP_KB} KB allowed. By group, before minifying (change since the last cut):`,
        ...startGroupTable(graph.modules),
      ].join('\n'));
      if (overBudget.length === 0 && modules.length === 0) return;
      // Rollup prefixes the plugin name, so the message starts after it.
      const lines = [
        `the start chunk ${graph.file} breaks the start rules (#4380): ${kb(graph.rawBytes)} KB raw, ${kb(graph.gzipBytes)} KB gzip, ${graph.modules.length} modules.`,
        ...overBudget.map(o => `  - it is over its budget: ${kb(o.gzipBytes)} KB gzip of ${kb(o.budgetBytes)} KB allowed. Reduce the start or move code out of it into a lazy chunk; the budget only goes down.`),
        ...modules.map(m => `  - [${m.rule}] ${m.id} (${kb(m.renderedBytes)} KB) is in the start; load it on first use`),
      ];
      this.error(lines.join('\n'));
    },
  };
}
