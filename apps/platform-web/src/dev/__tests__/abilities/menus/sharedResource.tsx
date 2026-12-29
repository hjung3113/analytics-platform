/**
 * Contract-only test menu over the `shared-resource` dataset: a resource has events, and an event touches many objects (N:M).
 * It has counts but no numerator or denominator. Declarations and labels only (`contractOnly.test.ts` enforces it).
 */
import { Share2 } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, sortRows, type AnalysisSelection, type PageConditionOptionsResponse, type PanelDeclaration, type Text } from '@ap/contracts';
import { useAnalysisSelectionInputs, useDrill, screenModule, useI18n, useMenuFetch, useMenuQuery, usePageParams, type PlatformMenuEntry } from '@ap/kernel';
import {
  AnalysisChartFrame, DataTrustIndicator, DeclaredWorkspace, DrillLayout, MadeChartFrame, panelSlots, PlatformDataTable, PlatformPage, QueryView, usePageConditionOptionsLoader,
  type ChartSeries, type MadeChartPanel, type PanelOption, type PanelOptionValues, type PlatformColumn,
} from '@ap/components';

const MENU_ID = 'shared-resource-sample';
const PERMISSION = menuPermission('analytics:view');
const CONTEXT = { time: 'apply' } as const;

export type CountRow = { key: string; events: number };
/** One row per resource, and per day when `perDay` asks. A day without events is a count of 0. */
export type PartRow = CountRow & { day?: string };
export type EventListRow = { eventId: string; resourceKey: string; startAt: string; objects: number };
export type EventParams = { resource?: string; objects?: readonly string[]; resources?: readonly string[]; days?: readonly [from: string, to: string] };

const common = { menuId: MENU_ID, permission: PERMISSION, requiresScope: true, context: CONTEXT, requiredContext: ['time'], kinds: ['collection', 'coverage'], mergeTimeDomain: false } as const;
const eventKeys = { resource: true, objects: true, resources: true, days: true } as const;
export const sharedResource = {
  objects: defineEndpoint<Record<never, true>, PageConditionOptionsResponse>({ ...common, id: 'sharedResource.objects', paramKeys: {} }),
  byResource: defineEndpoint<EventParams, { rows: CountRow[] }>({ ...common, id: 'sharedResource.byResource', paramKeys: eventKeys }),
  byDay: defineEndpoint<EventParams, { rows: CountRow[] }>({ ...common, id: 'sharedResource.byDay', paramKeys: eventKeys }),
  parts: defineEndpoint<EventParams & { perDay: boolean }, { rows: PartRow[] }>({ ...common, id: 'sharedResource.parts', paramKeys: { ...eventKeys, perDay: true } }),
  exportRows: defineEndpoint<EventParams, EventListRow[]>({ ...common, id: 'sharedResource.exportRows', paramKeys: eventKeys, limits: { maxRows: 1000 } }),
  events: defineEndpoint<EventParams, { rows: EventListRow[]; total: number }>({ ...common, id: 'sharedResource.events', paramKeys: eventKeys }),
} as const;

const L = {
  menu: { ko: '공용 자원 견본', en: 'Shared resource sample' },
  resource: { ko: '자원', en: 'Resource' },
  object: { ko: '물건', en: 'Object' },
  objects: { ko: '물건 수', en: 'Objects' },
  event: { ko: '사용', en: 'Use' },
  events: { ko: '사용 건수', en: 'Uses' },
  day: { ko: '날짜', en: 'Day' },
  start: { ko: '시작', en: 'Start' },
  byResource: { ko: '자원별 사용', en: 'Uses by resource' },
  byDay: { ko: '일별 사용', en: 'Uses by day' },
  list: { ko: '사용 목록', en: 'Use list' },
  allUses: { ko: '전체 사용', en: 'All uses' },
  order: { ko: '정렬', en: 'Order' },
  byName: { ko: '이름순', en: 'By name' },
  byCount: { ko: '건수 많은 순', en: 'Most first' },
} satisfies Record<string, Text>;

const RESOURCES = { panelId: 'by-resource', key: 'pickedResource' } as const;
const DAYS = { panelId: 'by-day', key: 'pickedDays' } as const;
const BASIS_KEY = 'resourceBasis';
const DAY_BASIS = 'day';
const ORDER: PanelOption = { id: 'order', kind: 'choice', pageKey: 'resourceOrder', label: L.order, default: 'name', choices: [{ value: 'name', label: L.byName }, { value: 'count', label: L.byCount }] };
const context = ['scopeId', 'time'] as const;
const narrowed = [{ key: 'resource' }, { key: 'object' }] as const;

const sharedResourcePanels = {
  byResource: { id: RESOURCES.panelId, title: L.byResource, queryInputs: { context, page: narrowed }, displayInputs: { page: [{ key: ORDER.pageKey }] }, grain: 'resource', endpoints: [sharedResource.byResource, sharedResource.events, sharedResource.byDay],
    outputs: [{ key: RESOURCES.key, action: 'select', selection: { dimension: 'resource', shape: 'set', label: L.resource, drillLevel: 'resource' } }] },
  byDay: { id: DAYS.panelId, title: L.byDay, queryInputs: { context, page: narrowed }, displayInputs: {}, grain: 'day', endpoints: [sharedResource.byDay],
    outputs: [{ key: DAYS.key, action: 'select', selection: { dimension: 'day', shape: 'range', label: L.day } }] },
  events: { id: 'events', title: L.list, queryInputs: { context, page: [...narrowed, { key: RESOURCES.key, selection: 'filter' }, { key: DAYS.key, selection: 'filter' }] }, displayInputs: {},
    grain: 'event', endpoints: [sharedResource.events, sharedResource.exportRows], outputs: [] },
  allUses: { id: 'all-uses', title: L.allUses, queryInputs: { context, page: narrowed }, displayInputs: {}, grain: 'event', endpoints: [sharedResource.events], outputs: [] },
} as const satisfies Readonly<Record<string, PanelDeclaration>>;

const columns = (tx: (text: Text) => string): PlatformColumn<EventListRow>[] => [
  { id: 'eventId', header: tx(L.event), value: row => row.eventId, sortable: true },
  { id: 'resourceKey', header: tx(L.resource), value: row => row.resourceKey, sortable: true },
  { id: 'startAt', header: tx(L.start), value: row => row.startAt, sortable: true },
  { id: 'objects', header: tx(L.objects), value: row => row.objects, sortable: true },
];
const selectionParams = (selection: AnalysisSelection): EventParams => selection.shape === 'set' ? { resources: selection.values } : { days: [selection.from, selection.to] };

function useNarrowing(): EventParams {
  const resource = useDrill().levels.find(level => level.key === 'resource')?.value;
  const objects = usePageParams('object');
  return { ...(resource ? { resource } : {}), ...(objects.length ? { objects } : {}) };
}
const series = (name: string, points: [string, number][]): ChartSeries[] => [{ id: 'value', name, color: 'chart-series-1', points }];

function ByResource({ order }: PanelOptionValues) {
  const { tx } = useI18n();
  const byCount = order === 'count';
  const params = useNarrowing();
  const level = useDrill().levels.find(item => item.key === 'resource');
  const drilled = params.resource !== undefined && level?.basis !== DAY_BASIS;
  const byDay = params.resource !== undefined && level?.basis === DAY_BASIS;
  const days = useMenuQuery(sharedResource.byDay, params, byDay);
  const resources = useMenuQuery(sharedResource.byResource, params, params.resource === undefined);
  const events = useMenuQuery(sharedResource.events, params, drilled);
  const source = { endpoint: sharedResource.events, params: selectionParams, columns: columns(tx), getRowId: (row: EventListRow) => row.eventId, maxRows: 200 };
  if (byDay) return <QueryView query={days} widgetName={tx(L.byResource)}>{data => <AnalysisChartFrame chartId="shared-resource-days" title={tx(L.byResource)} unit="ea" xType="category" reaggregation="sum"
    series={series(tx(L.events), data.rows.map(row => [row.key, row.events]))} />}</QueryView>;
  return drilled
    ? <QueryView query={events} widgetName={tx(L.byResource)}>{data => <AnalysisChartFrame chartId="shared-events" title={tx(L.byResource)} unit="ea" xType="category" reaggregation="none"
      series={series(tx(L.objects), sortRows(data.rows, byCount ? [{ id: 'objects', desc: true }] : []).map(row => [row.eventId, row.objects]))} />}</QueryView>
    : <QueryView query={resources} widgetName={tx(L.byResource)}>{data => <AnalysisChartFrame chartId="shared-resources" title={tx(L.byResource)} unit="ea" xType="category" reaggregation="sum"
      series={series(tx(L.events), sortRows(data.rows, byCount ? [{ id: 'events', desc: true }] : []).map(row => [row.key, row.events]))}
      analysisSelectionOutput={RESOURCES} nextAnalysis nextAnalysisRows={source} />}</QueryView>;
}
function ByDay() {
  const { tx } = useI18n();
  const query = useMenuQuery(sharedResource.byDay, useNarrowing());
  const source = { endpoint: sharedResource.events, params: selectionParams, columns: columns(tx), getRowId: (row: EventListRow) => row.eventId, maxRows: 200 };
  return <QueryView query={query} widgetName={tx(L.byDay)}>{data => <AnalysisChartFrame chartId="shared-days" title={tx(L.byDay)} unit="ea" xType="category" reaggregation="sum"
    series={series(tx(L.events), data.rows.map(row => [row.key, row.events]))}
    analysisSelectionOutput={DAYS} nextAnalysis nextAnalysisRows={source} />}</QueryView>;
}
function EventList() {
  const { tx } = useI18n();
  const { applied } = useAnalysisSelectionInputs('events');
  const picked: EventParams = Object.assign({}, ...applied.map(input => selectionParams(input.selection)));
  const params = { ...useNarrowing(), ...picked };
  const query = useMenuQuery(sharedResource.events, params);
  const exported = useMenuFetch(sharedResource.exportRows);
  return <QueryView query={query} widgetName={tx(L.list)}>{data => <PlatformDataTable title={tx(L.list)} ariaLabel={tx(L.list)} rows={data.rows} columns={columns(tx)} getRowId={row => row.eventId}
    preferenceKey={`${MENU_ID}.events`} pageSize={20} export={{ rows: (_request, signal) => exported.fetch(params, signal) }} />}</QueryView>;
}
function AllUses() {
  const { tx } = useI18n();
  const query = useMenuQuery(sharedResource.events, useNarrowing());
  return <QueryView query={query} widgetName={tx(L.allUses)}>{data => <PlatformDataTable title={tx(L.allUses)} ariaLabel={tx(L.allUses)} rows={data.rows} columns={columns(tx)} getRowId={row => row.eventId}
    preferenceKey={`${MENU_ID}.allUses`} pageSize={20} />}</QueryView>;
}
function MadeChart({ chart }: { chart: MadeChartPanel }) {
  const { tx } = useI18n();
  const query = useMenuQuery(sharedResource.parts, { ...useNarrowing(), perDay: chart.kind === 'line' });
  return <QueryView query={query} widgetName={tx(chart.title)}>{data => <MadeChartFrame chart={chart} rows={data.rows} />}</QueryView>;
}

const PANELS = panelSlots({ source: { panel: RESOURCES.panelId, reserved: 'held-source' }, keep: { depth: 'held', query: 'held' }, panels: { 'by-resource': { role: true }, 'all-uses': {} } });
const BODIES = { 'all-uses': { title: L.allUses, placement: 'below' as const, render: () => <AllUses /> } };
const CHARTS = { body: (chart: MadeChartPanel) => <MadeChart chart={chart} /> };
const NO_PARAMS = {};
const OPTIONS = { items: [ORDER] };

function SharedResourceScreen() {
  const options = usePageConditionOptionsLoader(sharedResource.objects, NO_PARAMS);
  const trust = useMenuQuery(sharedResource.byDay, useNarrowing());
  return <PlatformPage layout="fill" pageConditionOptions={{ ...options, inputsKey: MENU_ID }} dataTrustSummary={<DataTrustIndicator query={trust} summary />}>
    <DrillLayout fill><DeclaredWorkspace persistKey={MENU_ID} label={L.menu} primary="by-resource" options={OPTIONS} explain panels={PANELS} bodies={BODIES} add charts={CHARTS}
      roles={{
        'by-resource': { title: L.byResource, render: ({ order }) => <ByResource order={order} />, selectionSourceId: RESOURCES.panelId },
        'by-day': { title: L.byDay, render: () => <ByDay />, selectionSourceId: DAYS.panelId },
        events: { title: L.list, render: () => <EventList /> },
      }}
      layout={{ kind: 'branch', dir: 'row', children: [
        [1, { kind: 'branch', dir: 'column', children: [[1, { kind: 'tabs', roles: ['by-resource'] }], [1, { kind: 'tabs', roles: ['by-day'] }]] }],
        [1, { kind: 'tabs', roles: ['events', '*'] }],
      ] }} /></DrillLayout>
  </PlatformPage>;
}

const CONTEXT_KEYS = ['resource', BASIS_KEY, 'object', RESOURCES.key, DAYS.key];
const PAGE_KEYS = [...CONTEXT_KEYS, ORDER.pageKey];
export const sharedResourceMenu: PlatformMenuEntry = {
  id: MENU_ID, primary: true, group: groupId('samples'), label: L.menu, description: L.menu, path: '/shared-resource', icon: Share2, permission: PERMISSION,
  requiresScope: true, context: contextCapabilities(CONTEXT), pageType: 'analysis',
  query: { mode: 'apply', autoApplyDefault: false, required: { context: ['time'] } },
  features: { ...NO_FEATURES, savedView: true, export: true },
  pageKeys: PAGE_KEYS,
  hiddenPageKeys: [ORDER.pageKey],
  repeatedPageKeys: ['object', RESOURCES.key],
  contextResetKeys: CONTEXT_KEYS,
  drill: { levels: [{ key: 'resource', label: L.resource, basisKey: BASIS_KEY, bases: [{ id: DAY_BASIS, label: lang => L.day[lang] }] }], resetKeys: [RESOURCES.key, DAYS.key] },
  pageConditions: { categories: [{ id: 'objects', label: L.object, kind: { type: 'multi', key: 'object', options: { endpoint: sharedResource.objects.id }, absent: 'all' } }] },
  panels: Object.values(sharedResourcePanels),
  chartFields: {
    measures: [{ id: 'events', label: L.events, unit: 'ea', reaggregation: 'sum' }],
    breakdowns: [{ id: 'key', label: L.resource, dimension: 'resource' }],
    time: { field: 'day', label: L.day },
  },
  savedViewSupport: { menuId: MENU_ID, menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  component: screenModule(async () => ({ default: SharedResourceScreen })),
};
