import { useI18n } from '@ap/kernel';
import { cn } from '@ap/ui';
import { absentLabel, type AbsentState } from './chartApplicability';
import { CHART_LEGEND_ITEM, ChartLegendSample } from './ChartStatusLegend';

/** The key of an empty place in the plot: an open bracket and why nothing stands there. No state, no key. */
export function AbsentKey({ states }: { states: readonly AbsentState[]; compact?: boolean }) {
  const { lang } = useI18n();
  if (!states.length) return null;
  return <span className={cn(CHART_LEGEND_ITEM, 'shrink-0 text-xs text-text-secondary')}>
    <ChartLegendSample kind="absent" fixed />
    {states.map(state => absentLabel(state, lang)).join(' · ')}
  </span>;
}
