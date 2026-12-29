import type { AnalysisSelection, AnalysisSelectionUse, PanelInstance, PanelInstanceInput, PanelInstanceOutput } from '@ap/contracts';
import { panelSlots, type PanelNow, type PanelSlotRules } from '../model';

/**
 * What the settings of a panel show, as literal rows (#4493). `settingsOf.test.ts` reads them from the model and
 * `DeclaredPanelSettings.rows.test.tsx` from the drawer of a menu that only declares, so both have one answer to give.
 */

export const STORE = { dimension: 'storeId', shape: 'set' } as const, DAY = { dimension: 'date', shape: 'range' } as const;
const keep = { query: 'all' } as const;

/** One menu per rule set. */
export const RULES = {
  /** A chart that opens and closes publishes, and at depth 4 a fixed role does while no chart is open. */
  drill: panelSlots({ source: { panel: 'bars', role: { id: 'current', depth: 4 }, reserved: 'held-source' }, keep, pins: 'pins', panels: {
    table: { beside: 'table-held', inputs: { store: STORE } }, map: { inputs: { store: STORE } }, plain: { inputs: { store: STORE } }, wide: {}, bars: {},
    trend: { beside: 'trend-held', role: { depth: 4, slot: 'chart' }, inputs: { store: STORE } },
  } }),
  /** Two inputs on two publishers, which also read each other. */
  two: panelSlots({ source: { panel: 'sales', reserved: 'held-source' }, keep, panels: {
    sales: { role: true, inputs: { day: { ...DAY, from: 'days' } } }, days: { role: true, inputs: { store: STORE } },
    both: { beside: 'both-held', inputs: { store: STORE, day: { ...DAY, from: 'days' } } },
  } }),
  /** A reader that names another publisher than the source, beside a reader of another key. */
  named: panelSlots({ source: { panel: 'sales', reserved: 'held-source' }, keep, panels: {
    regions: {}, sales: { role: true }, days: { role: true }, near: { inputs: { store: { ...STORE, from: 'regions' } } }, calendar: { inputs: { day: { ...DAY, from: 'days' } } },
  } }),
  /** The source is saved with every view, and a trend without a connection reads the page. */
  page: panelSlots({ source: { role: 'matrix', saved: 'always' }, keep, panels: {
    list: { beside: 'list-held', inputs: { store: STORE } }, span: { beside: 'span-held', inputs: { day: { ...DAY, none: 'page' } } }, calendar: { inputs: { day: DAY } },
  } }),
  /** A pair of a panel another menu lends. */
  lent: panelSlots({ source: { panel: 'bars', reserved: 'held-source' }, keep, panels: { bars: {}, borrowed: { source: 'lender/trend', beside: 'borrowed-held', inputs: { store: STORE } } } }),
  /** A publisher its readers name moves into the slot of its depth. */
  moved: panelSlots({ source: { panel: 'sales', reserved: 'held-source' }, keep, panels: { bars: { role: { depth: 4, slot: 'chart' } }, sales: { role: true }, table: { inputs: { store: { ...STORE, from: 'bars' } } } } }),
  /** The readers name another publisher than the source that is saved with every view. */
  aside: panelSlots({ source: { role: 'matrix', saved: 'always' }, keep, panels: { bars: {}, list: { inputs: { store: { ...STORE, from: 'bars' } } } } }),
} satisfies Record<string, PanelSlotRules>;
export type Menu = keyof typeof RULES;

type Declared = { readonly title: string; readonly reads?: Readonly<Record<string, AnalysisSelectionUse>>; readonly publishes?: readonly string[] };
/** What the Registry says of each panel. «plain» does not declare the input its rule has, and «wide» declares one its rule leaves out. */
export const REGISTERED: Readonly<Record<string, Declared>> = {
  bars: { title: '매장별 주문', publishes: ['store'] }, sales: { title: '매출', reads: { day: 'filter' }, publishes: ['store'] }, days: { title: '날짜별 주문', reads: { store: 'filter' }, publishes: ['day'] },
  matrix: { title: '주문 행렬', publishes: ['store', 'day'] }, regions: { title: '지역', publishes: ['store'] },
  table: { title: '주문 표', reads: { store: 'filter' } }, both: { title: '매장과 날짜', reads: { store: 'filter', day: 'filter' } }, map: { title: '매장 지도', reads: { store: 'highlight' }, publishes: ['day'] }, plain: { title: '메모' }, wide: { title: '요약', reads: { store: 'filter' } },
  trend: { title: '추세', reads: { store: 'filter' } }, near: { title: '가까운 매장', reads: { store: 'filter' } },
  plan: { title: '배치도', reads: { day: 'filter' }, publishes: ['store'] },
  list: { title: '목록', reads: { store: 'filter' } }, span: { title: '기간 추세', reads: { day: 'filter' } }, calendar: { title: '달력', reads: { day: 'filter' } },
};
/** The page while every case runs. */
export const PAGE: Readonly<Record<string, readonly string[]>> = { store: ['S1'], day: ['D1/D2'] };
export const LIVE: Readonly<Record<string, AnalysisSelection>> = { store: { shape: 'set', values: ['S1'] }, day: { shape: 'range', from: 'D1', to: 'D2' } };
type Key = 'store' | 'day';
const HELD: Readonly<Record<Key, AnalysisSelection>> = { store: { shape: 'set', values: ['S9'] }, day: { shape: 'range', from: 'D8', to: 'D9' } };

const OUTPUTS: Readonly<Record<Key, PanelInstanceOutput>> = { store: { key: 'store', ...STORE }, day: { key: 'day', ...DAY } };
export const instance = (id: string, panel = id, inputs: PanelInstanceInput[] = [], outputs: PanelInstanceOutput[] = []): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs, outputs });
const source = (id: string, panel: string, key: Key = 'store') => instance(id, panel, [], [OUTPUTS[key]]);
const keyOf = (from: string) => from.slice(from.indexOf('.') + 1);
export const follow = (from: string, use?: AnalysisSelectionUse): PanelInstanceInput => ({ key: keyOf(from), from, mode: 'follow', ...(use && { use }) });
export const hold = (from: `${string}.${Key}`, use?: AnalysisSelectionUse): PanelInstanceInput => ({ key: keyOf(from), from, mode: 'hold', value: HELD[from.endsWith('.day') ? 'day' : 'store'], ...(use && { use }) });
const made = (...inputs: PanelInstanceInput[]): PanelInstance => ({ id: 'chart-1', inputs, outputs: [],
  source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field: 'quantity' }], split: { field: 'storeId' } } } });

export interface SettingsCase {
  readonly name: string;
  readonly menu: Menu;
  /** The view that is open. */
  readonly graph?: readonly PanelInstance[];
  /** The panels the user then adds. */
  readonly add?: readonly string[];
  readonly now?: Pick<PanelNow, 'depth' | 'status' | 'away'> & { readonly pins?: readonly string[] };
  readonly slot: string;
  readonly rows: readonly string[];
}

// A row: `<from> < <publisher, – for nobody> | <use> <mode>[ <held>] | <choice>=<what it stores: F follow, H hold, its use and value, – removes>`.
const REMOVE = 'ignore=–';
const FOLLOWS = `filter follow | filter=F/filter highlight=F/highlight ${REMOVE} follow=F`;
const TAKES = `${FOLLOWS} hold=H:S1`;
const IGNORES = `ignore follow | filter=F/filter highlight=F/highlight ${REMOVE}`;
const HOLDS = `filter hold S9 | filter=H:S9 highlight=H/highlight:S9 ${REMOVE} follow=F hold=H:S9`;
const table = (...inputs: PanelInstanceInput[]) => instance('table', 'table', inputs), record = source('held-source', 'bars');
const deep = { depth: 4 };

export const CASES: readonly SettingsCase[] = [
  // ---- a panel the user opened
  { name: 'added while nobody publishes', menu: 'drill', add: ['table'], slot: 'table', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'added beside its publisher', menu: 'drill', graph: [instance('bars')], add: ['table'], slot: 'table', rows: [`bars.store < bars | ${TAKES}`] },
  { name: 'added where the fixed role publishes', menu: 'drill', now: deep, add: ['table'], slot: 'table', rows: [`current.store < current | ${TAKES}`] },
  { name: 'added where the user’s chart publishes instead of the fixed role', menu: 'drill', now: deep, graph: [instance('bars')], add: ['table'], slot: 'table', rows: [`bars.store < bars | ${TAKES}`] },
  { name: 'added beside a chart under a reserved name', menu: 'drill', graph: [instance('held-source-9', 'bars')], add: ['table'], slot: 'table', rows: [`held-source.store < saved-instance-held-source-9 | ${TAKES}`] },
  { name: 'opened by a pin', menu: 'drill', now: { pins: ['table'] }, slot: 'table', rows: [`held-source.store < – | ${IGNORES}`] },
  { name: 'ignores, and nobody publishes', menu: 'drill', graph: [table()], slot: 'table', rows: [`held-source.store < – | ${IGNORES}`] },
  { name: 'ignores beside its publisher', menu: 'drill', graph: [instance('bars'), table()], slot: 'table', rows: [`bars.store < bars | ${IGNORES}`] },
  { name: 'follows the record, and nobody publishes', menu: 'drill', graph: [table(follow('held-source.store')), record], slot: 'table', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'follows a numbered record', menu: 'drill', graph: [table(follow('held-source-2.store')), source('held-source-2', 'bars')], slot: 'table', rows: [`held-source-2.store < – | ${TAKES}`] },
  { name: 'I: follows the record, and its publisher opened later', menu: 'drill', graph: [instance('bars'), table(follow('held-source.store')), record], slot: 'table', rows: [`held-source.store < bars | ${TAKES}`] },
  { name: 'I: follows a numbered record, and its publisher opened later', menu: 'drill', graph: [instance('bars'), table(follow('held-source-2.store')), source('held-source-2', 'bars')], slot: 'table', rows: [`held-source-2.store < bars | ${TAKES}`] },
  { name: 'I: follows the record where the fixed role publishes', menu: 'drill', now: deep, graph: [table(follow('held-source.store')), record], slot: 'table', rows: [`held-source.store < current | ${TAKES}`] },
  { name: 'holds what it took from the record', menu: 'drill', graph: [instance('bars'), table(hold('held-source.store')), record], slot: 'table', rows: [`held-source.store < – | ${HOLDS}`] },
  { name: 'holds what it took from its publisher', menu: 'drill', graph: [source('bars', 'bars'), table(hold('bars.store'))], slot: 'table', rows: [`bars.store < bars | ${HOLDS}`] },
  { name: 'the held second of a pair', menu: 'drill', graph: [source('bars', 'bars'), table(follow('bars.store')), instance('table-held', 'table', [hold('bars.store')])], slot: 'saved-instance-table-held', rows: [`bars.store < bars | ${HOLDS}`] },
  { name: 'follows a fixed role that is not drawn at this depth', menu: 'drill', graph: [table(follow('current.store')), source('current', 'bars')], slot: 'table', rows: [`current.store < – | ${FOLLOWS}`] },
  { name: 'follows the fixed role', menu: 'drill', now: deep, graph: [table(follow('current.store')), source('current', 'bars')], slot: 'table', rows: [`current.store < current | ${TAKES}`] },
  // ---- a publisher that is there and does not publish
  { name: 'added while its publisher is away', menu: 'drill', now: { away: ['bars'] }, graph: [instance('bars')], add: ['table'], slot: 'table', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'follows a publisher that is away', menu: 'drill', now: { away: ['bars'] }, graph: [source('bars', 'bars'), table(follow('bars.store'))], slot: 'table', rows: [`bars.store < – | ${FOLLOWS}`] },
  { name: 'follows a publisher that cannot read its data', menu: 'drill', now: { status: { bars: 'denied' } }, graph: [source('bars', 'bars'), table(follow('bars.store'))], slot: 'table', rows: [`bars.store < bars | ${FOLLOWS}`] },
  { name: 'follows the second of two publishers', menu: 'drill', graph: [source('bars', 'bars'), source('bars-2', 'bars'), table(follow('bars-2.store'))], slot: 'table', rows: [`bars-2.store < saved-instance-bars-2 | ${FOLLOWS}`] },
  // ---- how it receives
  { name: 'declares a highlight and follows', menu: 'drill', graph: [instance('bars')], add: ['map'], slot: 'map', rows: [`bars.store < bars | highlight follow | filter=F/filter highlight=F/highlight ${REMOVE} follow=F/highlight hold=H/highlight:S1`] },
  { name: 'declares a highlight and holds', menu: 'drill', graph: [source('bars', 'bars'), instance('map', 'map', [hold('bars.store')])], slot: 'map', rows: [`bars.store < bars | highlight hold S9 | filter=H/filter:S9 highlight=H/highlight:S9 ${REMOVE} follow=F hold=H:S9`] },
  { name: 'stores a highlight and follows', menu: 'drill', graph: [source('bars', 'bars'), table(follow('bars.store', 'highlight'))], slot: 'table', rows: [`bars.store < bars | highlight follow | filter=F/filter highlight=F/highlight ${REMOVE} follow=F/highlight hold=H/highlight:S1`] },
  { name: 'stores a filter over a declared highlight and holds', menu: 'drill', graph: [source('bars', 'bars'), instance('map', 'map', [hold('bars.store', 'filter')])], slot: 'map', rows: [`bars.store < bars | filter hold S9 | filter=H/filter:S9 highlight=H/highlight:S9 ${REMOVE} follow=F/filter hold=H/filter:S9`] },
  // ---- what the Registry and the rule disagree on
  { name: 'C: a Registry input the rule leaves out', menu: 'drill', graph: [instance('wide')], slot: 'wide', rows: [] },
  { name: 'an input the Registry does not declare', menu: 'drill', add: ['plain'], slot: 'plain', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'G: an input the Registry does not declare, ignored', menu: 'drill', graph: [instance('plain')], slot: 'plain', rows: [`held-source.store < – | ${IGNORES}`] },
  // ---- a made chart
  { name: 'a made chart without a connection', menu: 'drill', graph: [made()], slot: 'saved-instance-chart-1', rows: [] },
  { name: 'a made chart that follows', menu: 'drill', graph: [source('bars', 'bars'), made(follow('bars.store'))], slot: 'saved-instance-chart-1', rows: [`bars.store < bars | ${TAKES}`] },
  { name: 'a made chart that holds', menu: 'drill', graph: [source('bars', 'bars'), made(hold('bars.store'))], slot: 'saved-instance-chart-1', rows: [`bars.store < bars | ${HOLDS}`] },
  // ---- a fixed role
  { name: 'B: a panel its depth draws', menu: 'drill', now: deep, slot: 'chart', rows: [] },
  { name: 'B2: a panel its depth draws, with the user’s own copy', menu: 'drill', now: deep, graph: [instance('trend', 'trend', [follow('held-source.store')]), record], slot: 'chart', rows: [] },
  { name: 'the held second of a panel its depth draws', menu: 'drill', now: deep, graph: [instance('trend', 'trend', [follow('held-source.store')]), instance('trend-held', 'trend', [hold('held-source.store')]), record], slot: 'saved-instance-trend-held', rows: [`held-source.store < – | ${HOLDS}`] },
  { name: 'the user’s copy at another depth', menu: 'drill', graph: [instance('trend', 'trend', [follow('held-source.store')]), record], slot: 'trend', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'the fixed role that publishes', menu: 'drill', now: deep, slot: 'current', rows: [] },
  { name: 'A: a fixed role that reads and publishes', menu: 'two', slot: 'days', rows: [] },
  { name: 'J3: the publishing role when it reads', menu: 'two', slot: 'sales', rows: [] },
  { name: 'a role the rules do not name', menu: 'page', slot: 'matrix', rows: [] },
  // ---- inputs that name their publisher
  { name: 'two inputs on two publishers', menu: 'two', add: ['both'], slot: 'both', rows: [`sales.store < sales | ${TAKES}`, `days.day < days | ${TAKES.replace('S1', 'D1–D2')}`] },
  { name: 'names a publisher that is closed', menu: 'named', add: ['near'], slot: 'near', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'names a publisher that is open', menu: 'named', graph: [instance('regions')], add: ['near'], slot: 'near', rows: [`regions.store < regions | ${TAKES}`] },
  { name: 'I: names a publisher that opened later', menu: 'named', graph: [instance('regions'), instance('near', 'near', [follow('held-source.store')]), source('held-source', 'sales')], slot: 'near', rows: [`held-source.store < regions | ${TAKES}`] },
  { name: 'ignores the publisher it names', menu: 'named', graph: [instance('regions'), instance('near')], slot: 'near', rows: [`regions.store < regions | ${IGNORES}`] },
  // ---- a source that is always saved
  { name: 'E: reads the role that is always saved', menu: 'page', add: ['list'], slot: 'list', rows: [`matrix.store < matrix | ${TAKES}`] },
  { name: 'E: ignores the role that is always saved', menu: 'page', graph: [source('matrix', 'matrix'), instance('list')], slot: 'list', rows: [`matrix.store < matrix | ${IGNORES}`] },
  { name: 'E: holds what it took from the role that is always saved', menu: 'page', graph: [source('matrix', 'matrix'), instance('list', 'list', [hold('matrix.store')])], slot: 'list', rows: [`matrix.store < matrix | ${HOLDS}`] },
  // ---- a publisher the input names, beside the source that is always saved
  { name: 'names a publisher that is closed, and stored the source', menu: 'aside', graph: [source('matrix', 'matrix'), instance('list', 'list', [follow('matrix.store')])], slot: 'list', rows: [`matrix.store < – | ${TAKES}`] },
  { name: 'names a publisher that opened later, and stored the source', menu: 'aside', graph: [source('matrix', 'matrix'), instance('bars'), instance('list', 'list', [follow('matrix.store')])], slot: 'list', rows: [`matrix.store < bars | ${TAKES}`] },
  { name: 'holds what it took from the source that stood for its publisher', menu: 'aside', graph: [source('matrix', 'matrix'), instance('list', 'list', [hold('matrix.store')])], slot: 'list', rows: [`matrix.store < – | ${HOLDS}`] },
  // ---- a publisher its depth draws
  { name: 'names a publisher its depth draws', menu: 'moved', now: deep, graph: [source('bars', 'bars'), table(follow('bars.store'))], slot: 'table', rows: [`bars.store < chart | ${TAKES}`] },
  { name: 'names a publisher only its depth draws', menu: 'moved', now: deep, add: ['table'], slot: 'table', rows: [`held-source.store < chart | ${TAKES}`] },
  { name: 'names a publisher its depth would draw, which is away', menu: 'moved', now: { ...deep, away: ['bars'] }, add: ['table'], slot: 'table', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'names a publisher its depth draws, which cannot read its data', menu: 'moved', now: { ...deep, status: { bars: 'denied' } }, add: ['table'], slot: 'table', rows: [`held-source.store < – | ${TAKES}`] },
  { name: 'the same publisher at another depth', menu: 'moved', graph: [source('bars', 'bars'), table(follow('bars.store'))], slot: 'table', rows: [`bars.store < bars | ${TAKES}`] },
  { name: 'stored the record of a publisher its depth draws', menu: 'moved', now: deep, graph: [instance('bars'), table(follow('held-source.store')), source('held-source', 'sales')], slot: 'table', rows: [`held-source.store < chart | ${TAKES}`] },
  { name: 'holds what it took from a publisher its depth draws', menu: 'moved', now: deep, graph: [source('bars', 'bars'), table(hold('bars.store'))], slot: 'table', rows: [`bars.store < chart | ${HOLDS}`] },
  { name: 'ignores a publisher its depth draws', menu: 'moved', now: deep, graph: [instance('bars'), table()], slot: 'table', rows: [`bars.store < chart | ${IGNORES}`] },
  // ---- no connection reads the page
  { name: 'D: reads the page', menu: 'page', add: ['span'], slot: 'span', rows: [] },
  { name: 'D1: reads the page beside a reader of the same key', menu: 'page', add: ['span', 'calendar'], slot: 'span', rows: [] },
  { name: 'D2: holds, and follows the page without a connection', menu: 'page', graph: [source('matrix', 'matrix', 'day'), instance('span', 'span', [hold('matrix.day')])], slot: 'span',
    rows: ['matrix.day < matrix | filter hold D8–D9 | filter=H:D8–D9 highlight=H/highlight:D8–D9 follow=– hold=H:D8–D9'] },
  // ---- a lent pair
  { name: 'F: a lent panel that ignores, and nobody publishes', menu: 'lent', graph: [instance('borrowed', 'lender/trend')], slot: 'borrowed', rows: [`held-source.store < – | ${IGNORES}`] },
  { name: 'a lent panel added beside its publisher', menu: 'lent', graph: [instance('bars')], add: ['borrowed'], slot: 'borrowed', rows: [`bars.store < bars | ${TAKES}`] },
  { name: 'the held second of a lent pair', menu: 'lent', graph: [source('bars', 'bars'), instance('borrowed', 'lender/trend', [follow('bars.store')]), instance('borrowed-held', 'lender/trend', [hold('bars.store')])], slot: 'borrowed-held', rows: [`bars.store < bars | ${HOLDS}`] },
];

/** Graphs no gesture writes: the model still answers, and only offers to remove what the declaration cannot read. */
export const FOREIGN: readonly SettingsCase[] = [
  { name: 'reads an output of another dimension', menu: 'drill', graph: [instance('bars', 'bars', [], [{ ...OUTPUTS.store, dimension: 'other' }]), table(follow('bars.store'))], slot: 'table', rows: [`bars.store < – | filter follow | ${REMOVE}`] },
  { name: 'reads a key its rule does not have', menu: 'drill', graph: [source('bars', 'bars', 'day'), table(follow('bars.day'))], slot: 'table', rows: [`bars.store < bars | ${IGNORES}`, `bars.day < – | filter follow | ${REMOVE}`] },
  { name: 'reads a key only another panel has a rule for', menu: 'named', graph: [source('days', 'days', 'day'), instance('near', 'near', [follow('days.day')])], slot: 'near', rows: [`held-source.store < – | ${IGNORES}`, `days.day < – | filter follow | ${REMOVE}`] },
];
