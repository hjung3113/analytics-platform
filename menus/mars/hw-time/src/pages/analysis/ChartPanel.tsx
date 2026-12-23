import { CHART_PANEL_OUTPUT_KEY, chartFieldMeta, type ChartConfig, type PanelInstance, type ReadChartPanel } from '@ap/contracts';
import { formatText, useI18n, useMenuQuery, type MenuQueryState } from '@ap/kernel';
import { AnalysisChartFrame, CHART_PANEL_CANNOT_DRAW, QueryView, resolveChartConfig, type ChartConfigRow } from '@ap/components';
import { HW_TIME_UNIT, hwTimeOverview, type HwTimeEquipmentDays, type HwTimeMatrix, type HwTimeMatrixParams, type HwTimePanelParams } from '../../endpoints';
import { HW_TIME_CHART_FIELD as F, HW_TIME_CHART_FIELDS } from '../../chartFields';
import { HW_TIME_CHART_MESSAGES, HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { equipmentDaysDisplay, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { EmptyPanelNotice, FilteredPanelNotice, PanelNotice } from './PanelNotice';
import { matrixRows } from './matrixRows';

type Drill = { moduleType: string | null; drillModule: string | null; drillMotion: string | null };
type ChartInput = HwTimePanelParams & { drillModule: string };

/** The drilled population a measure reads, or nothing before the Module step (a Motion measure also needs the Motion). */
function chartInput(measure: string, { moduleType, drillModule, drillMotion }: Drill): ChartInput | undefined {
  if (!moduleType || !drillModule) return undefined;
  if (measure !== F.motion) return { moduleType, drillModule };
  return drillMotion ? { moduleType, drillModule, drillMotion } : undefined;
}

/** One row per equipment and day, at the wall-clock day start. */
function dayRows(data: HwTimeEquipmentDays, measure: string): ChartConfigRow[] {
  return data.rows.map(row => ({ [F.day]: `${row.date}T00:00:00`, [F.equipment]: row.equipmentId, [measure]: row.judgement.value }));
}

/** Field meta with HW Time's unit in the reader's language: the declaration's `unit` is one string, so it holds the English symbol. */
function fieldMeta(lang: 'ko' | 'en') {
  const meta = chartFieldMeta(HW_TIME_CHART_FIELDS, lang);
  for (const { id } of HW_TIME_CHART_FIELDS.measures) {
    const measure = meta[id];
    if (measure) meta[id] = { ...measure, unit: HW_TIME_UNIT[lang] };
  }
  return meta;
}

/**
 * A chart panel made from settings (#2761), given the workspace's `readChartPanel` result. A saved chart the menu no longer makes shows the
 * reason and is kept as saved; a bar publishes its chosen equipment as `<instance id>.selection`, registered by the workspace's
 * `AnalysisSelectionInstances`.
 */
export function ChartPanel({ instance, config, read, matrix, drill, filter }: {
  instance: PanelInstance; config: ChartConfig; read: ReadChartPanel; matrix: MenuQueryState<HwTimeMatrixParams, HwTimeMatrix> | undefined; drill: Drill; filter: HwTimeFilter;
}) {
  const { lang, tx } = useI18n();
  const input = read.status === 'ok' ? chartInput(read.measure.id, drill) : undefined;
  // The same eligibility as the equipment × day heatmap: a Module roll-up never includes a Module or Motion the filter leaves out.
  const display = input && equipmentDaysDisplay(input, filter);
  const isLine = read.status === 'ok' && read.kind === 'line';
  const days = useMenuQuery(hwTimeOverview.equipmentDays, input ?? {}, { enabled: display?.kind === 'available' && isLine });
  if (read.status === 'problem') return <PanelNotice title={tx(read.problem.reason)} />;
  if (!input) return <PanelNotice title={tx(HW_TIME_CHART_MESSAGES.needsModule)} />;
  if (display?.kind === 'filtered') return <FilteredPanelNotice exclusions={display.exclusions} />;
  if (display?.kind !== 'available') return <PanelNotice title={tx(HW_TIME_CHART_MESSAGES.filtered)} />;
  const draw = (rows: readonly ChartConfigRow[], observedEquipment?: ReadonlySet<string>) => {
    if (rows.length === 0) return <EmptyPanelNotice />;
    const meta = fieldMeta(lang);
    const resolved = resolveChartConfig(config, rows, meta, lang);
    if (resolved.status === 'problem') {
      const { field } = resolved.problem;
      return <PanelNotice title={formatText(CHART_PANEL_CANNOT_DRAW, lang, { field: meta[field]?.label ?? field })} />;
    }
    return <AnalysisChartFrame chartId={`hw-${instance.id}`} title={tx(read.title)} summary="quiet" size="fill" {...resolved.frame}
      isPointSelectable={observedEquipment && (point => observedEquipment.has(point.x))}
      analysisSelectionOutput={isLine ? undefined : { panelId: instance.id, instanceId: instance.id, key: CHART_PANEL_OUTPUT_KEY }} />;
  };
  if (isLine) return <QueryView fill query={days}>{data => draw(dayRows(data, read.measure.id))}</QueryView>;
  return matrix ? <QueryView fill query={matrix}>{data => {
    const measure = read.measure.id;
    const motion = measure === F.motion ? input.drillMotion : undefined;
    const observedEquipment = new Set<string>();
    const rows = matrixRows(data, new Set([input.drillModule])).map(({ equipmentId, observation }) => {
      if (observation) observedEquipment.add(equipmentId);
      return {
        [F.equipment]: equipmentId,
        [measure]: (motion ? observation?.motions[motion]?.value : observation?.module.value) ?? null,
      };
    });
    return draw(rows, observedEquipment);
  }}</QueryView> : <PanelNotice title={tx(P.noTypeData)} />;
}
