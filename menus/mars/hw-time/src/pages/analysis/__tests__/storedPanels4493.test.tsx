// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, type MenuView, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, requests, settle } from '../test-support';

/** Stored panel graphs no other HW Time test holds (#4493): what opens, what a gesture leaves open, and what is saved. */
let views: SavedViews;
let pins: readonly string[];
let setPage: ReturnType<typeof usePlatform>['setPage'];
function Probe() {
  const platform = usePlatform();
  views = useSavedViews(); pins = platform.pageParams('pins'); setPage = platform.setPage;
  return null;
}

const declared = (id: string, panel = id, inputs: PanelInstanceInput[] = [], outputs: PanelInstance['outputs'] = []): PanelInstance =>
  ({ id, source: { kind: 'declared', panel }, inputs, outputs });
const equipment = (dimension: string = EQUIPMENT_SELECTION_DIMENSION, key = 'motionEquipment') => [{ key, dimension, shape: 'set' as const }];
const hold = (from: string, key = 'motionEquipment'): PanelInstanceInput => ({ key, from: `${from}.${key}`, mode: 'hold', value: { shape: 'set', values: ['PHOTO0105'] } });
const donutChart: PanelInstance = { id: 'donut', inputs: [], outputs: [],
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: 'total' }] } } };
const step3: MenuView['page'] = [['moduleType', 'PM'], ['drillMotion', 'Chuck']];
const step4: MenuView['page'] = [...step3, ['drillModule', 'PM1']];
const oldChart = declared('moduleMotions', 'moduleMotions', [], equipment('module'));
const oldSaved = 'moduleMotions<moduleMotions> [module]';
const source = 'held-source<moduleMotions> [equipment]';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const press = (name: string) => () => { fireEvent.click(screen.getByRole('button', { name })); };
const add = (name: string, { pin }: { pin: boolean }) => async () => {
  const picker = within(await openPanelPicker());
  if (!picker.queryByRole('checkbox', { name: '추가하면 고정', checked: pin })) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('option', { name }));
};
const up = press('Motion: Chuck'), holdTable = press('hold table');

async function openView(instances: PanelInstance[] | null, page: MenuView['page']) {
  await renderOverview('', answer, { children: <Probe />, savedViews: createFakeSavedViewStore([testSavedView({
    id: 'stored', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' }, page, chartOptions: {}, layout: null,
    panels: instances && { version: 1, instances },
  })]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('stored'); });
  await settle();
}
/** The open panels beyond the step's own, each with its title and its pin (`-`: no pin is offered). */
function open(): Record<string, string> {
  const config = JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!);
  const fixed = ['tree', 'previous', 'current', 'default-trend', 'motion-breakdown', 'motion-distribution', 'motion-equipment'];
  return Object.fromEntries(config.ids.filter((id: string) => !fixed.includes(id))
    .map((id: string) => [id, `${config.titles[id]} ${{ true: 'pinned', false: 'unpinned' }[String(config.pins[id])] ?? '-'}`]));
}
async function saved(): Promise<PanelInstance[] | null> {
  const result = await act(() => views.saveAs({ name: `Copy ${Math.random()}`, kind: 'menu-view' }));
  if (!result.ok) throw new Error(result.reason);
  return (result.value.view as MenuView).panels?.instances ?? null;
}
const text = (instances: PanelInstance[] | null) => instances?.map(({ id, source, inputs, outputs }) => [
  `${id}<${source.kind === 'chart' ? 'chart' : source.panel}>`, ...inputs.map(input => `${input.mode} ${input.from}`),
  ...outputs.map(({ dimension }) => `[${dimension === EQUIPMENT_SELECTION_DIMENSION ? 'equipment' : dimension}]`),
].join(' ')) ?? null;

const chartTitle = 'PM1 · Motion별', closedChart = 'Module · Motion별';
it.each<{ name: string; stored: PanelInstance[]; page: MenuView['page']; gesture?: () => Promise<void> | void; open: Record<string, string>; saved: string[] | null }>([
  // A chart whose stored output has another dimension keeps it, and a new table reads the reserved source beside it.
  { name: 'an old dimension at the Module step, then a following table', stored: [oldChart], page: step4, gesture: add('원본 표', { pin: false }),
    open: { moduleMotions: `${chartTitle} unpinned`, table: '원본 표 unpinned' }, saved: [oldSaved, 'table<table> follow held-source.motionEquipment', source] },
  { name: 'an old dimension at the Motion step, then a following table', stored: [oldChart], page: step3, gesture: add('원본 표', { pin: false }),
    open: { moduleMotions: `${closedChart} unpinned`, table: '원본 표 unpinned' }, saved: [oldSaved, 'table<table> follow held-source.motionEquipment', source] },
  ...([['Module', step4, chartTitle], ['Motion', step3, closedChart]] as const).map(([step, page, title]) => ({
    name: `an old dimension at the ${step} step, then a held table`, stored: [oldChart], page, gesture: holdTable,
    open: { moduleMotions: `${title} unpinned`, table: '원본 표 · 선택 유지 중 -' }, saved: [oldSaved, 'table<table> hold held-source.motionEquipment', source] })),
  { name: 'a drill keeps a pinned second table in its place (X3)', stored: [declared('table-2', 'table')], page: [...step4, ['pins', 'table']], gesture: up,
    // Only the address opens it now. Reopening would name it `table`, so a save writes it (L3).
    open: { 'saved-instance-table-2': '원본 표 pinned' }, saved: ['table-2<table> follow held-source.motionEquipment', source] },
  { name: 'a pin shows on the table under the declared name', stored: [declared('table~1', 'table'), declared('table')], page: [...step4, ['pins', 'table']],
    open: { 'saved-instance-table_007e1': '원본 표 -', table: '원본 표 2 pinned' }, saved: ['table~1<table>', 'table<table>'] },
  { name: 'the hidden source listed first keeps its place', stored: [declared('held-source', 'moduleMotions', [], equipment()), declared('table~1', 'table', [hold('held-source')]), declared('donut~1', 'donut')], page: step4,
    open: { 'saved-instance-table_007e1': '원본 표 · 선택 유지 중 -', 'saved-instance-donut_007e1': '판정 비율 도넛 unpinned' },
    saved: [source, 'table~1<table> hold held-source.motionEquipment', 'donut~1<donut>'] },
  { name: 'another panel stored under the name of the step’s own chart', stored: [declared('current', 'donut')], page: step4, gesture: add('원본 표', { pin: false }),
    open: { 'saved-instance-current': '판정 비율 도넛 unpinned', table: '원본 표 unpinned' },
    saved: ['current<donut>', 'table<table> follow current-2.motionEquipment', 'current-2<moduleMotions> [equipment]'] },
  { name: 'a held table offers no pin (X4)', stored: [declared('table', 'table', [hold('held-source')]), declared('held-source', 'moduleMotions', [], equipment())], page: step4,
    open: { table: '원본 표 · 선택 유지 중 -' }, saved: ['table<table> hold held-source.motionEquipment', source] },
  { name: 'a trend under another id shows the address’s trend (Q3)', stored: [declared('trend-2', 'trend')], page: [...step3, ['trend', 'PM1/Chuck']],
    open: { 'saved-instance-trend-2': 'HTM 추세 unpinned' }, saved: ['trend-2<trend>'] },
  { name: 'deleting one of two stored trends keeps the other', stored: [declared('trend-2', 'trend'), declared('trend')], page: step3, gesture: press('remove saved-instance-trend-2'),
    open: { trend: 'HTM 추세 unpinned' }, saved: ['trend<trend>'] },
  { name: 'a hold naming a pinned chart, then a drill (G1, Q5)', stored: [declared('table', 'table', [hold('moduleMotions')]), declared('moduleMotions', 'moduleMotions', [], equipment())],
    page: [...step4, ['pins', 'moduleMotions']], gesture: up,
    open: { table: '원본 표 · 선택 유지 중 -', moduleMotions: `${closedChart} pinned` }, saved: ['table<table> hold held-source.motionEquipment', source] },
  { name: 'a trend listed at the Module step (Q4)', stored: [declared('trend'), declared('donut')], page: step4,
    open: { donut: '판정 비율 도넛 unpinned' }, saved: ['trend<trend>', 'donut<donut>'] },
  { name: 'the same panels at the Motion step', stored: [declared('trend'), declared('donut')], page: step3,
    open: { trend: 'HTM 추세 unpinned', donut: '판정 비율 도넛 unpinned' }, saved: ['trend<trend>', 'donut<donut>'] },
  { name: 'a chart made from settings under a catalog name', stored: [donutChart], page: [...step4, ['pins', 'donut']],
    open: { 'saved-instance-donut': 'donut -', 'saved-instance-donut-2': '판정 비율 도넛 pinned' }, saved: ['donut<chart>'] },
  { name: 'a table reading an input HW Time never declared (Q7)', page: [...step4, ['pins', 'table']],
    stored: [declared('table', 'table', [{ key: 'other', from: 'moduleMotions.other', mode: 'follow' }]), declared('moduleMotions', 'moduleMotions', [], equipment('module', 'other'))],
    open: { table: '원본 표 pinned', moduleMotions: `${chartTitle} unpinned` }, saved: ['table<table> follow moduleMotions.other', 'moduleMotions<moduleMotions> [module]'] },
  { name: 'closing the chart a table reads an undeclared output of opens nothing', page: step4, gesture: press('remove moduleMotions'),
    stored: [declared('table', 'table', [{ key: 'other', from: 'moduleMotions.other', mode: 'follow' }]), declared('moduleMotions', 'moduleMotions', [], equipment('module', 'other'))],
    open: { table: '원본 표 unpinned' }, saved: ['table<table>'] },
])('$name', async ({ stored, page, gesture, open: expected, saved: written }) => {
  await openView(stored, page);
  if (gesture) {
    await gesture();
    await settle();
  } else if (JSON.stringify(written) === JSON.stringify(text(stored))) expect(views.state.modified).toBe(false);
  expect(open()).toEqual(expected);
  expect(text(await saved())).toEqual(written);
});

it('says why a table with an undeclared input shows no rows', async () => {
  await openView([declared('table', 'table', [{ key: 'other', from: 'moduleMotions.other', mode: 'follow' }]), declared('moduleMotions', 'moduleMotions', [], equipment('module', 'other'))], step4);
  const panel = within(screen.getByRole('region', { name: 'panel table' }));
  expect(panel.getByRole('alert').textContent).toBe('연결한 차트의 선택을 읽을 수 없습니다.');
  expect(panel.queryByRole('table')).toBeNull();
});

describe('a table that follows, at the Motion step, where no chart publishes', () => {
  const following = (from: string) => declared('table', 'table', [{ key: 'motionEquipment', from: `${from}.motionEquipment`, mode: 'follow' }]);
  const record = declared('held-source', 'moduleMotions', [], equipment()), chart = declared('moduleMotions', 'moduleMotions', [], equipment());
  const pick = async () => { requests.length = 0; act(() => { setPage({ motionEquipment: ['PHOTO0105'] }); }); await settle(); };
  const read = () => new Set(requests.filter(({ endpoint }) => endpoint === 'hwTime.tableRows').map(({ params }) => String((params as { motionEquipment?: string[] }).motionEquipment)));

  it.each<[string, PanelInstance[]]>([
    ['no chart', []], ['a chart that cannot be read here', [chart]], ['a chart with an old dimension', [oldChart]],
  ])('the reserved source reads the page value beside %s', async (_name, beside) => {
    await openView([following('held-source'), record, ...beside], step3);
    await pick();
    const panel = within(screen.getByRole('region', { name: 'panel table' }));
    expect(panel.queryByRole('alert')).toBeNull();
    expect(panel.getByRole('table')).toBeTruthy();
    expect(read()).toEqual(new Set(['PHOTO0105']));
  });

  it('the chart itself is refused while it is away', async () => {
    await openView([following('moduleMotions'), chart], step3);
    await pick();
    const panel = within(screen.getByRole('region', { name: 'panel table' }));
    expect(panel.getByRole('alert').textContent).toBe('연결한 차트의 선택을 읽을 수 없습니다.');
    expect(panel.queryByRole('table')).toBeNull();
  });
});

it('opens a view saved at the Module step with the same panels at the Motion step (Q4)', async () => {
  await openView([declared('trend'), declared('donut')], step4);
  const instances = await saved();
  cleanup();
  await openView(instances ?? [], step3);
  expect(open()).toEqual({ trend: 'HTM 추세 unpinned', donut: '판정 비율 도넛 unpinned' });
  expect(views.state.modified).toBe(false);
});

it('opens a chart saved under a catalog name with the pinned panel of that name beside it', async () => {
  await openView([donutChart], [...step4, ['pins', 'donut']]);
  const shown = open(), instances = await saved();
  cleanup();
  await openView(instances, [...step4, ['pins', 'donut']]);
  expect(Object.keys(shown)).toHaveLength(2);
  expect(open()).toEqual(shown);
  expect(views.state.modified).toBe(false);
});

it.each([['no graph', null], ['an empty graph', []]])('a view with %s is unchanged again after a panel is added and deleted (D9)', async (_name, stored) => {
  await openView(stored, step4);
  expect(views.state.modified).toBe(false);
  await add('판정 비율 도넛', { pin: false })();
  await settle();
  expect(open()).toEqual({ donut: '판정 비율 도넛 unpinned' });
  expect(views.state.modified).toBe(true);
  press('remove donut')();
  await settle();
  expect(open()).toEqual({});
  expect(views.state.modified).toBe(false);
  expect(pins).toEqual([]);
});

// What the released buttons wrote for the «Module · Motion별» chart: with a hold on its name kept through a drill, the chart
// added again got a free name. The `-2` graphs are literal results of that route; `~1` is how v0.50.0 numbered the same names.
const again = (number: string) => {
  const oddChart = `moduleMotions${number}`, oddStep = `current${number}`;
  const chart = declared('moduleMotions', 'moduleMotions', [], equipment()), odd = declared(oddChart, 'moduleMotions');
  return {
    A: [declared('table', 'table', [hold('moduleMotions')]), odd, chart],
    B: [declared('table', 'table', [hold('current')]), declared('table-2', 'table', [{ key: 'motionEquipment', from: `${oddStep}.motionEquipment`, mode: 'follow' }]),
      declared(oddStep, 'moduleMotions', [], equipment()), declared('current', 'moduleMotions', [], equipment())],
    alone: [odd],
    both: [odd, chart],
  } satisfies Record<string, PanelInstance[]>;
};
const pinnedChart: MenuView['page'] = [...step4, ['pins', 'moduleMotions']];
const heldTable = { table: '원본 표 · 선택 유지 중 -' }, heldSaved = 'table<table> hold held-source.motionEquipment';
const plain = 'moduleMotions<moduleMotions> [equipment]', aHeld = 'table<table> hold moduleMotions.motionEquipment';
const back = async () => { up(); await settle(); act(() => window.history.back()); };
const heldValues = (instances: PanelInstance[] | null) => instances?.flatMap(({ inputs }) => inputs.flatMap(input => input.mode === 'hold' ? [input.value] : [])) ?? [];

describe.each([['-2', '-2'], ['~1', '_007e1']])('a chart the released buttons saved under a second name (%s)', (number, slotNumber) => {
  const forms = again(number);
  const slot = `saved-instance-module_004dotions${slotNumber}`, stepSlot = `saved-instance-current${slotNumber}`;
  const name = `moduleMotions${number}<moduleMotions>`, stepName = `current${number}<moduleMotions> [equipment]`;
  const follows = `table-2<table> follow current${number}.motionEquipment`;

  it.each<[string, PanelInstance[], MenuView['page'], Record<string, string>]>([
    ['A', forms.A, step4, { ...heldTable, [slot]: `${chartTitle} -`, moduleMotions: `${chartTitle} unpinned` }],
    ['A, pinned', forms.A, pinnedChart, { ...heldTable, [slot]: `${chartTitle} -`, moduleMotions: `${chartTitle} pinned` }],
    ['B', forms.B, step4, { ...heldTable, 'saved-instance-table-2': '원본 표 unpinned', [stepSlot]: `${chartTitle} unpinned` }],
    ['the second name alone, pinned: one chart (D8)', forms.alone, pinnedChart, { [slot]: `${chartTitle} pinned` }],
    ['both names, pinned', forms.both, pinnedChart, { [slot]: `${chartTitle} -`, moduleMotions: `${chartTitle} pinned` }],
  ])('%s opens every panel and is saved again byte for byte', async (_name, stored, page, expected) => {
    await openView(stored, page);
    expect(open()).toEqual(expected);
    expect(views.state.modified).toBe(false);
    expect(JSON.stringify(await saved())).toBe(JSON.stringify(stored));
  });

  it.each<[string, PanelInstance[], MenuView['page'], () => Promise<void> | void, Record<string, string>, string[] | null]>([
    ['A: unpin', forms.A, pinnedChart, press('pin moduleMotions'), { ...heldTable, [slot]: `${chartTitle} -`, moduleMotions: `${chartTitle} unpinned` }, [aHeld, name, plain]],
    ['A: delete the second chart', forms.A, step4, press(`remove ${slot}`), { ...heldTable, moduleMotions: `${chartTitle} unpinned` }, [aHeld, plain]],
    ['A: delete the held table', forms.A, step4, press('remove table'), { [slot]: `${chartTitle} -`, moduleMotions: `${chartTitle} unpinned` }, [name, plain]],
    ['A: up and Back', forms.A, step4, back, heldTable, [heldSaved, source]],
    ['A, pinned: up and Back keeps the pinned chart', forms.A, pinnedChart, back, { ...heldTable, moduleMotions: `${chartTitle} pinned` }, [heldSaved, source]],
    ['B: delete the second chart', forms.B, step4, press(`remove ${stepSlot}`), { ...heldTable, 'saved-instance-table-2': '원본 표 unpinned' },
      ['table<table> hold current.motionEquipment', 'table-2<table>', 'current<moduleMotions> [equipment]']],
    ['B: delete the held table', forms.B, step4, press('remove table'), { 'saved-instance-table-2': '원본 표 unpinned', [stepSlot]: `${chartTitle} unpinned` }, [follows, stepName]],
    ['B: up and Back', forms.B, step4, back, heldTable, ['table<table> hold current.motionEquipment', 'current<moduleMotions> [equipment]']],
    ['alone: unpin', forms.alone, pinnedChart, press(`pin ${slot}`), { [slot]: `${chartTitle} unpinned` }, [name]],
    ['alone: delete', forms.alone, pinnedChart, press(`remove ${slot}`), {}, null],
    ['alone: up and Back', forms.alone, pinnedChart, back, { [slot]: `${chartTitle} pinned` }, [name]],
    ['both: up and Back keeps the pinned chart', forms.both, pinnedChart, back, { moduleMotions: `${chartTitle} pinned` }, null],
  ])('%s', async (_name, stored, page, gesture, expected, written) => {
    await openView(stored, page);
    await gesture();
    await settle();
    expect(open()).toEqual(expected);
    const instances = await saved();
    expect(text(instances)).toEqual(written);
    // A held table never loses its equipment.
    expect(heldValues(instances)).toEqual('table' in expected ? [{ shape: 'set', values: ['PHOTO0105'] }] : []);
  });

  it('B: the held table reads its held equipment and the following one the selection of the chart', async () => {
    const read = () => new Set(requests.filter(({ endpoint }) => endpoint === 'hwTime.tableRows').map(({ params }) => String((params as { motionEquipment?: string[] }).motionEquipment)));
    requests.length = 0;
    await openView(forms.B, step4);
    expect(read()).toContain('PHOTO0105');
    requests.length = 0;
    act(() => { setPage({ motionEquipment: ['PHOTO0103'] }); });
    await settle();
    expect(read()).toEqual(new Set(['PHOTO0103']));
  });
});
