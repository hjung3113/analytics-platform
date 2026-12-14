// The Vite virtual module loads these exact workspace definition and constant sources.
import { commandPaletteMeaningDetails } from 'virtual:state-designs/command-palette-source';
import { searchPopupSharedMeanings } from 'virtual:state-designs/search-popup-source';

export { CHART_MARKS } from 'virtual:state-designs/chart-marks-source';
export { heatmapSharedMeanings, heatmapStates, type HeatmapSample } from 'virtual:state-designs/heatmap-source';
export {
  SEARCH_POPUP_MULTI_COPY, SEARCH_POPUP_SAMPLE_OPTIONS, searchPopupSharedMeanings,
  searchPopupStates, type SearchPopupSample,
} from 'virtual:state-designs/search-popup-source';
export {
  commandPaletteStates, type CommandPaletteSample, type CommandPaletteStateDesign,
} from 'virtual:state-designs/command-palette-source';
export type SharedMeanings = Record<keyof typeof searchPopupSharedMeanings, string>;

export const commandPaletteSharedMeanings: Record<
  keyof typeof searchPopupSharedMeanings & keyof typeof commandPaletteMeaningDetails,
  string
>;
