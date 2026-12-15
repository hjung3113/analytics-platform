// The Vite virtual module loads these exact workspace definition and constant sources.
import { commandPaletteMeaningDetails } from 'virtual:state-designs/command-palette-source';
import { searchPopupSharedMeanings } from 'virtual:state-designs/search-popup-source';
import type { AnalysisLayoutProps } from '@ap/components';
import type { ThemeColorToken } from '@ap/ui/theme';

export { BASE_ROW_HEIGHT, TABLE_SIZE_STEPS } from 'virtual:state-designs/table-size-source';
export { platformDataTableStates, tableSharedMeanings, type TableStateDesign, type TableStateSample } from 'virtual:state-designs/table-source';
export { detailStates, detailSharedMeanings, type DetailStateDesign, type DetailSample, type DetailReadingState } from 'virtual:state-designs/detail-source';
export { formStates, formStateExceptions, type FormStateId } from 'virtual:state-designs/form-source';
export { CHART_MARKS } from 'virtual:state-designs/chart-marks-source';
export { heatmapSharedMeanings, heatmapStates, type HeatmapReachStep, type HeatmapSample } from 'virtual:state-designs/heatmap-source';
export {
  SEARCH_POPUP_MULTI_COPY, SEARCH_POPUP_SAMPLE_OPTIONS, searchPopupSharedMeanings,
  searchPopupStates, type SearchPopupReachStep, type SearchPopupSample, type SearchPopupStateDesign,
} from 'virtual:state-designs/search-popup-source';
export {
  COMMAND_PALETTE_WORLD, commandPaletteStates, type CommandPaletteReachStep, type CommandPaletteSample, type CommandPaletteStateDesign,
} from 'virtual:state-designs/command-palette-source';
export type SharedMeanings = Record<keyof typeof searchPopupSharedMeanings, string>;

type ShellLayoutState = { label: string; expected: string; interaction: string; tokens: readonly ThemeColorToken[] };
export type AnalysisLayoutState = ShellLayoutState & Required<Pick<AnalysisLayoutProps, 'density'>> & {
  widths: readonly [number, ...number[]];
};
export const appShellStates: Record<string, ShellLayoutState>;
export const uiShellStates: Record<string, ShellLayoutState>;
export const analysisLayoutStates: Record<string, AnalysisLayoutState>;

export const commandPaletteSharedMeanings: Record<
  keyof typeof searchPopupSharedMeanings & keyof typeof commandPaletteMeaningDetails,
  string
>;
