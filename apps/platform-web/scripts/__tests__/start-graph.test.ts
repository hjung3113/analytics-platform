import { describe, expect, it } from 'vitest';
import type { Rollup } from 'vite';
import { findStartOffenders, START_BUDGET_GZIP_KB, START_TEXT_LIMIT_KB, startGraph, startGraphGuard, startGroupTable } from '../start-graph.ts';

const HTML = 'index.html';
const html = (src: string) => `<!doctype html><html><head><script type="module" crossorigin src="/${src}"></script></head><body></body></html>`;

function chunk(fileName: string, code: string, imports: string[] = [], modules: Record<string, { renderedLength: number }> = { [fileName]: { renderedLength: code.length } }): Rollup.OutputChunk {
  return { type: 'chunk', fileName, name: fileName, isEntry: false, isDynamicEntry: false, code, imports, dynamicImports: [], moduleIds: Object.keys(modules), modules, exports: [] } as unknown as Rollup.OutputChunk;
}

const CODE = 'console.log("start");';
/** Long enough that the entry alone is over the budget; the budget is in KB gzip, so repeat text the deflate step cannot shrink. */
const BIG = Array.from({ length: 70_000 }, (_, i) => `const v${i}=${Math.random()};`).join('');

describe('startGraph (#4380)', () => {
  it('takes the HTML script as the entry and follows static imports only', () => {
    const lazy = chunk('lazy.js', 'console.log("lazy")');
    const shared = chunk('shared.js', 'console.log("shared")');
    const entry = chunk('entry.js', CODE, ['shared.js'], { '/repo/apps/platform-web/src/main.tsx': { renderedLength: 10 }, '/repo/packages/sdk/kernel/src/index.ts': { renderedLength: 8 } });
    entry.isEntry = true;
    entry.dynamicImports = ['lazy.js'];
    const graph = startGraph({ 'index.html': { type: 'asset', fileName: HTML, source: html('entry.js') } as unknown as Rollup.OutputAsset, 'entry.js': entry, 'shared.js': shared, 'lazy.js': lazy });
    expect(graph.file).toBe('entry.js');
    expect(graph.rawBytes).toBe(CODE.length + 'console.log("shared")'.length);
    expect(graph.gzipBytes).toBeGreaterThan(0);
    expect(graph.modules.map(m => m.id).sort()).toEqual(['/repo/apps/platform-web/src/main.tsx', '/repo/packages/sdk/kernel/src/index.ts', 'shared.js']);
  });

  it('reads the entry under a base path', () => {
    const entry = chunk('assets/entry.js', CODE);
    entry.isEntry = true;
    const graph = startGraph({ [HTML]: { type: 'asset', fileName: HTML, source: html('/prefix/assets/entry.js') } as unknown as Rollup.OutputAsset, 'assets/entry.js': entry });
    expect(graph.file).toBe('assets/entry.js');
    expect(graph.rawBytes).toBe(CODE.length);
  });

  it('counts a chunk only the HTML preloads, a second module script, and raw size in UTF-8 bytes', () => {
    const source = `${html('entry.js')}<link rel="modulepreload" crossorigin href="/ahead.js"><script type="module" src="/second.js"></script><link rel="stylesheet" href="/a.css">`;
    const graph = startGraph({
      'other.html': { type: 'asset', fileName: 'other.html', source: html('missing.js') } as unknown as Rollup.OutputAsset,
      [HTML]: { type: 'asset', fileName: HTML, source } as unknown as Rollup.OutputAsset,
      'entry.js': chunk('entry.js', "'가'"), 'second.js': chunk('second.js', 'b'),
      'ahead.js': chunk('ahead.js', 'a', [], { '/repo/menus/mars/hw-time/src/messages.ts': { renderedLength: 1 } }),
    });
    expect(graph.file).toBe('entry.js');
    expect(graph.rawBytes).toBe(5 + 1 + 1);
    expect(findStartOffenders(graph).modules.map(m => m.rule)).toEqual(['menu message table']);
  });

  it('throws when the HTML has no module script', () => {
    expect(() => startGraph({ [HTML]: { type: 'asset', fileName: HTML, source: '<html></html>' } as unknown as Rollup.OutputAsset })).toThrow(/module script/);
  });
});

describe('findStartOffenders (#4380)', () => {
  const entry = { file: 'entry.js', rawBytes: 1, gzipBytes: 1, modules: [{ id: '/repo/apps/platform-web/src/main.tsx', renderedBytes: 1 }] };

  it('passes a start under the budget with no forbidden module', () => {
    expect(findStartOffenders(entry)).toEqual({ overBudget: [], modules: [] });
    expect(START_BUDGET_GZIP_KB).toBeGreaterThan(0);
  });

  it('names a start over the budget with both sizes and the budget', () => {
    const gzipBytes = (START_BUDGET_GZIP_KB + 1) * 1024;
    expect(findStartOffenders({ ...entry, rawBytes: 900_000, gzipBytes }).overBudget).toEqual([{ rawBytes: 900_000, gzipBytes, budgetBytes: START_BUDGET_GZIP_KB * 1024 }]);
  });

  it.each([
    ['menu message table', '/repo/menus/log-dev/log-knowledge/src/messages.ts'],
    ['menu message table', 'C:\\repo\\menus\\mars\\hw-time\\src\\messages.ts'],
    ['menu screen', '/repo/menus/log-dev/log-models/src/pages/vf-item/VfItemViewBody.tsx'],
    ['menu screen', '/repo/menus/mars/hw-time/src/pages/analysis/lentTrendInputs.ts'],
    // #4648: the built-in features sit one level deep, at platform/<feature>/.
    ['menu message table', '/repo/platform/improvement-items/src/messages.ts'],
    ['menu message table', 'C:\\repo\\platform\\notice-voc\\src\\messages.ts'],
    ['menu screen', '/repo/platform/improvement-items/src/pages/ImprovementItems.tsx'],
    ['menu screen', '/repo/platform/admin/src/pages/access/AccessPage.tsx'],
    // #4380 second cut: the parts that left the start may not come back through a static import.
    ['shell condition bar', '/repo/packages/sdk/shell/src/context/QueryBar.tsx'],
    ['shell condition bar', 'C:\\repo\\packages\\sdk\\shell\\src\\context\\TargetPicker.tsx'],
    ['shell condition bar', '/repo/packages/sdk/shell/src/context/ShareControl.tsx'],
    ['saved views', '/repo/packages/sdk/shell/src/saved-view/SavedViewControl.tsx'],
    ['saved views', '/repo/packages/sdk/components/src/saved-view/ViewSelector.tsx'],
    ['saved views', '/repo/packages/sdk/components/src/saved-view/ShareTargetPicker.tsx'],
    ['module screen frame', '/repo/packages/sdk/shell/src/routing/ModuleScreen.tsx'],
    // #4639: the words of those parts load with them.
    ['shell condition bar', '/repo/packages/sdk/shell/src/context/text.ts'],
    ['saved views', '/repo/packages/sdk/shell/src/saved-view/text.ts'],
    ['saved views', '/repo/packages/sdk/components/src/saved-view/text.ts'],
    ['module screen frame', '/repo/packages/sdk/shell/src/routing/moduleText.ts'],
    ['board destination dialog', '/repo/packages/sdk/shell/src/board/OpenInBoardDialog.tsx'],
    ['board text', '/repo/packages/sdk/shell/src/board/text.ts'],
    ['board storage', '/repo/packages/sdk/shell/src/board/boardModel.ts'],
    ['board storage', '/repo/packages/sdk/shell/src/board/boardSession.ts'],
    // #4924: response schemas load beside the read that needs them.
    ['zod', '/repo/node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/types.js'],
    // #4648: the words only the table and the upload code read load with that code.
    ['component words', '/repo/packages/sdk/components/src/table/messages.ts'],
    ['component words', 'C:\\repo\\packages\\sdk\\components\\src\\file-attach\\messages.ts'],
    // #4900: the words of the parts a screen loads with its own code.
    ['component words', '/repo/packages/sdk/components/src/chart/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/chart/nextAnalysisMessages.ts'],
    ['component words', '/repo/packages/sdk/components/src/filters/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/drawer/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/activity/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/action-outcome/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/status-change/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/people/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/dock/messages.ts'],
    ['component words', '/repo/packages/sdk/components/src/state/statCardMessages.ts'],
    ['component words', '/repo/packages/sdk/components/src/workspace/panels/messages.ts'],
    // The page frame loads with the first page; the shell reads only the contexts of `pageHost.ts`.
    ['page frame', '/repo/packages/sdk/components/src/archetypes/PlatformPage.tsx'],
    ['page frame', 'C:\\repo\\packages\\sdk\\components\\src\\archetypes\\DrillLayout.tsx'],
    // #5106: the shell draws the small state parts only.
    ['query reads', '/repo/packages/sdk/components/src/StateView.tsx'],
    ['query reads', '/repo/packages/sdk/components/src/messages.ts'],
    ['query reads', 'C:\\repo\\packages\\sdk\\components\\src\\state\\QueryPanel.tsx'],
    ['query reads', '/repo/packages/sdk/components/src/state/DataTrustIndicator.tsx'],
    // #4648: the whole improvement-items table, 11.9 KB, under the name that is allowed while it is small.
    ['start words over 4 KB', '/repo/platform/improvement-items/src/start-text.ts', 12_186],
    ['start words over 4 KB', 'C:\\repo\\platform\\improvement-items\\src\\start-text.ts', START_TEXT_LIMIT_KB * 1024 + 1],
    // #4648: the frame of the settings window is in the start, its body and words are not.
    ['settings window', '/repo/packages/sdk/shell/src/settings/SettingsWindow.tsx'],
    ['settings window', '/repo/packages/sdk/shell/src/settings/text.ts'],
    ['settings window', 'C:\\repo\\packages\\sdk\\shell\\src\\settings\\useSaving.ts'],
  ])('names a forbidden module with its rule: %s', (rule, id, renderedBytes = 3) => {
    expect(findStartOffenders({ ...entry, modules: [{ id: '/repo/packages/sdk/kernel/src/index.ts', renderedBytes: 1 }, { id, renderedBytes }] }).modules).toEqual([{ id, rule, renderedBytes }]);
  });

  it('does not flag a sibling outside the forbidden folders', () => {
    expect(findStartOffenders({ ...entry, modules: [
      { id: '/repo/packages/sdk/components/src/chart/EChart.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/components/src/state/StateMessage.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/components/src/archetypes/pageHost.ts', renderedBytes: 1 },
      { id: '/repo/packages/sdk/components/src/archetypes/HeaderOverflowItem.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/context/LazyGlobalContextBar.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/board/start-text.ts', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/context/ScopeSelector.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/messages.ts', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/settings/windowText.ts', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/settings/SettingsWindowHost.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/settings/SettingsMenuItem.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/shell/src/saved-view/ApprovalReviewFrame.tsx', renderedBytes: 1 },
      { id: '/repo/packages/sdk/components/src/saved-view/ApprovalReviewPanel.tsx', renderedBytes: 1 },
      { id: '/repo/platform/improvement-items/src/start-text.ts', renderedBytes: START_TEXT_LIMIT_KB * 1024 },
      { id: '/repo/platform/improvement-items/src/HomeAssignments.tsx', renderedBytes: 1 },
      { id: '/repo/apps/platform-web/src/pages/Example.tsx', renderedBytes: 1 },
      { id: '/repo/menus/log-dev/log-knowledge/src/manifestLabels.ts', renderedBytes: 1 },
      { id: '/repo/menus/log-dev/log-models/src/start-board-review-slot.ts', renderedBytes: 1 },
    ] }).modules).toEqual([]);
  });
});

describe('startGroupTable (#5106)', () => {
  // A folder above the checkout may carry the name of one inside it.
  it.each([['/work/apps/x/'], ['C:\\packages\\a\\b\\'], ['/work/node_modules/source/']])('names the group that grew since the last cut, and one that left: %s', root => {
    const module = (id: string, kb: number) => ({ id, renderedBytes: kb * 1024 });
    expect(startGroupTable([
      module(`${root}packages/sdk/kernel/src/a.ts`, 3), module(`${root}packages\\sdk\\kernel\\src\\b.ts`, 2),
      module(`${root}node_modules/.pnpm/react@19/node_modules/react/index.js`, 3), module('/elsewhere/node_modules/zod/index.js', 1), module(`${root}menus/mars/equipment/src/index.ts`, 1), module('\0virtual', 0.5),
    ], { 'packages/sdk/kernel': 3, npm: 4, platform: 2 }, root)).toEqual([
      '  packages/sdk/kernel: 5.0 KB (+2.0)', '  npm: 4.0 KB (+0.0)', '  menus: 1.0 KB (+1.0)', '  other: 0.5 KB (+0.5)', '  platform: 0.0 KB (-2.0)',
    ]);
  });
});

describe('startGraphGuard (#4380)', () => {
  const run = (bundle: Record<string, unknown>): string | null => {
    const guard = startGraphGuard();
    const hook = guard.writeBundle as (this: unknown, o: unknown, b: unknown) => void;
    let message: string | null = null;
    const ctx = { info: () => {}, error: (m: string) => { message = m; throw new Error(m); } };
    try {
      hook.call(ctx, {}, bundle);
    } catch (error) {
      if (message === null) throw error;
    }
    return message;
  };
  const entry = (code: string, modules: Record<string, { renderedLength: number }>) => ({ [HTML]: { type: 'asset', fileName: HTML, source: html('entry.js') }, 'entry.js': chunk('entry.js', code, [], modules) });

  it('fails the finished build naming the message table in the start', () => {
    const message = run(entry(CODE, { '/repo/menus/log-dev/log-knowledge/src/messages.ts': { renderedLength: 99_837 } }));
    expect(message).toMatch(/start chunk .*(raw, [\d.]+ KB gzip).*\n {2}- \[menu message table\] \/repo\/menus\/log-dev\/log-knowledge\/src\/messages\.ts \(97\.5 KB\)/);
  });

  it('fails the build naming a start over the budget', () => {
    const message = run(entry(BIG, { 'main.tsx': { renderedLength: BIG.length } }));
    expect(message).toMatch(/it is over its budget: [\d.]+ KB gzip of [\d.]+ KB allowed/);
    expect(message).toMatch(/Reduce the start or move code out of it/);
  });

  it('passes a start inside the rules', () => {
    expect(run(entry(CODE, { '/repo/apps/platform-web/src/main.tsx': { renderedLength: CODE.length } }))).toBeNull();
  });
});
