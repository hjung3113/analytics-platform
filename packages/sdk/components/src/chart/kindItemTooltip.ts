import { chartTheme } from './EChart';
import { tooltipLine } from './chartLabelData';
import { escapeHtml } from './chartText';

/** A chart kind's tooltip segments: one per value of the hovered item (`tooltipLine` omits the ones without a value). */
export type TooltipSegments = readonly (string | undefined)[];

/**
 * The item tooltip of a chart kind that draws its items itself (every `AnalysisChart` kind: histogram, scatter, box plot, Pareto, Top-N bar,
 * heatmap, donut, Sankey). The kind declares the hovered item's segments and the SDK renders the tooltip: the shared chart theme
 * (`chartTheme().tooltip`, which carries `CHART_TOOLTIP_FIT`),
 * so a line longer than the chart wraps inside it (#3496, #3498), and in HTML mode, whose formatter string ECharts sets as markup, so every
 * segment is escaped. A hover that is not one of the kind's items resolves to `undefined` and shows nothing.
 */
export function kindItemTooltip<P extends object>(resolve: (params: P) => TooltipSegments | undefined) {
  return {
    ...chartTheme().tooltip,
    renderMode: 'html' as const,
    formatter: (params: P) => {
      const segments = resolve(params);
      return segments === undefined ? '' : escapeHtml(tooltipLine(segments));
    },
  };
}
