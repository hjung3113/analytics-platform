import { useI18n } from '@ap/kernel';
import { absentLabel, type AbsentState } from './chartApplicability';
import { ChartLegendSample } from './ChartStatusLegend';

/** The key of an empty place in the plot: an open bracket and why nothing stands there. No state, no key. */
export function AbsentKey({ states }: { states: readonly AbsentState[]; compact?: boolean }) {
  const { lang } = useI18n();
  if (!states.length) return null;
  return <span className="inline-flex shrink-0 items-center gap-1 text-xs text-text-secondary">
    <ChartLegendSample kind="absent" fixed />
    {states.map(state => absentLabel(state, lang)).join(' · ')}
  </span>;
}
