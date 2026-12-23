/**
 * Contract-only test menu over the `interval-steps` dataset: subjects have runs, runs have a quantity and an elapsed time.
 * Declarations and labels only (`contractOnly.test.ts` enforces it). What cannot be declared is not written here; the ability baseline records it.
 */
import { ListTree } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, sortRows, type AnalysisSelection, type PageConditionGroupedOptionsResponse, type PanelDeclaration, type Text } from '@ap/contracts';
import { useAnalysisSelectionInputs, useDrill, screenModule, useI18n, useMenuFetch, useMenuQuery, usePageParams, type PlatformMenuEntry } from '@ap/kernel';
import {
  AnalysisChartFrame, DataTrustIndicator, DeclaredWorkspace, DrillLayout, MadeChartFrame, panelSlots, PlatformDataTable, PlatformPage, QueryView, usePageConditionOptionsLoader,
  type ChartSeries, type MadeChartPanel, type PanelOption, type PanelOptionValues, type PlatformColumn,
} from '@ap/components';

const MENU_ID = 'interval-steps-sample';
const PERMISSION = menuPermission('analytics:view');
const CONTEXT = { time: 'apply' } as const;

export type SubjectRow = { subjectKey: string; quantity: number };
/** `units` is the denominator of `secondsPerUnit`: the quantity of the runs that have an end. */
export type PerUnitRow = { subjectKey: string; units: number; secondsPerUnit: number | null };
export type DayRow = { day: string; quantity: number };
/** One row per subject, and per day when `perDay` asks. A day without runs is a quantity of 0 and an unknown ratio. */
export type PartRow = { subjectKey: string; day?: string; quantity: number; secondsPerUnit: number | null };
export type RunListRow = { runId: string; subjectKey: string; startAt: string; quantity: number; elapsedSeconds: number | null };
export type RunParams = { subject?: string; runs?: readonly string[]; subjects?: readonly string[]; days?: readonly [from: string, to: string] };

const common = { menuId: MENU_ID, permission: PERMISSION, requiresScope: true, context: CONTEXT, requiredContext: ['time'], kinds: ['collection', 'coverage'], mergeTimeDomain: false } as const;
const runKeys = { subject: true, runs: true, subjects: true, days: true } as const;
export const intervalSteps = {
  options: defineEndpoint<Record<never, true>, PageConditionGroupedOptionsResponse>({ ...common, id: 'intervalSteps.options', paramKeys: {} }),
  bySubject: defineEndpoint<RunParams, { rows: SubjectRow[] }>({ ...common, id: 'intervalSteps.bySubject', paramKeys: runKeys }),
  perUnit: defineEndpoint<RunParams, { rows: PerUnitRow[] }>({ ...common, id: 'intervalSteps.perUnit', paramKeys: runKeys }),
  byRun: defineEndpoint<RunParams, { rows: RunListRow[] }>({ ...common, id: 'intervalSteps.byRun', paramKeys: runKeys }),
  byDay: defineEndpoint<RunParams, { rows: DayRow[] }>({ ...common, id: 'intervalSteps.byDay', paramKeys: runKeys }),
  parts: defineEndpoint<RunParams & { perDay: boolean }, { rows: PartRow[] }>({ ...common, id: 'intervalSteps.parts', paramKeys: { ...runKeys, perDay: true } }),
  exportRows: defineEndpoint<RunParams, RunListRow[]>({ ...common, id: 'intervalSteps.exportRows', paramKeys: runKeys, limits: { maxRows: 1000 } }),
  runs: defineEndpoint<RunParams, { rows: RunListRow[]; total: number }>({ ...common, id: 'intervalSteps.runs', paramKeys: runKeys }),
} as const;

const L = {
  menu: { ko: '구간 견본', en: 'Interval sample' },
  subject: { ko: '대상', en: 'Subject' },
  run: { ko: '실행', en: 'Run' },
  day: { ko: '날짜', en: 'Day' },
  quantity: { ko: '수량', en: 'Quantity' },
  perUnit: { ko: '개당 시간', en: 'Time per unit' },
  units: { ko: '끝난 수량', en: 'Finished quantity' },
  start: { ko: '시작', en: 'Start' },
  elapsed: { ko: '걸린 시간', en: 'Elapsed' },
  bySubject: { ko: '대상별 수량', en: 'Quantity by subject' },
  byDay: { ko: '일별 수량', en: 'Quantity by day' },
  runs: { ko: '실행 목록', en: 'Runs' },
  allRuns: { ko: '전체 실행', en: 'All runs' },
  order: { ko: '정렬', en: 'Order' },
  byName: { ko: '이름순', en: 'By name' },
  byQuantity: { ko: '수량 큰 순', en: 'Largest quantity first' },
} satisfies Record<string, Text>;

const SUBJECTS = { panelId: 'by-subject', key: 'pickedSubject' } as const;
const DAYS = { panelId: 'by-day', key: 'pickedDays' } as const;
const BASIS_KEY = 'subjectBasis';
const DAY_BASIS = 'day';
const ORDER: PanelOption = { id: 'order', kind: 'choice', pageKey: 'subjectOrder', label: L.order, default: 'name', choices: [{ value: 'name', label: L.byName }, { value: 'quantity', label: L.byQuantity }] };
const context = ['scopeId', 'time'] as const;
const narrowed = [{ key: 'subject' }, { key: 'run' }] as const;

const intervalStepsPanels = {
  bySubject: { id: SUBJECTS.panelId, title: L.bySubject, queryInputs: { context, page: narrowed }, displayInputs: { page: [{ key: ORDER.pageKey }] }, grain: 'subject', endpoints: [intervalSteps.bySubject, intervalSteps.byRun, intervalSteps.byDay],
    outputs: [{ key: SUBJECTS.key, action: 'select', selection: { dimension: 'subject', shape: 'set', label: L.subject, drillLevel: 'subject' } }] },
  byDay: { id: DAYS.panelId, title: L.byDay, queryInputs: { context, page: narrowed }, displayInputs: {}, grain: 'day', endpoints: [intervalSteps.byDay],
    outputs: [{ key: DAYS.key, action: 'select', selection: { dimension: 'day', shape: 'range', label: L.day } }] },
  perUnit: { id: 'per-unit', title: L.perUnit, queryInputs: { context, page: [...narrowed, { key: DAYS.key, selection: 'filter' }] }, displayInputs: {}, grain: 'subject', endpoints: [intervalSteps.perUnit], outputs: [] },
  runs: { id: 'runs', title: L.runs, queryInputs: { context, page: [...narrowed, { key: SUBJECTS.key, selection: 'filter' }, { key: DAYS.key, selection: 'filter' }] }, displayInputs: {},
    grain: 'run', endpoints: [intervalSteps.runs, intervalSteps.exportRows], outputs: [] },
  allRuns: { id: 'all-runs', title: L.allRuns, queryInputs: { context, page: narrowed }, displayInputs: {}, grain: 'run', endpoints: [intervalSteps.runs], outputs: [] },
} as const satisfies Readonly<Record<string, PanelDeclaration>>;

const columns = (tx: (text: Text) => string): PlatformColumn<RunListRow>[] => [
  { id: 'runId', header: tx(L.run), value: row => row.runId, sortable: true },
  { id: 'subjectKey', header: tx(L.subject), value: row => row.subjectKey, sortable: true },
  { id: 'startAt', header: tx(L.start), value: row => row.startAt, sortable: true },
  { id: 'quantity', header: tx(L.quantity), value: row => row.quantity, sortable: true },
  { id: 'elapsedSeconds', header: tx(L.elapsed), value: row => row.elapsedSeconds, sortable: true },
];
const selectionParams = (selection: AnalysisSelection): RunParams => selection.shape === 'set' ? { subjects: selection.values } : { days: [selection.from, selection.to] };

function useNarrowing(): RunParams {
  const subject = useDrill().levels.find(level => level.key === 'subject')?.value;
  const runs = usePageParams('run');
  return { ...(subject ? { subject } : {}), ...(runs.length ? { runs } : {}) };
}
const series = (name: string, points: [string, number | null][]): ChartSeries[] => [{ id: 'value', name, color: 'chart-series-1', points }];

function BySubject({ order }: PanelOptionValues) {
  const { tx } = useI18n();
  const sorting = order === 'quantity' ? [{ id: 'quantity', desc: true }] : [];
  const params = useNarrowing();
  const level = useDrill().levels.find(item => item.key === 'subject');
  const drilled = params.subject !== undefined && level?.basis !== DAY_BASIS;
  const byDay = params.subject !== undefined && level?.basis === DAY_BASIS;
  const days = useMenuQuery(intervalSteps.byDay, params, byDay);
  const subjects = useMenuQuery(intervalSteps.bySubject, params, params.subject === undefined);
  const runs = useMenuQuery(intervalSteps.byRun, params, drilled);
  const source = { endpoint: intervalSteps.runs, params: selectionParams, columns: columns(tx), getRowId: (row: RunListRow) => row.runId, maxRows: 200 };
  if (byDay) return <QueryView query={days} widgetName={tx(L.bySubject)}>{data => <AnalysisChartFrame chartId="interval-subject-days" title={tx(L.bySubject)} unit="ea" xType="category" reaggregation="sum"
    series={series(tx(L.quantity), data.rows.map(row => [row.day, row.quantity]))} />}</QueryView>;
  return drilled
    ? <QueryView query={runs} widgetName={tx(L.bySubject)}>{data => <AnalysisChartFrame chartId="interval-runs" title={tx(L.bySubject)} unit="ea" xType="category" reaggregation="sum"
      series={series(tx(L.quantity), sortRows(data.rows, sorting).map(row => [row.runId, row.quantity]))} />}</QueryView>
    : <QueryView query={subjects} widgetName={tx(L.bySubject)}>{data => <AnalysisChartFrame chartId="interval-subjects" title={tx(L.bySubject)} unit="ea" xType="category" reaggregation="sum"
      series={series(tx(L.quantity), sortRows(data.rows, sorting).map(row => [row.subjectKey, row.quantity]))}
      analysisSelectionOutput={SUBJECTS} nextAnalysis nextAnalysisRows={source} />}</QueryView>;
}
function ByDay() {
  const { tx } = useI18n();
  const query = useMenuQuery(intervalSteps.byDay, useNarrowing());
  const source = { endpoint: intervalSteps.runs, params: selectionParams, columns: columns(tx), getRowId: (row: RunListRow) => row.runId, maxRows: 200 };
  return <QueryView query={query} widgetName={tx(L.byDay)}>{data => <AnalysisChartFrame chartId="interval-days" title={tx(L.byDay)} unit="ea" xType="category" reaggregation="sum"
    series={series(tx(L.quantity), data.rows.map(row => [row.day, row.quantity]))}
    analysisSelectionOutput={DAYS} nextAnalysis nextAnalysisRows={source} />}</QueryView>;
}
const PER_UNIT_COLUMNS = (tx: (text: Text) => string): PlatformColumn<PerUnitRow>[] => [
  { id: 'subjectKey', header: tx(L.subject), value: row => row.subjectKey },
  { id: 'units', header: tx(L.units), value: row => row.units },
  { id: 'secondsPerUnit', header: tx(L.perUnit), value: row => row.secondsPerUnit },
];
function PerUnit() {
  const { tx } = useI18n();
  const { applied } = useAnalysisSelectionInputs('per-unit');
  const picked: RunParams = Object.assign({}, ...applied.map(input => selectionParams(input.selection)));
  const query = useMenuQuery(intervalSteps.perUnit, { ...useNarrowing(), ...picked });
  return <QueryView query={query} widgetName={tx(L.perUnit)}>{data => <PlatformDataTable title={tx(L.perUnit)} ariaLabel={tx(L.perUnit)} rows={data.rows} columns={PER_UNIT_COLUMNS(tx)} getRowId={row => row.subjectKey}
    preferenceKey={`${MENU_ID}.perUnit`} />}</QueryView>;
}
function Runs() {
  const { tx } = useI18n();
  const { applied } = useAnalysisSelectionInputs('runs');
  const picked: RunParams = Object.assign({}, ...applied.map(input => selectionParams(input.selection)));
  const params = { ...useNarrowing(), ...picked };
  const query = useMenuQuery(intervalSteps.runs, params);
  const exported = useMenuFetch(intervalSteps.exportRows);
  return <QueryView query={query} widgetName={tx(L.runs)}>{data => <PlatformDataTable title={tx(L.runs)} ariaLabel={tx(L.runs)} rows={data.rows} columns={columns(tx)} getRowId={row => row.runId}
    preferenceKey={`${MENU_ID}.runs`} pageSize={20} export={{ rows: (_request, signal) => exported.fetch(params, signal) }} />}</QueryView>;
}
function AllRuns() {
  const { tx } = useI18n();
  const query = useMenuQuery(intervalSteps.runs, useNarrowing());
  return <QueryView query={query} widgetName={tx(L.allRuns)}>{data => <PlatformDataTable title={tx(L.allRuns)} ariaLabel={tx(L.allRuns)} rows={data.rows} columns={columns(tx)} getRowId={row => row.runId}
    preferenceKey={`${MENU_ID}.allRuns`} pageSize={20} />}</QueryView>;
}
function MadeChart({ chart }: { chart: MadeChartPanel }) {
  const { tx } = useI18n();
  const query = useMenuQuery(intervalSteps.parts, { ...useNarrowing(), perDay: chart.kind === 'line' });
  return <QueryView query={query} widgetName={tx(chart.title)}>{data => <MadeChartFrame chart={chart} rows={data.rows} />}</QueryView>;
}

const PANELS = panelSlots({ source: { panel: SUBJECTS.panelId, reserved: 'held-source' }, keep: { depth: 'held', query: 'held' }, panels: { 'by-subject': { role: true }, 'all-runs': {} } });
const BODIES = { 'all-runs': { title: L.allRuns, placement: 'below' as const, render: () => <AllRuns /> } };
const CHARTS = { body: (chart: MadeChartPanel) => <MadeChart chart={chart} /> };
const NO_PARAMS = {};
const OPTIONS = { items: [ORDER] };

function IntervalStepsScreen() {
  const options = usePageConditionOptionsLoader(intervalSteps.options, NO_PARAMS);
  const trust = useMenuQuery(intervalSteps.byDay, useNarrowing());
  return <PlatformPage layout="fill" pageConditionOptions={{ ...options, inputsKey: MENU_ID }} dataTrustSummary={<DataTrustIndicator query={trust} summary />}>
    <DrillLayout fill><DeclaredWorkspace persistKey={MENU_ID} label={L.menu} primary="by-subject" options={OPTIONS} explain panels={PANELS} bodies={BODIES} add charts={CHARTS}
      roles={{
        'by-subject': { title: L.bySubject, render: ({ order }) => <BySubject order={order} />, selectionSourceId: SUBJECTS.panelId },
        'by-day': { title: L.byDay, render: () => <ByDay />, selectionSourceId: DAYS.panelId },
        'per-unit': { title: L.perUnit, render: () => <PerUnit /> },
        runs: { title: L.runs, render: () => <Runs /> },
      }}
      layout={{ kind: 'branch', dir: 'column', children: [
        [1, { kind: 'branch', dir: 'row', children: [[1, { kind: 'tabs', roles: ['by-subject'] }], [1, { kind: 'tabs', roles: ['by-day'] }]] }],
        [1, { kind: 'branch', dir: 'row', children: [[1, { kind: 'tabs', roles: ['per-unit'] }], [1, { kind: 'tabs', roles: ['runs', '*'] }]] }],
      ] }} /></DrillLayout>
  </PlatformPage>;
}

const CONTEXT_KEYS = ['subject', BASIS_KEY, 'run', SUBJECTS.key, DAYS.key];
const PAGE_KEYS = [...CONTEXT_KEYS, ORDER.pageKey];
export const intervalStepsMenu: PlatformMenuEntry = {
  id: MENU_ID, primary: true, group: groupId('samples'), label: L.menu, description: L.menu, path: '/interval-steps', icon: ListTree, permission: PERMISSION,
  requiresScope: true, context: contextCapabilities(CONTEXT), pageType: 'analysis',
  query: { mode: 'apply', autoApplyDefault: false, required: { context: ['time'] } },
  features: { ...NO_FEATURES, savedView: true, export: true },
  pageKeys: PAGE_KEYS,
  hiddenPageKeys: [ORDER.pageKey],
  repeatedPageKeys: ['run', SUBJECTS.key],
  contextResetKeys: CONTEXT_KEYS,
  drill: { levels: [{ key: 'subject', label: L.subject, basisKey: BASIS_KEY, bases: [{ id: DAY_BASIS, label: lang => L.day[lang] }] }], resetKeys: [SUBJECTS.key, DAYS.key] },
  pageConditions: { categories: [{ id: 'runs', label: L.run, kind: { type: 'groupedChecks', source: intervalSteps.options.id, lists: [{ id: 'runs', key: 'run', label: L.run }], absent: 'all' } }] },
  panels: Object.values(intervalStepsPanels),
  chartFields: {
    measures: [{ id: 'quantity', label: L.quantity, unit: 'ea', reaggregation: 'sum' }, { id: 'secondsPerUnit', label: L.perUnit, unit: 's', reaggregation: 'ratioOfSums' }],
    breakdowns: [{ id: 'subjectKey', label: L.subject, dimension: 'subject' }],
    time: { field: 'day', label: L.day },
  },
  savedViewSupport: { menuId: MENU_ID, menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  component: screenModule(async () => ({ default: IntervalStepsScreen })),
};
