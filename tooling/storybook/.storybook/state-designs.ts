// Workspace-source loader (#4132): Storybook state collections read the live *.design.ts sources, never dist.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const ID = 'virtual:state-designs';
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const STATE_DESIGN_SOURCES = {
  heatmapDesign: 'packages/sdk/components/src/chart/heatmap.design.ts',
  tableSize: 'packages/sdk/components/src/table/tableSize.ts',
  tableDesign: 'packages/sdk/components/src/table/platformDataTable.design.ts',
  detailDesign: 'packages/sdk/components/src/drawer/__fixtures__/detail.design.ts',
  chartMarks: 'packages/sdk/components/src/chart/chartMarks.ts',
  formDesign: 'packages/sdk/ui/src/forms/__fixtures__/formStates.design.ts',
  searchPopupDesign: 'packages/sdk/ui/src/components/shadcn/searchPopup.design.ts',
  commandPaletteDesign: 'packages/sdk/shell/src/routing/commandPalette.design.ts',
  appShellDesign: 'packages/sdk/shell/src/frame/__fixtures__/shellStates.design.ts',
  uiShellDesign: 'packages/sdk/ui/src/layout/__fixtures__/shellStates.design.ts',
  analysisLayoutDesign: 'packages/sdk/components/src/archetypes/__fixtures__/layoutStates.design.ts',
} as const;

export function stateDesigns(): Plugin {
  return {
    name: 'ap-state-designs',
    resolveId: id => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      const resolveSource = (rel: string) => {
        const full = path.join(ROOT, rel);
        this.addWatchFile(full);
        return JSON.stringify(full);
      };
      const sources = Object.fromEntries(
        Object.entries(STATE_DESIGN_SOURCES).map(([key, rel]) => [key, resolveSource(rel)]),
      );
      return [
        `export { heatmapSharedMeanings, heatmapStates } from ${sources.heatmapDesign};`,
        `export { BASE_ROW_HEIGHT, TABLE_SIZE_STEPS } from ${sources.tableSize};`,
        `export { platformDataTableStates, tableSharedMeanings } from ${sources.tableDesign};`,
        `export { detailStates, detailSharedMeanings } from ${sources.detailDesign};`,
        `export { formStates, formStateExceptions } from ${sources.formDesign};`,
        `export { CHART_MARKS } from ${sources.chartMarks};`,
        `export { SEARCH_POPUP_MULTI_COPY, SEARCH_POPUP_SAMPLE_OPTIONS, searchPopupSharedMeanings, searchPopupStates } from ${sources.searchPopupDesign};`,
        `import { searchPopupSharedMeanings } from ${sources.searchPopupDesign};`,
        `import { commandPaletteMeaningDetails } from ${sources.commandPaletteDesign};`,
        `export { COMMAND_PALETTE_WORLD, commandPaletteStates } from ${sources.commandPaletteDesign};`,
        `export { appShellStates } from ${sources.appShellDesign};`,
        `export { uiShellStates } from ${sources.uiShellDesign};`,
        `export { analysisLayoutStates } from ${sources.analysisLayoutDesign};`,
        `export const commandPaletteSharedMeanings = Object.fromEntries(
          Object.entries(searchPopupSharedMeanings).map(([id, meaning]) => [id, meaning + ' ' + commandPaletteMeaningDetails[id]])
        );`,
      ].join('\n');
    },
  };
}
