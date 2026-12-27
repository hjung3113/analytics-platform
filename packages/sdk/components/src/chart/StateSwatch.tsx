import { useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { CHART_MARKS } from './chartMarks';
import { ChartLegendSample } from './ChartStatusLegend';
import { token } from './EChart';

/** A swatch reads its token while it renders, so it renders again with the theme (#2723); the chart around it does not. */
export function StateSwatch({ kind, colorToken }: { kind: 'rect' | 'dense-bin'; colorToken: ThemeColorToken }) {
  useThemeRevision();
  return <ChartLegendSample kind={kind} fill={token(colorToken)} {...(kind === 'rect' && { rx: CHART_MARKS.legendSwatchRadius })} />;
}
