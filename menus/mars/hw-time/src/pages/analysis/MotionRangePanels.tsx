import { useCallback, useMemo } from 'react';
import { AlertTriangle, ArrowDown, Link2, Link2Off, PanelRight, X } from 'lucide-react';
import { formatNumber, readQueryRecovery } from '@ap/contracts';
import { errorGuidance, useI18n, useMessages, type MenuQueryState } from '@ap/kernel';
import { AnalysisChart, AnalysisChartFrame, LoadingBlock, OutcomeView, QueryView, RowAction, StateMessage, type ChartSeries, type HistogramSpec, type PanelWorkspaceLayout, useRowOrderMotion } from '@ap/components';
import { Button, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@ap/ui';
import { HW_TIME_UNIT, type HwTimeMotionDays, MOTION_EQUIPMENT_KEY, type HwTimeRunParams, type HwTimeRunSelection } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES as O, HW_TIME_RANGE_MESSAGES as R, HW_TIME_STEPPED_MESSAGES as S } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { EmptyPanelNotice } from './PanelNotice';
import { isHwTimeMotionDays, summarizeMotionRange, type MotionDateRange } from './motionRangeData';
import { useMotionRangeSelection, type MotionRangeLink } from './motionRangeSelection';
import { DEFAULT_TREND_SHARE, DEFAULT_TREND_SLOT } from './stepped';

export const MOTION_ANSWERS = ['motion-breakdown', 'motion-distribution', 'motion-equipment'] as const;
const [BREAKDOWN, DISTRIBUTION, EQUIPMENT] = MOTION_ANSWERS;
type AnswerId = typeof MOTION_ANSWERS[number];

export const MOTION_ANSWER_PANELS = {
  [BREAKDOWN]: { title: R.breakdown, minWidth: 165 },
  [DISTRIBUTION]: { title: R.linkedDistribution, minWidth: 145 },
  [EQUIPMENT]: { title: R.equipmentList, minWidth: 180 },
};

export function motionLayout(extras: readonly string[], { compact }: { compact: boolean }): PanelWorkspaceLayout {
  const tabs = extras.filter(id => id !== 'trend');
  const top: PanelWorkspaceLayout = compact
    ? { type: 'branch', dir: 'row', sizes: [49, 51], children: [
      { type: 'group', panels: [BREAKDOWN, DISTRIBUTION, 'tree'] },
      { type: 'group', panels: [EQUIPMENT, 'previous', 'current', ...tabs] },
    ] }
    : { type: 'branch', dir: 'row', sizes: [20, 25, 23, 32], children: [
      { type: 'group', panels: ['tree', 'previous'] },
      { type: 'group', panels: [BREAKDOWN, 'current'] },
      { type: 'group', panels: [DISTRIBUTION, ...tabs] },
      { type: 'group', panels: [EQUIPMENT] },
    ] };
  return { type: 'branch', dir: 'column', sizes: [100 - DEFAULT_TREND_SHARE, DEFAULT_TREND_SHARE], children: [
    top, { type: 'group', panels: [DEFAULT_TREND_SLOT] },
  ] };
}

function displayRange(range: MotionDateRange | null, full: string) {
  if (!range) return full;
  if (range.from === range.to) return range.from.slice(5);
  if (range.from.slice(0, 4) !== range.to.slice(0, 4)) return `${range.from} → ${range.to}`;
  return `${range.from.slice(5)} → ${range.to.slice(5)}`;
}

export function MotionRangeControl({ link }: { link: MotionRangeLink }) {
  const m = useMessages(R);
  const { range } = useMotionRangeSelection(link);
  return <div className="flex shrink-0 items-center gap-1">
    <span data-motion-range="" className="t-caption tabular text-text-primary">{displayRange(range, m('entirePeriod'))}</span>
    <Button type="button" variant="ghost" size="icon-xs" disabled={!range && !link.brush} aria-label={m('rangeClear')} onClick={() => {
      link.store.setLocal(null);
      if (link.brush) link.clearBrush();
    }}><X className="size-3" aria-hidden /></Button>
  </div>;
}

export function MotionDistributionLinkControl({ link }: { link: MotionRangeLink }) {
  const m = useMessages(R);
  const { tx } = useI18n();
  const linked = link.distributionLinked;
  const LinkIcon = linked ? Link2 : Link2Off;
  const panel = tx(MOTION_ANSWER_PANELS[DISTRIBUTION].title);
  return <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
    <span className="t-caption text-text-secondary">{m('nextAnalysis')}</span>
    <Button type="button" variant="toggle" size="toolbar" aria-pressed={linked} onClick={link.toggleDistributionLink}>
      <LinkIcon className="size-3.5" aria-hidden />
      <span className="t-chart-tool">{m(linked ? 'distributionLinked' : 'distributionUnlinked', { panel })}</span>
    </Button>
  </div>;
}

type MotionDaysParams = HwTimeRunParams & Pick<HwTimeRunSelection, typeof MOTION_EQUIPMENT_KEY>;
export type MotionDaysQuery = MenuQueryState<MotionDaysParams, HwTimeMotionDays>;

export function useMotionPopulation(query: MotionDaysQuery, link?: MotionRangeLink) {
  const { range, dragUpdate, waiting, failure } = useMotionRangeSelection(link);
  const response = useMemo(() => {
    const reply = query.response;
    if (reply?.outcome !== 'ok' || isHwTimeMotionDays(reply.data)) return reply;
    return { ...reply, outcome: 'error' as const, data: null, message: 'contract_violation: invalid HW Time motionDays' };
  }, [query.response]);
  const loading = waiting || query.showingPrevious || query.status === 'loading' || query.status === 'refreshing';
  const data = !loading && !failure && response?.outcome === 'ok' ? response.data : null;
  const full = useMemo(() => data ? summarizeMotionRange(data, null) : undefined, [data]);
  const { from, to } = range ?? {};
  const result = useMemo(() => from && to && data ? summarizeMotionRange(data, { from, to }, full) : full, [data, full, from, to]);
  return {
    range, dragUpdate, response: loading ? null : response, loading, failure, data, full, result,
    runs: result?.runs ?? (response?.outcome === 'empty' && !loading && !failure ? 0 : undefined),
    equipment: result?.rows.length ?? (response?.outcome === 'empty' && !loading && !failure ? 0 : undefined),
  };
}

export function MotionAnswer({ id, link, query, color, focus, onOpen }: {
  id: AnswerId;
  link?: MotionRangeLink;
  query: MotionDaysQuery;
  color: ChartSeries['color'];
  focus: string | null;
  onOpen: (equipmentId: string) => void;
}) {
  const { response, loading, failure, data, result, full, dragUpdate } = useMotionPopulation(query, link);
  if (failure) return <MotionRangeFailure failure={failure} />;
  if (loading) return <LoadingBlock />;
  if (!response) return <QueryView fill compact query={query}>{() => null}</QueryView>;
  return <OutcomeView compact response={response} onRetry={query.refetch}>{() => {
    if (!result?.runs || !data || !full) return <EmptyPanelNotice />;
    switch (id) {
      case BREAKDOWN: return <EquipmentMeans rows={result.rows} color={color} />;
      case DISTRIBUTION: return <RangeDistribution bins={result.bins} full={full.bins} bounds={data.bounds} />;
      case EQUIPMENT: return <EquipmentList rows={result.rows} dragUpdate={dragUpdate} focus={focus} onOpen={onOpen} />;
    }
  }}</OutcomeView>;
}

export function MotionRangeFailure({ failure: { response, refetch } }: {
  failure: NonNullable<ReturnType<typeof useMotionRangeSelection>['failure']>;
}) {
  const { t } = useI18n();
  const retry = <Button type="button" size="sm" variant="secondary" onClick={refetch}>{t('retry')}</Button>;
  if (!response) return <StateMessage compact tone="danger" icon={<AlertTriangle className="size-4" aria-hidden />}
    title={t('stateError')} action={retry} />;
  const recovery = readQueryRecovery(response.recovery);
  const guidance = errorGuidance(response.message);
  const retryInOutcome = (response.outcome === 'error' || response.outcome === 'timeout') && recovery?.retryable === true
    && recovery.maxHours === undefined && !recovery.affectedEquipmentIds && !recovery.authorizedEquipmentIds
    && !guidance.blocked && guidance.label !== 'sharedOutcomeCannotAggregate';
  return <>
    <OutcomeView compact response={response} onRetry={refetch}>{() => null}</OutcomeView>
    {!retryInOutcome && <div className="px-3 pb-3">{retry}</div>}
  </>;
}

type Summary = ReturnType<typeof summarizeMotionRange>;

const MEAN_ROW_PITCH = 28;
const MEAN_PLOT_MIN = 180;

function EquipmentMeans({ rows, color }: { rows: Summary['rows']; color: ChartSeries['color'] }) {
  const m = useMessages(R);
  const o = useMessages(O);
  const { lang } = useI18n();
  const unit = HW_TIME_UNIT[lang];
  const average = o('average');
  const format = useCallback((value: number) => formatSeconds(value, lang), [lang]);
  const series = useMemo<ChartSeries[]>(() => [{ id: 'equipment-mean', name: average, kind: 'bar', color,
    points: rows.map(row => [row.equipmentId, row.mean]) }], [average, color, rows]);
  const labels = useMemo(() => new Map(rows.map(row => [row.equipmentId, `${format(row.mean)} ${unit}`])), [format, rows, unit]);
  return <AnalysisChartFrame chartId="hw-motion-breakdown" title={m('breakdown')} series={series} unit={unit} xType="category"
    valueFormat={format} orientation="horizontal" size="fill" fillMin={MEAN_PLOT_MIN} summary="quiet" legend={false} markContinuity
    horizontal={{ rowLabels: { name: average, text: id => labels.get(id) }, rowLabelWidth: 'auto', rowPitch: MEAN_ROW_PITCH }} />;
}

function RangeDistribution({ bins, full, bounds }: { bins: Summary['bins']; full: Summary['bins']; bounds: HwTimeMotionDays['bounds'] }) {
  const s = useMessages(S);
  const { lang, tx } = useI18n();
  const unit = HW_TIME_UNIT[lang];
  const spec: HistogramSpec = {
    kind: 'histogram', bins, xUnit: unit, xLabel: s('distributionX'), markContinuity: true,
    yMax: Math.max(0, ...full.map(bin => bin.count)),
    referenceLines: [
      ...(bounds.lower === null ? [] : [{ id: 'htm-lower', value: bounds.lower, label: s('distributionLower', { value: String(bounds.lower) }), tone: 'warning' as const }]),
      ...(bounds.upper === null ? [] : [{ id: 'htm-upper', value: bounds.upper, label: s('distributionUpper', { value: String(bounds.upper) }), tone: 'danger' as const }]),
    ],
  };
  return <AnalysisChart chartId="hw-motion-distribution" title={tx(MOTION_ANSWER_PANELS[DISTRIBUTION].title)} unit={s('distributionCount')}
    spec={spec} size="fill" toolsReveal="always" />;
}

function EquipmentList({ rows, focus, onOpen, dragUpdate }: { rows: Summary['rows']; focus: string | null; onOpen: (id: string) => void; dragUpdate?: object }) {
  const m = useMessages(R);
  const o = useMessages(O);
  const { lang } = useI18n();
  const delta = useMemo(() => new Intl.NumberFormat(lang, { minimumFractionDigits: 3, maximumFractionDigits: 3, signDisplay: 'exceptZero' }), [lang]);
  const keys = useMemo(() => rows.map(row => row.equipmentId), [rows]);
  const body = useRowOrderMotion(keys, { dragUpdate });
  return <div className="scrollbar-panel min-h-0 overflow-auto">
    <Table density="compact">
      <TableCaption srOnly>{m('equipmentList')}</TableCaption>
      <TableHeader className="sticky top-0 z-10"><TableRow>
        <TableHead scope="col">{o('equipment')}</TableHead>
        <TableHead scope="col" align="end">{m('runCount')}</TableHead>
        <TableHead scope="col" align="end" aria-sort="descending"><span className="inline-flex items-center gap-1">{o('average')} ({HW_TIME_UNIT[lang]})<ArrowDown className="size-3" aria-hidden /></span></TableHead>
        <TableHead scope="col" align="end" className="whitespace-normal">{m('fullPeriodDelta', { unit: HW_TIME_UNIT[lang] })}</TableHead>
      </TableRow></TableHeader>
      <TableBody ref={body}>{rows.map(({ equipmentId, mean, count, delta: difference }) => <TableRow key={equipmentId} current={focus === equipmentId}>
        <TableCell className="whitespace-nowrap"><RowAction compact={false} textLink="primary" icon={PanelRight} text={equipmentId}
          label={m('equipmentDetails', { equipment: equipmentId })} onClick={() => onOpen(equipmentId)} /></TableCell>
        <TableCell align="end">{formatNumber(count, lang, { decimals: 0 })}</TableCell>
        <TableCell align="end">{formatSeconds(mean, lang)}</TableCell>
        <TableCell align="end" className="whitespace-nowrap">{delta.format(difference)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}
