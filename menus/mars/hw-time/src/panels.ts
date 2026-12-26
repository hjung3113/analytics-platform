import { EQUIPMENT_SELECTION_DIMENSION, type PanelDeclaration } from '@ap/contracts';
import { hwTime, hwTimeOverview, MOTION_EQUIPMENT_KEY } from './endpoints';
import { HW_TIME_ANSWER_LABELS as A, HW_TIME_NEW_PANEL_LABELS as N, HW_TIME_OVERVIEW_LABELS as O, HW_TIME_STEPPED_LABELS as S } from './manifestLabels';

/** HW Time adds two menu-only fields the SDK neither reads nor validates: `kind` (rendered form,
 * for the panel recipe) and `csvExport` (table CSV opt-in shared with the renderer).
 */
export type HwTimePanelDeclaration = PanelDeclaration & { readonly kind?: string; readonly csvExport?: boolean };

export const TREND_RANGE_OUTPUT = { panelId: 'trend', key: 'trendRange' } as const;

const common = ['scopeId', 'time', 'roomNames', 'prcGroup', 'condition', 'selection'] as const;
const checks = [{ key: 'module' }, { key: 'motion' }] as const;
const verdictDisplay = [...checks, { key: 'verdict' }] as const;
const runInputs = { context: common, page: [{ key: 'moduleType', label: O.moduleType }, { key: 'drillModule', label: O.modules }, { key: 'drillMotion', label: O.motions }, { key: 'trend' }] } as const;
// The workspace still uses the availability override for its compound trend target. Lending binds the individual parts.
export const LENT_EQUIPMENT_LABELS = 'equipmentLabels';
const trendInputs = { ...runInputs, page: [
  ...runInputs.page.map(input => input.key === 'trend' ? input : { ...input, required: true }),
] };
/** Run panels that read the same linked population as the scatter: drill plus verdict/date. */
const linkedRunInputs = { ...runInputs, page: [...runInputs.page, { key: 'verdict' }, { key: 'date' }] } as const;
/** The same runs, narrowed to the range picked on the trend. */
const rangedRunInputs = { ...runInputs, page: [...linkedRunInputs.page, { key: TREND_RANGE_OUTPUT.key, selection: 'filter' }] } as const;
const pointAvailability = { requires: [{ anyOf: ['drillModule', 'trend'] }, { anyOf: ['drillMotion', 'trend'] }], disabledReason: S.needsPoint } as const;

/** Menu-owned declarations shared by the manifest and workspace. */
export const panelDeclarations = {
  heatmap: { id: 'heatmap', kind: 'heatmap', title: S.heatmap,
    queryInputs: { context: common, page: [{ key: 'moduleType', required: true }] }, displayInputs: { page: [...verdictDisplay, { key: 'drillMotion' }] },
    outputs: [{ key: 'row', action: 'highlight' }], grain: 'matrixStat', endpoints: [hwTimeOverview.matrix],
    availability: { requires: [{ anyOf: ['moduleType'] }], disabledReason: S.needsType }, pieces: ['AnalysisChart', 'QueryView'] },
  trend: { id: TREND_RANGE_OUTPUT.panelId, kind: 'line', title: S.trend, queryInputs: trendInputs, displayInputs: { page: [...checks, { key: 'date' }] },
    outputs: [{ key: TREND_RANGE_OUTPUT.key, action: 'select', selection: { dimension: 'date', shape: 'range', label: N.date } }],
    display: [{ key: LENT_EQUIPMENT_LABELS }],
    grain: 'dailyStat', endpoints: [hwTimeOverview.runs], availability: pointAvailability,
    pieces: ['SmallMultiplesGrid', 'SegmentedRadio', 'AnalysisChartFrame', 'AnalysisChart', 'FilterLine', 'QueryView'] },
  scatter: { id: 'scatter', kind: 'scatter', title: S.scatter, queryInputs: linkedRunInputs, displayInputs: { page: checks }, outputs: [],
    grain: 'run', endpoints: [hwTimeOverview.runs], availability: pointAvailability, pieces: ['AnalysisChart', 'FilterLine', 'QueryView'] },
  distribution: { id: 'distribution', kind: 'histogram', title: S.distributionCatalog, queryInputs: rangedRunInputs, displayInputs: { page: checks }, outputs: [],
    grain: 'run', endpoints: [hwTimeOverview.distribution, hwTimeOverview.motionDays], availability: pointAvailability, pieces: ['AnalysisChart', 'QueryView'] },
  motionTable: { id: 'motionTable', kind: 'table', csvExport: false, title: S.motionTable,
    queryInputs: { context: common, page: [{ key: 'moduleType' }, { key: 'drillModule', required: true }] }, displayInputs: { page: [{ key: 'motion' }] },
    outputs: [{ key: 'drillMotion', action: 'drill' }, { key: 'trend', action: 'drill' }, { key: 'focus', action: 'highlight' }],
    grain: 'motionStat', endpoints: [hwTimeOverview.motionStats],
    availability: { requires: [{ anyOf: ['drillModule'] }], disabledReason: S.needsModule }, pieces: ['PlatformDataTable', 'RowAction', 'QueryView'] },
  moduleMotions: { id: 'moduleMotions', kind: 'bar-horizontal', title: S.moduleMotions,
    queryInputs: { context: common, page: [{ key: 'moduleType' }] },
    displayInputs: { page: [...verdictDisplay, { key: 'drillModule' }, { key: 'row' }, { key: 'barsSort' }, { key: 'barsGroup' }, { key: 'barsMinMax' }, { key: 'align' }] },
    outputs: [{ key: 'trend', action: 'drill' }, { key: 'row', action: 'highlight' },
      { key: MOTION_EQUIPMENT_KEY, action: 'select', selection: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set', label: { ko: '설비', en: 'Equipment' }, objectKind: 'equipment' } }], grain: 'matrixStat', endpoints: [hwTimeOverview.matrix],
    availability: { requires: [{ anyOf: ['step4'] }], disabledReason: S.needsStep4 }, pieces: ['AnalysisChartFrame', 'PanelOptions', 'PanelOptionChips', 'QueryView'] },
  table: { id: 'table', kind: 'table', csvExport: true, title: S.table,
    queryInputs: { context: common, page: [{ key: 'moduleType' }, { key: 'page' }, { key: 'sort' }, { key: 'focus' },
      { key: MOTION_EQUIPMENT_KEY, selection: 'filter' }] }, displayInputs: { page: checks },
    outputs: [{ key: 'moduleType', action: 'drill' }, { key: 'drillMotion', action: 'drill' }, { key: 'drillModule', action: 'drill' },
      { key: 'row', action: 'highlight' }, { key: 'trend', action: 'drill' }, { key: 'focus', action: 'highlight' }, { key: 'page', action: 'page' }, { key: 'sort', action: 'sort' }],
    grain: 'rootAggregate', endpoints: [hwTime.levelRows, hwTime.tableRows, hwTime.exportRows, hwTime.trend, hwTimeOverview.runRows], pieces: ['PlatformDataTable', 'RowAction', 'DetailDrawer', 'QueryView', 'StateMessage'] },
  donut: { id: 'donut', kind: 'donut', title: N.donut, queryInputs: { context: common, page: [{ key: 'moduleType' }] }, displayInputs: { page: [...checks, { key: 'verdict' }] },
    outputs: [{ key: 'verdict', action: 'verdict' }], grain: 'matrixStat', endpoints: [hwTimeOverview.matrix], pieces: ['AnalysisChart:donut', 'QueryView'] },
  pareto: { id: 'pareto', kind: 'pareto', title: N.pareto, queryInputs: { context: common, page: [{ key: 'moduleType' }] }, displayInputs: { page: checks },
    outputs: [], grain: 'matrixStat', endpoints: [hwTimeOverview.matrix], pieces: ['AnalysisChart:pareto', 'QueryView'] },
  equipmentDays: { id: 'equipmentDays', kind: 'heatmap', title: N.equipmentDays,
    queryInputs: { context: common, page: [{ key: 'moduleType' }, { key: 'drillModule' }, { key: 'drillMotion' }] }, displayInputs: { page: [{ key: 'verdict' }] },
    outputs: [{ key: 'date', action: 'date' }], grain: 'equipmentDay', endpoints: [hwTimeOverview.equipmentDays], pieces: ['AnalysisChart:heatmap', 'QueryView'] },
  boundHistory: { id: 'boundHistory', kind: 'audit', title: N.boundHistory,
    queryInputs: { context: common, page: [{ key: 'moduleType' }, { key: 'drillModule' }, { key: 'drillMotion' }] }, displayInputs: {},
    outputs: [], grain: 'auditEvent', endpoints: [hwTimeOverview.boundHistory], pieces: ['AuditTimeline', 'QueryView'] },
} as const satisfies Readonly<Record<string, HwTimePanelDeclaration>>;

const answer = { queryInputs: rangedRunInputs, displayInputs: { page: checks }, outputs: [], endpoints: [hwTimeOverview.motionDays], availability: pointAvailability } as const;
/**
 * The answers beside the linked trend. The manifest declares them, so the platform knows they read the range. They are drawn by the layout alone:
 * «패널 추가», pins, slots and recipes list `panelDeclarations` only.
 */
export const answerDeclarations = {
  'motion-breakdown': { ...answer, id: 'motion-breakdown', kind: 'bar-horizontal', title: A.breakdown, grain: 'run', pieces: ['AnalysisChartFrame'] },
  'motion-distribution': { ...answer, id: 'motion-distribution', kind: 'histogram', title: A.linkedDistribution, grain: 'run', pieces: ['AnalysisChart'] },
  'motion-equipment': { ...answer, id: 'motion-equipment', kind: 'table', title: A.equipmentList, grain: 'run', pieces: ['Table', 'RowAction'] },
} as const satisfies Readonly<Record<string, HwTimePanelDeclaration>>;
