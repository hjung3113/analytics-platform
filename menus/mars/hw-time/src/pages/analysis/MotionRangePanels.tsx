import { useCallback, useId, useMemo, type ReactNode } from 'react';
import { ArrowDown, Link2, Link2Off, PanelRight, X } from 'lucide-react';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages, type MenuQueryState } from '@ap/kernel';
import { AnalysisChart, AnalysisChartFrame, LoadingBlock, OutcomeView, QueryView, RowAction, type ChartSeries, type HistogramSpec, type PanelWorkspaceLayout, useRowOrderMotion } from '@ap/components';
import { Button, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@ap/ui';
import { HW_TIME_UNIT, type HwTimeMotionDays, type HwTimeRunParams } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES as O, HW_TIME_RANGE_MESSAGES as R, HW_TIME_STEPPED_MESSAGES as S } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { EmptyPanelNotice } from './PanelNotice';
import { isHwTimeMotionDays, summarizeMotionRange, type MotionDateRange } from './motionRangeData';
import { useMotionDistributionLinked, useMotionRangeSelection, useMotionTrendUsesOwnConditions, type MotionRangeLink } from './motionRangeSelection';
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
  const linked = useMotionDistributionLinked(link);
  const LinkIcon = linked ? Link2 : Link2Off;
  const panel = tx(MOTION_ANSWER_PANELS[DISTRIBUTION].title);
  return <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
    <span className="t-caption text-text-secondary">{m('nextAnalysis')}</span>
    <Button type="button" variant="toggle" size="toolbar" aria-pressed={linked} onClick={link.store.toggleDistributionLink}>
      <LinkIcon className="size-3.5" aria-hidden />
      <span className="t-chart-tool">{m(linked ? 'distributionLinked' : 'distributionUnlinked', { panel })}</span>
    </Button>
  </div>;
}

export function FullPeriodTab({ children, linked }: { children: ReactNode; linked: boolean }) {
  const m = useMessages(R);
  return <div className={linked ? "flex h-full min-h-0 flex-col" : "contents"}>
    {linked && <p className="shrink-0 border-b border-border-subtle px-2 py-1 t-caption text-text-secondary break-keep">{m('unrelated')}</p>}
    <div className={linked ? "flex min-h-0 flex-1 flex-col" : "contents"}>{children}</div>
  </div>;
}

export function MotionAnswer({ id, link, query, color, focus, onOpen }: {
  id: AnswerId;
  link: MotionRangeLink;
  query: MenuQueryState<HwTimeRunParams, HwTimeMotionDays>;
  color: ChartSeries['color'];
  focus: string | null;
  onOpen: (equipmentId: string) => void;
}) {
  const response = useMemo(() => {
    const reply = query.response;
    if (reply?.outcome !== 'ok' || isHwTimeMotionDays(reply.data)) return reply;
    return { ...reply, outcome: 'error' as const, data: null, message: 'contract_violation: invalid HW Time motionDays' };
  }, [query.response]);
  // A refresh keeps the old response in the query state. While it runs, show loading in each answer only.
  if (query.status === 'refreshing') return <LoadingBlock />;
  if (response && query.status !== 'idle') {
    return <OutcomeView compact response={response} onRetry={query.refetch}>{data =>
      <MotionAnswerBody {...{ id, link, data, color, focus, onOpen }} />
    }</OutcomeView>;
  }
  return <QueryView fill compact query={query}>{() => null}</QueryView>;
}

type Summary = ReturnType<typeof summarizeMotionRange>;

function MotionAnswerBody({ id, link, data, color, focus, onOpen }: {
  id: AnswerId;
  link: MotionRangeLink;
  data: HwTimeMotionDays;
  color: ChartSeries['color'];
  focus: string | null;
  onOpen: (equipmentId: string) => void;
}) {
  const m = useMessages(R);
  const { lang } = useI18n();
  const linked = useMotionDistributionLinked(id === DISTRIBUTION ? link : undefined);
  const { range, dragUpdate, waiting, trendUsesOwnConditions } = useMotionRangeSelection(linked ? link : undefined);
  // A detached distribution still explains the trend basis without observing range updates.
  const detachedTrendUsesOwnConditions = useMotionTrendUsesOwnConditions(linked ? undefined : link);
  const LinkIcon = linked ? Link2 : Link2Off;
  const basisId = useId();
  const full = useMemo(() => summarizeMotionRange(data, null), [data]);
  const { from, to } = range ?? {};
  const result = useMemo(() => from && to ? summarizeMotionRange(data, { from, to }, full) : full, [data, full, from, to]);
  const count = (value: number) => formatNumber(value, lang, { decimals: 0 });
  if (waiting) return <LoadingBlock />;
  let body: ReactNode = <EmptyPanelNotice />;
  if (result.runs > 0) {
    switch (id) {
      case BREAKDOWN: body = <EquipmentMeans rows={result.rows} color={color} />; break;
      case DISTRIBUTION: body = <RangeDistribution bins={result.bins} full={full.bins} bounds={data.bounds} />; break;
      case EQUIPMENT: body = <EquipmentList rows={result.rows} dragUpdate={dragUpdate} focus={focus} onOpen={onOpen} />; break;
    }
  }
  const label = m(range ? 'linkedRange' : 'entirePeriod');
  const population = m('population', { ...link.target, equipment: count(result.rows.length), runs: count(result.runs) });
  const basis = (linked ? trendUsesOwnConditions : detachedTrendUsesOwnConditions) ? m('queryBasis') : null;
  return <div className="flex h-full min-h-0 flex-col">
    <div data-motion-population="" role="group" aria-label={label} aria-describedby={basis ? basisId : undefined}
      className="flex min-h-6 shrink-0 items-center gap-1.5 border-b border-border-subtle px-2 t-caption text-text-secondary">
      <strong className="flex shrink-0 items-center gap-1 whitespace-nowrap text-text-primary">
        <LinkIcon className={linked ? 'size-3 text-accent-primary' : 'size-3'} aria-hidden />{label}
      </strong>
      <span className="truncate" title={basis ? `${population}\n${basis}` : population}>{population}</span>
      {basis && <span id={basisId} className="sr-only">{basis}</span>}
    </div>
    {body}
  </div>;
}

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
