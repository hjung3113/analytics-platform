import { AnalysisChart, AuditTimeline, focusPageFallback, QueryView, type AnalysisChartProps } from '@ap/components';
import { formatText, useI18n, useMenuQuery, useMessages, usePlatform, type Text } from '@ap/kernel';
import { Button } from '@ap/ui';
import { X } from 'lucide-react';
import { HTM_STATUSES, HW_TIME_UNIT, hwTimeOverview, verdictCodec, type HtmStatus, type HwTimeMatrix, type HwTimePanelParams } from '../../endpoints';
import { HW_TIME_NEW_PANEL_MESSAGES as N, HW_TIME_OVERVIEW_MESSAGES as O, HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { DISTRIBUTION_LINK_KEY } from '../../shared/workbenchAddress';
import type { HwTimeHtmKey } from '../../endpoints';
import type { FilterExclusion, HwTimeFilter } from '../../shared/useHwTimeFilter';
import { heatmapVerdict, hiddenMatrixPopulation, paretoItems, VERDICT_CATEGORIES, verdictCounts } from './newPanelData';
import { EmptyPanelNotice, FilteredPanelNotice, PanelNotice } from './PanelNotice';
import { runColor } from './runScatterData';

/** A page-key filter shown as «label: value» with an X; the chip leaves with its button, so focus moves to the page fallback first. */
function ClearChip({ label, value, onClear }: { label: string; value: string; onClear: () => void }) {
  const m = useMessages(N);
  return <Button size="toolbar" variant="ghost" aria-label={m('clearFilter', { label, value })}
    onClick={event => { focusPageFallback(event.currentTarget); onClear(); }}>{label}: {value}<X className="size-3" aria-hidden /></Button>;
}

export function VerdictDonut({ matrices, filter, verdict, markSelection, onVerdictChange }: {
  matrices: Readonly<Record<string, HwTimeMatrix>>; filter: HwTimeFilter; verdict: HtmStatus | null;
  markSelection?: AnalysisChartProps['markSelection']; onVerdictChange?: (next: HtmStatus | null) => void;
}) {
  const m = useMessages(N);
  const { setPage } = usePlatform();
  const changeVerdict = onVerdictChange ?? ((next: HtmStatus | null) => setPage({ verdict: next, [DISTRIBUTION_LINK_KEY]: null }));
  const counts = verdictCounts(matrices, filter.selectionFor);
  const exclusions = HTM_STATUSES.every(status => counts[status] === 0) ? hiddenMatrixPopulation(matrices, filter) : [];
  // The SDK fits the ring and owns its readable minimum; the panel scrolls only below that minimum.
  return <div className="flex h-full min-h-0 flex-col overflow-auto">
    {verdict && <div className="flex shrink-0 flex-wrap items-center gap-2 px-2 py-1">
      <ClearChip label={m('verdict')} value={m(verdict)} onClear={() => changeVerdict(null)} />
    </div>}
    <div className="flex min-h-0 flex-1 flex-col">
      {exclusions.length > 0 ? <FilteredPanelNotice exclusions={exclusions} /> :
        <AnalysisChart chartId="hw-verdict-donut" emptyContent={<EmptyPanelNotice />} title={m('donut')} unit={m('count')} size="fill" description={m('population')} markSelection={markSelection}
          spec={{ kind: 'donut', maxSlices: HTM_STATUSES.length, centerLabel: m('all'), selectedId: verdict,
            slices: HTM_STATUSES.map(id => ({ id, label: m(id), value: counts[id], color: runColor(id, 0, 'status') })),
            onSliceClick: raw => { const next = verdictCodec.decode(raw); if (next) changeVerdict(next === verdict ? null : next); } }} />}
    </div>
  </div>;
}
export function ParetoPanel({ matrices, filter, markSelection }: {
  matrices: Readonly<Record<string, HwTimeMatrix>>; filter: HwTimeFilter; markSelection?: AnalysisChartProps['markSelection'];
}) {
  const m = useMessages(N);
  const { tx } = useI18n();
  const items = paretoItems(matrices, filter.selectionFor);
  const exclusions = items.length === 0 ? hiddenMatrixPopulation(matrices, filter) : [];
  if (exclusions.length) return <FilteredPanelNotice exclusions={exclusions} />;
  let emptyContent = <EmptyPanelNotice />;
  if (items[0]?.value === 0) {
    const counts = verdictCounts(matrices, filter.selectionFor);
    const hasJudgeable = counts.normal + counts.under > 0;
    emptyContent = hasJudgeable ? <PanelNotice neutral title={tx(P.noExceedance)} /> : <PanelNotice title={tx(P.noHtm)} />;
  }
  return <div className="flex h-full min-h-0 flex-col">
    <AnalysisChart chartId="hw-pareto" emptyContent={emptyContent} title={m('pareto')} unit={m('count')} size="fill" description={m('paretoNote')} markSelection={markSelection}
      spec={{ kind: 'pareto', items, maxItems: Math.max(1, items.length) }} />
  </div>;
}
/** `title` names the drilled Module type and Motion when this heatmap is the current slot of a «일별» drill (#3046); an added panel keeps the generic title. */
export function EquipmentDaysPanel({ input, verdict, date, title, exclusions, markSelection }: {
  input: HwTimePanelParams; verdict: HtmStatus | null; date: string | null; title?: Text; exclusions?: readonly FilterExclusion[]; markSelection?: AnalysisChartProps['markSelection'];
}) {
  const m = useMessages(N);
  const { lang } = useI18n();
  const { setPage } = usePlatform();
  const setDate = (next: string | null) => setPage({ date: next, [DISTRIBUTION_LINK_KEY]: null });
  const query = useMenuQuery(hwTimeOverview.equipmentDays, input, { enabled: exclusions === undefined });
  return <div className="flex h-full min-h-0 flex-col">
    {date && <div className="shrink-0 px-2 py-1"><ClearChip label={m('date')} value={date.slice(5)} onClear={() => setDate(null)} /></div>}
    {exclusions ? <FilteredPanelNotice exclusions={exclusions} /> :
      <QueryView fill query={query}>{data => <AnalysisChart chartId="hw-equipment-days" emptyContent={<EmptyPanelNotice />} title={title ? title[lang] : m('equipmentDays')} unit={HW_TIME_UNIT[lang]} size="fill" markSelection={markSelection}
        spec={{ kind: 'heatmap', minRowHeight: 24, statusDisplay: 'border', categories: VERDICT_CATEGORIES, xLabels: [...new Set(data.rows.map(row => row.date))].sort(), yLabels: [...new Set(data.rows.map(row => row.equipmentId))],
          cells: data.rows.map(row => ({ x: row.date, y: row.equipmentId, value: row.judgement.value, ...heatmapVerdict(row.judgement, verdict, lang) })),
          valueFormat: value => formatSeconds(value, lang), cellActivation: { on: 'click', onActivate: next => setDate(next === date ? null : next) } }} />}</QueryView>}
  </div>;
}
/** The HTM key of the history's bounds: shown only when the reply carries it; PPID and Recipe only when the bound has them. */
function HtmKeys({ keys }: { keys: readonly HwTimeHtmKey[] }) {
  const m = useMessages(N);
  const unique = [...new Set(keys.map(key => [key.maker, key.model, key.module, key.motion, key.ppid, key.recipe].filter(value => value != null).join(' · ')))];
  if (!unique.length) return null;
  return <ul aria-label={m('htmKey')} className="t-mono mb-3 space-y-1 text-xs">
    {unique.map(key => <li key={key}>{key}</li>)}
  </ul>;
}
export function BoundHistoryPanel({ input }: { input: HwTimePanelParams }) {
  const m = useMessages(N);
  const { lang } = useI18n();
  const query = useMenuQuery(hwTimeOverview.boundHistory, input);
  const seconds = (value: unknown) => {
    if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return String(value ?? '—');
    const number = Number(value);
    return Number.isFinite(number) ? `${formatSeconds(number, lang)} ${HW_TIME_UNIT[lang]}` : String(value);
  };
  return <QueryView fill query={query}>{events => events.length === 0 ? <EmptyPanelNotice /> : <section aria-label={m('syntheticHistory')}><HtmKeys keys={events.flatMap(event => event.htm ? [event.htm] : [])} /><AuditTimeline events={events}
    fields={{ upper: { label: O.upper, format: seconds }, lower: { label: O.lower, format: seconds } }}
    actorName={actor => { const name = events.find(event => event.actor === actor && event.actorName)?.actorName; return name ? formatText(name, lang) : undefined; }} /></section>}</QueryView>;
}
