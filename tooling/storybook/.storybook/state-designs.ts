// Workspace-source loader (#4132): Storybook state collections read the live *.design.ts sources, never dist.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const ID = 'virtual:state-designs';
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const STATE_DESIGN_SOURCES = {
  heatmapDesign: 'packages/sdk/components/src/chart/heatmap.design.ts',
  chartMarks: 'packages/sdk/components/src/chart/chartMarks.ts',
  searchPopupDesign: 'packages/sdk/ui/src/components/shadcn/searchPopup.design.ts',
  commandPaletteDesign: 'packages/sdk/shell/src/routing/commandPalette.design.ts',
  commandPaletteComponent: 'packages/sdk/shell/src/routing/CommandPalette.tsx',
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
      return [
        `export { heatmapSharedMeanings, heatmapStates } from ${resolveSource(STATE_DESIGN_SOURCES.heatmapDesign)};`,
        `export { CHART_MARKS } from ${resolveSource(STATE_DESIGN_SOURCES.chartMarks)};`,
        `export { SEARCH_POPUP_MULTI_COPY, SEARCH_POPUP_SAMPLE_OPTIONS, searchPopupSharedMeanings, searchPopupStates } from ${resolveSource(STATE_DESIGN_SOURCES.searchPopupDesign)};`,
        `export { commandPaletteSharedMeanings, commandPaletteStates } from ${resolveSource(STATE_DESIGN_SOURCES.commandPaletteDesign)};`,
        `export { CommandPalette } from ${resolveSource(STATE_DESIGN_SOURCES.commandPaletteComponent)};`,
      ].join('\n');
    },
  };
}
