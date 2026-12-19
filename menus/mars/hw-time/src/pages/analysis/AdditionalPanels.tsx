import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n, useMenuQuery, useMessages } from '@ap/kernel';
import { PlatformDataTable, QueryView, RowAction, usePanelPreview, type AnalysisChartProps, type PlatformColumn } from '@ap/components';
import { StatusBadge } from '@ap/ui';
import { ChartScatter } from 'lucide-react';
import { HW_TIME_UNIT, MOTION_EQUIPMENT_KEY, hwTimeOverview, type HtmStatus, type HwTimeMotionStats } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES, HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { panelDeclarations, TREND_RANGE_OUTPUT } from '../../panels';
import { formatSeconds, missingText } from '../../shared/format';
import { htmStatusText, htmStatusView } from '../../shared/htm';
import { resolveTrendTarget } from '../../shared/hierarchy';
import type { HwTimeFilter } from '../../shared/useHwTimeFilter';
import { RunPanel } from './RunPanel';
import type { MotionRangeLink, TrendQuery } from './motionRangeSelection';
import { EmptyPanelNotice, FilteredPanelNotice, PanelNotice, filterExclusion } from './PanelNotice';

const NO_MOTIONS: readonly string[] = [];

type MotionRow = HwTimeMotionStats['rows'][number];
function MotionTable({ data, filter, moduleId, motionId, onMotion }: { data: HwTimeMotionStats; filter: HwTimeFilter; moduleId: string; motionId: string | null; onMotion: (motionId: string) => void }) {
  const m = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const { lang } = useI18n();
  const preview = usePanelPreview();
  const rows = useMemo(() => data.rows.filter(row => filter.motions.includes(row.motion)), [data.rows, filter.motions]);
  // Stable columns keep the focused Motion link mounted across the drill write (a new cell function remounts it).
  const drill = useRef(onMotion);
  useEffect(() => { drill.current = onMotion; }, [onMotion]);
  const columns = useMemo<PlatformColumn<MotionRow>[]>(() => {
    const valueText = (value: number | null) => value === null ? missingText(lang) : `${formatSeconds(value, lang)} ${HW_TIME_UNIT[lang]}`;
    return [
    // The Motion name is the drill link (no separate action column), so the four columns fit the half-width panel at 1280 wide.
    { id: 'motion', header: m('motions'), value: row => row.motion, hideable: false, size: 100,
      cell: row => preview ? row.motion : <RowAction compact={false} textLink="primary" icon={ChartScatter} label={m('viewRuns', { motion: row.motion })} text={row.motion} onClick={() => drill.current(row.motion)} /> },
    { id: 'average', header: m('average'), value: row => row.judgement.value, cell: row => valueText(row.judgement.value), align: 'right', size: 72 },
    { id: 'bounds', header: m('bounds'), size: 124, cell: row => row.judgement.lower === null && row.judgement.upper === null ? missingText(lang)
      : `${row.judgement.lower === null ? '' : formatSeconds(row.judgement.lower, lang)} ~ ${row.judgement.upper === null ? '' : formatSeconds(row.judgement.upper, lang)} ${HW_TIME_UNIT[lang]}` },
    { id: 'status', header: m('status'), size: 116, cell: row => {
      const status = htmStatusView(row.judgement, lang);
      return <StatusBadge tone={status?.tone ?? 'success'}>{htmStatusText(row.judgement, lang)}</StatusBadge>;
    } },
  ]; }, [m, lang, preview]);
  const title = m('table', { module: moduleId });
  if (data.rows.length === 0) return <EmptyPanelNotice />;
  return <PlatformDataTable title={title} ariaLabel={title} columns={columns} rows={rows} getRowId={row => row.motion}
      activeRowId={motionId} preferenceKey="hw-time-overview:motions:v1" pageSize={10} />;
}


export function MotionTablePanel({ moduleId, filter, onMotion }: { moduleId: string; filter: HwTimeFilter; onMotion: (motion: string) => void }) {
  const { tx } = useI18n();
  const type = filter.moduleType;
  const exclusion = type && filterExclusion(filter, type.id, moduleId, null);
  const query = useMenuQuery(hwTimeOverview.motionStats, { moduleType: type?.id ?? '', drillModule: moduleId }, { enabled: type !== undefined });
  if (!type) return <PanelNotice title={tx(P.noTypeData)} />;
  if (exclusion) return <FilteredPanelNotice exclusions={exclusion} />;
  return <QueryView query={query}>{data => <MotionTable data={data} filter={filter} moduleId={moduleId} motionId={null}
    onMotion={onMotion} />}</QueryView>;
}
type RunQueryPanelProps = {
  kind: 'trend' | 'scatter'; target: string; filter: HwTimeFilter; verdict?: HtmStatus | null; date?: string | null;
  equipmentSelectionInstanceId?: string; sharedTrendQuery?: TrendQuery; motionLink?: MotionRangeLink; defaultOverlay?: boolean;
  markSelection?: AnalysisChartProps['markSelection'];
  trendSlot?: string;
  /** Why this panel does not follow the selection. It stays on the last line in every query state and shares it with «다음 분석». */
  selectionNotice?: ReactNode;
};

export function RunQueryPanel(props: RunQueryPanelProps) {
  const { target, filter } = props;
  const { tx } = useI18n();
  const [nextAnalysisTarget, setNextAnalysisTarget] = useState<HTMLDivElement | null>(null);
  const resolved = resolveTrendTarget(filter.types, target, filter.moduleType?.id);
  const ownsLastLine = props.selectionNotice !== undefined;
  const body = resolved ? <ResolvedRunQueryPanel {...props} resolved={resolved} nextAnalysisTarget={ownsLastLine ? nextAnalysisTarget : undefined} />
    : <PanelNotice title={tx(P.noTarget)} />;
  if (!ownsLastLine) return body;
  return <div className="flex h-full min-h-0 flex-col">
    <div className="min-h-0 flex-1">{body}</div>
    <div className="flex shrink-0 flex-wrap items-center">
      {props.selectionNotice}
      <div ref={setNextAnalysisTarget} className="ml-auto *:border-t-0 *:py-0.5" />
    </div>
  </div>;
}

function ResolvedRunQueryPanel({ kind, target, filter, verdict, date, equipmentSelectionInstanceId, sharedTrendQuery, motionLink, defaultOverlay, markSelection, trendSlot, nextAnalysisTarget,
  resolved: { type, moduleId, motionId } }: RunQueryPanelProps & { resolved: NonNullable<ReturnType<typeof resolveTrendTarget>>; nextAnalysisTarget?: HTMLDivElement | null }) {
  const preview = usePanelPreview();
  const panelQuery = useMenuQuery(hwTimeOverview.runs, { moduleType: type.id, drillModule: moduleId, drillMotion: motionId,
    ...(kind === 'scatter' && verdict ? { verdict } : {}), ...(kind === 'scatter' && date ? { date } : {}) }, { enabled: !sharedTrendQuery });
  const query = sharedTrendQuery ?? panelQuery;
  const checks = filter.selectionFor(type.id);
  const moduleMotions = checks.motionsByModule.get(moduleId) ?? NO_MOTIONS;
  const exclusion = filterExclusion(filter, type.id, moduleId, motionId);
  const hidden = exclusion !== undefined;
  const trendOutput = preview || query.showingPrevious ? null : TREND_RANGE_OUTPUT;
  // Use the existing equipment channel without reporting availability on behalf of its publishing instance.
  const equipmentOutput = equipmentSelectionInstanceId === undefined ? undefined
    : { panelId: panelDeclarations.moduleMotions.id, key: MOTION_EQUIPMENT_KEY, instanceId: equipmentSelectionInstanceId };
  // The caller's last line stays visible under a filter exclusion; the actions of the hidden chart must not.
  const chartTarget = hidden && nextAnalysisTarget !== undefined ? null : nextAnalysisTarget;
  return <>{exclusion && <FilteredPanelNotice exclusions={exclusion} />}<div hidden={hidden} className={hidden ? 'hidden' : 'flex h-full min-h-0 flex-col'}>
    <QueryView fill query={query}>{(data, _response, { stale }) => <RunPanel key={`${target}/${query.completedAt}`} kind={kind} data={data} moduleId={moduleId} motionId={motionId} motions={moduleMotions} date={kind === 'trend' ? date : undefined}
      analysisSelectionOutput={kind === 'trend' ? trendOutput : undefined} equipmentSelectionOutput={equipmentOutput} selectionDisabled={stale}
      motionLink={motionLink} defaultOverlay={defaultOverlay} markSelection={markSelection} trendAddress={trendSlot === undefined ? undefined : [trendSlot, target]} nextAnalysisTarget={chartTarget} />}</QueryView>
  </div></>;
}

