import type { MenuChartFields } from '@ap/contracts';
import { useI18n, useMenuQuery, type MenuQueryState } from '@ap/kernel';
import { MadeChartFrame, QueryView, type ChartConfigRow, type MadeChartPanel } from '@ap/components';
import { HW_TIME_UNIT, hwTimeOverview, type HwTimeEquipmentDays, type HwTimeMatrix, type HwTimeMatrixParams, type HwTimePanelParams } from '../../endpoints';
import { HW_TIME_CHART_FIELD as F } from '../../chartFields';
import { HW_TIME_CHART_MESSAGES, HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { equipmentDaysDisplay, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { FilteredPanelNotice, PanelNotice } from './PanelNotice';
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

/** The menu's fields with its unit in the reader's language: the declaration's `unit` is one string, so it holds the English symbol. */
const localized = (fields: MenuChartFields, lang: 'ko' | 'en'): MenuChartFields =>
  ({ ...fields, measures: fields.measures.map(measure => ({ ...measure, unit: HW_TIME_UNIT[lang] })) });

/** Reads the rows of a chart made from settings (#2761); `MadeChartFrame` draws them. A saved chart the menu no longer makes never comes here (`reason` of the workspace). */
export function ChartPanel({ chart, matrix, drill, filter }: {
  chart: MadeChartPanel; matrix: MenuQueryState<HwTimeMatrixParams, HwTimeMatrix> | undefined; drill: Drill; filter: HwTimeFilter;
}) {
  const { lang, tx } = useI18n();
  const { kind, measure } = chart;
  const input = chartInput(measure.id, drill);
  // The same eligibility as the equipment × day heatmap: a Module roll-up never includes a Module or Motion the filter leaves out.
  const display = input && equipmentDaysDisplay(input, filter);
  const isLine = kind === 'line';
  const days = useMenuQuery(hwTimeOverview.equipmentDays, input ?? {}, { enabled: display?.kind === 'available' && isLine });
  if (!input) return <PanelNotice title={tx(HW_TIME_CHART_MESSAGES.needsModule)} />;
  if (display?.kind === 'filtered') return <FilteredPanelNotice exclusions={display.exclusions} />;
  if (display?.kind !== 'available') return <PanelNotice title={tx(HW_TIME_CHART_MESSAGES.filtered)} />;
  const made = { ...chart, fields: localized(chart.fields, lang) };
  if (isLine) return <QueryView fill query={days}>{data => <MadeChartFrame chart={made} rows={dayRows(data, measure.id)} />}</QueryView>;
  return matrix ? <QueryView fill query={matrix}>{data => {
    const motion = measure.id === F.motion ? input.drillMotion : undefined;
    const observedEquipment = new Set<string>();
    const rows = matrixRows(data, new Set([input.drillModule])).map(({ equipmentId, observation }) => {
      if (observation) observedEquipment.add(equipmentId);
      return {
        [F.equipment]: equipmentId,
        [measure.id]: (motion ? observation?.motions[motion]?.value : observation?.module.value) ?? null,
      };
    });
    return <MadeChartFrame chart={made} rows={rows} isPointSelectable={point => observedEquipment.has(point.x)} />;
  }}</QueryView> : <PanelNotice title={tx(P.noTypeData)} />;
}
