import type { ThemeColorToken } from '@ap/ui/theme';
import type { HeatmapCell, HeatmapSpec } from './AnalysisChart';
import type { CHART_MARKS } from './chartMarks';

type Samples = {
  darkest: NonNullable<HeatmapCell['value']>;
  unknown: Extract<HeatmapCell['value'], null>;
  verdict: NonNullable<HeatmapCell['status']>;
};
type SelectedCell = NonNullable<HeatmapSpec['selectedCell']>;
type HeatmapState = 'rest' | 'hover' | 'narrow' | 'dense' | 'empty' | 'error'
  | `${keyof Samples}+selected` | 'selected+drag' | 'adjacent selected';
type StateDesign = {
  marks: readonly (keyof typeof CHART_MARKS)[];
  tokens: readonly ThemeColorToken[];
} & (
  { check: 'shape' | 'hover' | 'separate' | 'fit' | 'density' | 'empty' }
  | { check: 'drag'; selected: SelectedCell }
  | { check: 'darkest'; value: Samples['darkest']; selected: SelectedCell }
  | { check: 'unknown'; value: Samples['unknown']; selected: SelectedCell }
  | { check: 'verdict'; status: Samples['verdict']; selected: SelectedCell }
  | { reason: string }
);

/** Design evidence for the heatmap tests. Kept out of the chart's runtime graph. */
export const heatmapStates: Record<HeatmapState, StateDesign> = {
  rest: { check: 'shape', marks: ['heatmapGap', 'heatmapRadius'], tokens: ['chart-heat-seq-0'] },
  hover: { check: 'hover', marks: ['heatmapHoverWidth', 'heatmapHoverOpacity'], tokens: ['chart-selection-outline'] },
  'darkest+selected': { check: 'darkest', value: 100, selected: { x: 'A', y: 'SYN' }, marks: ['heatmapSelectionOffset'], tokens: ['chart-heat-seq-4', 'chart-selection-outline', 'surface-card'] },
  'verdict+selected': { check: 'verdict', status: { tone: 'danger', label: 'Alert' }, selected: { x: 'A', y: 'SYN' }, marks: ['heatmapSelectionOffset', 'heatmapRadius'], tokens: ['chart-status-critical', 'chart-selection-outline', 'surface-card'] },
  'unknown+selected': { check: 'unknown', value: null, selected: { x: 'A', y: 'SYN' }, marks: ['heatmapRadius'], tokens: ['chart-no-data', 'chart-no-data-pattern', 'chart-selection-outline'] },
  'selected+drag': { check: 'drag', selected: { x: 'A', y: 'SYN' }, marks: ['heatmapBrushWidth'], tokens: ['chart-selection-outline'] },
  'adjacent selected': { check: 'separate', marks: ['heatmapSelectionOffset'], tokens: ['chart-selection-outline', 'surface-card'] },
  narrow: { check: 'fit', marks: ['heatmapLabelPadding'], tokens: ['chart-no-data-pattern'] },
  dense: { check: 'density', marks: ['heatmapGap', 'heatmapRadius'], tokens: ['chart-selection-outline', 'surface-card'] },
  empty: { check: 'empty', marks: [], tokens: [] },
  error: { reason: 'The consumer owns query errors. The shared EChart startup failure is exercised in chartFailedStart.test.tsx.', marks: [], tokens: [] },
};
