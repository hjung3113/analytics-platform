// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, NO_FEATURES, PANEL_INSTANCE_INPUTS_MAX, type MenuChartFields, type PanelDeclaration, type PanelInstance } from '@ap/contracts';
import { AnalysisSelectionInstances, createRegistry, I18nProvider, PlatformProvider, useAnalysisSelectionChips, useAnalysisSelectionInputs, useAnalysisSelectionOutput, usePlatform, type MenuPlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { conditional, DeclaredWorkspace, declaredWorkspace, panelSlots, tabs, useWorkspacePanels, type DeclaredWorkspaceProps, type OpenPanel } from '../../../index';
import type { PanelSlotRules } from '../model';
import { CASES, DAY, follow, FOREIGN, hold, instance, PAGE, REGISTERED, RULES, STORE, type Menu, type SettingsCase } from './settingsTable';

// The table of `settingsOf.test.ts`, read from the settings drawer of one menu per rule set. The menu only declares.
const text = (ko: string) => ({ ko, en: ko });
const LABELS: Readonly<Record<string, string>> = { store: '고른 매장', day: '고른 날짜' };
/** Seventeen keys, for a panel with one input more than a graph can hold. */
const MANY = Array.from({ length: PANEL_INSTANCE_INPUTS_MAX + 1 }, (_, index) => `k${index}`);
const FIELDS: MenuChartFields = {
  measures: [{ id: 'quantity', label: text('수량'), unit: 'ea', reaggregation: 'sum' }],
  breakdowns: [{ id: 'storeId', label: text('매장'), dimension: 'storeId' }], time: { field: 'date', label: text('날짜') },
};
const panelOf = (id: string, menuId: string, more: Partial<PanelDeclaration> = {}): PanelDeclaration => ({
  id, title: text(id), queryInputs: { context: ['time'] }, displayInputs: {}, outputs: [], grain: `${id}Grain`,
  endpoints: [{ id: `${menuId}.${id}`, menuId, permission: 'platform:view' }], pieces: ['QueryView'], ...more,
});
const KEYS = ['store', 'day', 'loanDay', 'arrivedDay', ...MANY], PAGE_KEYS = [...KEYS, 'pins'];
const context = contextCapabilities({ time: 'apply' });
/** The kernel reads a key only from its first declared writer, so the panels a rule set names come first, and its record after them. */
const registeredFor = (rules: PanelSlotRules) => {
  const named = [...rules.panels.map(({ key }) => key), rules.record.panel], rank = (id: string) => named.includes(id) ? named.indexOf(id) : named.length;
  return Object.entries(REGISTERED).sort(([left], [right]) => rank(left) - rank(right));
};
const registryOf = (rules: PanelSlotRules) => createRegistry({
  spaces: [testSpace({ homeMenuId: 'orders' })], groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id: 'orders', path: '/orders', label: text('주문'), pageType: 'analysis', query: { mode: 'apply' }, context, chartFields: FIELDS,
    pageKeys: PAGE_KEYS, repeatedPageKeys: ['store', 'pins', ...MANY], hiddenPageKeys: ['pins'], contextResetKeys: KEYS,
    lentPanels: [{ source: 'lender/trend', context: { time: { kind: 'context', key: 'time' } }, outputs: { loan: { kind: 'page', key: 'loanDay' } } }],
    // A lent panel writes the first; nothing on the screen writes the second.
    analysisSelectionInbound: [{ key: 'loanDay', ...DAY }, { key: 'arrivedDay', ...DAY, dimension: 'arrival' }],
    panels: [
      ...registeredFor(rules).map(([id, { reads = {}, publishes = [] }]) => {
        const page = Object.entries(reads).map(([key, selection]) => ({ key, selection }));
        return panelOf(id, 'orders', { ...(id === 'map' ? { displayInputs: { page } } : { queryInputs: { context: ['time'], page } }),
          outputs: publishes.map(key => ({ key, action: 'select' as const, selection: { ...(key === 'store' ? STORE : DAY), label: text(LABELS[key]!) } })) });
      }),
      ...['source', 'spare'].map((id, half) => panelOf(id, 'orders', { outputs: MANY.filter((_, index) => half === 0 ? index > 0 : index === 0).map(key => ({ key, action: 'select' as const, selection: { ...STORE, label: text(key) } })) })),
      panelOf('mixed', 'orders', { displayInputs: { page: [{ key: 'store', selection: 'highlight' }, { key: 'store', selection: 'filter' }] } }),
      panelOf('loan', 'orders', { queryInputs: { context: ['time'], page: ['store', 'loanDay', 'arrivedDay'].map(key => ({ key, selection: 'filter' as const })) } }),
      panelOf('many', 'orders', { queryInputs: { context: ['time'], page: MANY.map(key => ({ key, selection: 'filter' as const })) } }),
    ],
    features: { ...NO_FEATURES, savedView: true }, savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  }), testMenu({ id: 'lender', path: '/lender', primary: false, label: text('빌려주는 메뉴'), context, pageKeys: ['loan'], contextResetKeys: ['loan'], panels: [panelOf('trend', 'lender', { outputs: [{ key: 'loan', action: 'select', selection: DAY }], endpoints: [{ id: 'lender.trend', menuId: 'lender', permission: 'platform:view', requiresScope: false, context: { time: 'apply' } }] })] })],
});

/** Every role and body is titled with its slot, so a row says which panel it names. */
const body = ({ slot }: Pick<OpenPanel, 'slot'>) => ({ title: text(slot), render: () => <p>{slot} 본문</p> });
/** The fixed roles of each menu: at depth 4 «drill» draws the one that publishes, and leaves a place for the panel its depth draws. */
const rolesOf = (rules: PanelSlotRules, depth: number | undefined) => ({
  home: body({ slot: 'home' }), ...(rules.record.always && { [rules.record.id]: body({ slot: rules.record.id }) }),
  ...Object.fromEntries(rules.panels.filter(({ role }) => role === true).map(({ key }) => [key, body({ slot: key })])),
  ...(rules.record.role && depth === rules.record.role.depth && { [rules.record.role.id]: { ...body({ slot: rules.record.role.id }), declarationId: rules.record.panel } }),
  ...(rules.panels.some(({ role }) => typeof role === 'object') && { chart: conditional(body({ slot: 'chart' }), false) }),
});
const menuOf = (rules: PanelSlotRules, depth: number | undefined, bodies = {}, drawn = {}): DeclaredWorkspaceProps => {
  const roles = { ...rolesOf(rules, depth), ...drawn };
  return declaredWorkspace({
    key: 'orders', label: text('주문'), primary: 'home', roles, layout: tabs('home', ...Object.keys(roles).filter(id => id !== 'home'), '*'), panels: rules, depth,
    bodies: { ...Object.fromEntries(rules.panels.filter(({ role }) => role !== true).map(({ key }) => [key, body])), ...bodies },
    add: true, charts: { body: () => <p>차트 본문</p> }, settings: true,
  } as Parameters<typeof declaredWorkspace>[0]);
};
/** A menu that calls the hook itself, the only way to say what is away or cannot be read. */
type Now = NonNullable<SettingsCase['now']>;
let move: (now: Now) => void;
function Hooked({ rules, now: first, bodies, drawn }: { rules: PanelSlotRules; now: Now; bodies: object; drawn: ((depth: number | undefined) => object) | undefined }) {
  const [now, setNow] = useState(first);
  move = setNow;
  const { depth, away, status } = now, panels = useWorkspacePanels(rules, { depth, away, status });
  const { depth: _depth, ...declared } = menuOf(rules, depth, bodies, drawn?.(depth)) as DeclaredWorkspaceProps & { depth?: number };
  return <AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}><DeclaredWorkspace {...{ ...declared, panels } as DeclaredWorkspaceProps} /></AnalysisSelectionInstances>;
}

let views: SavedViews, platform: MenuPlatform, chips: ReturnType<typeof useAnalysisSelectionChips>['chips'];
function DrawerSlot() { views = useSavedViews(); platform = usePlatform(); chips = useAnalysisSelectionChips().chips; const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
const CONTEXT = { from: '2026-11-01T00:00:00', to: '2026-11-08T00:00:00' };
/** `drawn` replaces fixed roles, in a menu that calls the hook, or that only declares with `only`. */
async function mount(rules: PanelSlotRules, { graph, add = [], now = {} }: Pick<SettingsCase, 'graph' | 'add' | 'now'>, bodies = {}, drawn?: (depth: number | undefined) => object, only = !drawn) {
  window.history.replaceState(null, '', '/orders?v=1&scopeId=MEM');
  const session = testSession(['platform:view', 'analytics:view']);
  const page = [...Object.entries(PAGE), ...MANY.map(key => [key, ['S1']] as const), ['pins', now.pins ?? []] as const].flatMap(([key, values]) => values.map(value => [key, value] as const));
  const store = createFakeSavedViewStore([testSavedView({
    id: 'asked', kind: 'menu-view', name: 'asked', menuId: 'orders', menuSchemaVersion: 1, context: CONTEXT, page: page as [string, string][], chartOptions: {}, layout: null,
    panels: graph ? { version: 1, instances: [...graph] } : null,
  })]);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registryOf(rules)} savedViews={store}>
    <DetailPanelSlotProvider><DrawerSlot /><main tabIndex={-1}>{now.away || now.status || !only ? <Hooked rules={rules} now={now} bodies={bodies} drawn={drawn} /> : <DeclaredWorkspace {...menuOf(rules, now.depth ?? 3, bodies, drawn?.(now.depth))} />}</main></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('asked')).toMatchObject({ ok: true }); });
  for (const panel of add) await addPanel(panel);
}
const addPanel = async (panel: string) => {
  fireEvent.click(await screen.findByRole('button', { name: '패널 추가' }));
  fireEvent.click(await screen.findByRole('option', { name: panel }));
  await screen.findByRole('tab', { name: panel });
};
const openSettings = async (slot: string) => {
  const title = slot === 'saved-instance-chart-1' ? '수량 · 매장' : slot;
  fireEvent.keyDown(await screen.findByRole('tab', { name: title }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  return screen.findByRole('dialog', { name: title });
};
const drawer = () => screen.getByRole('dialog');
const radio = (label: string, name: string) => within(within(drawer()).getByRole('group', { name: label })).getByRole('radio', { name });
const choose = async (label: string, name: string) => { await act(async () => { fireEvent.click(radio(label, name)); }); };
let copies = 0, copy = '';
const stored = async (id: string) => {
  const result = await act(() => views.saveAs({ name: `copy-${copies += 1}`, kind: 'menu-view' }));
  if (!result.ok || result.value.view.kind !== 'menu-view') throw new Error('not saved');
  copy = result.value.view.id;
  return result.value.view.panels!.instances.find((own: PanelInstance) => own.id === id)!.inputs;
};

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })));
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const WORDS = { filter: '거르기', highlight: '강조만', ignore: '무시', follow: '따라가기', hold: '선택 유지' } as const;
type Word = keyof typeof WORDS;
const CHOICES = Object.keys(WORDS) as Word[];
/** What the drawer says for a row of the table: the line, what is chosen, what can be chosen and the held value. */
const said = (row: string) => {
  const [line, chosen, choices] = row.split(' | ') as [string, string, string], [from, publisher] = line.split(' < ') as [string, string], [use, mode, held] = chosen.split(' ') as [Word, Word, string?];
  const label = LABELS[from.split('.')[1]!]!, offered = choices.split(' ').map(choice => choice.split('=')[0]);
  return { line: `받는 선택 · ${publisher === '–' ? '' : `${publisher} · `}${label}`, chosen: [WORDS[use], WORDS[mode]], offered: CHOICES.filter(choice => offered.includes(choice)).map(choice => WORDS[choice]), held: held ? `유지 중인 값 · ${held.replace('–', ' – ')}` : null };
};
const read = (row: HTMLElement) => {
  const radios = within(row).getAllByRole('radio'), names = (list: HTMLElement[]) => list.map(item => item.textContent);
  const lines = [...row.querySelectorAll('p')].map(line => line.textContent);
  return { line: lines[0], chosen: names(radios.filter(item => item.getAttribute('aria-checked') === 'true')), offered: names(radios.filter(item => !(item as HTMLButtonElement).disabled)), held: lines.find(line => line?.startsWith('유지 중인 값')) ?? null };
};
/** The panel a slot shows, by its declared name. */
const nameOf = (menu: Menu, slot: string) => ({ chart: 'trend', current: 'bars' })[slot] ?? slot.replace(/^saved-instance-/, '').replace(/-held$/, '') as string;

describe('the settings of a menu that only declares (#4493)', () => {
  it.each([...CASES, ...FOREIGN].map(entry => [entry.menu, entry.name, entry] as const))('%s: %s', async (menu, _name, entry) => {
    await mount(RULES[menu], entry);
    const dialog = await openSettings(entry.slot);
    expect(within(dialog).queryAllByRole('group').filter(group => /^받는 선택/.test(group.querySelector(':scope > p')?.textContent ?? '')).map(read)).toEqual(entry.rows.map(said));
    const publishes = REGISTERED[nameOf(menu, entry.slot)]?.publishes?.map(key => LABELS[key]).join(', ') ?? '없음';
    expect(within(dialog).getByText(/^내보내는 선택/)).toHaveTextContent(`내보내는 선택 · ${publishes}`);
  });
});

describe('through the drawer', () => {
  it('I2: one input more than a graph can hold says the limit', async () => {
    // Another panel offers the one input too many, so no publisher has more outputs than a graph can hold.
    const inputs = Object.fromEntries(MANY.map((key, index) => [key, index === 0 ? { ...STORE, from: 'spare' } : STORE]));
    const rules = panelSlots({ source: { panel: 'source', reserved: 'held-source' }, keep: { query: 'all' }, panels: { source: { role: true }, spare: { role: true }, many: { inputs } } });
    await mount(rules, { graph: [instance('source', 'source', [], MANY.slice(1).map(key => ({ key, ...STORE }))), instance('many', 'many', MANY.slice(1).map(key => follow(`source.${key}`)))] });
    await openSettings('many');
    await choose(MANY[0]!, '거르기');
    expect(within(drawer()).getByRole('alert')).toHaveTextContent(`${PANEL_INSTANCE_INPUTS_MAX}`);
    expect(await stored('many')).toHaveLength(PANEL_INSTANCE_INPUTS_MAX);
  });

  it('I: a connection made while nobody published names the panel that opens later', async () => {
    await mount(RULES.drill, { add: ['table'] });
    await openSettings('table');
    await choose(LABELS.store!, '강조만');
    expect(drawer()).toHaveTextContent('받는 선택 · 고른 매장');
    await addPanel('bars');
    await openSettings('table');
    expect(drawer()).toHaveTextContent('받는 선택 · bars · 고른 매장');
    await choose(LABELS.store!, '거르기');
    expect(await stored('table')).toEqual([follow('held-source.store', 'filter')]);
  });

  it('D2: a held period that follows again reads the page, and the panel stays readable', async () => {
    await mount(RULES.page, { graph: [instance('matrix', 'matrix', [], [{ key: 'day', ...DAY }]), instance('span', 'span', [hold('matrix.day')])] });
    await openSettings('span');
    await choose(LABELS.day!, '따라가기');
    expect(within(drawer()).queryByRole('group', { name: LABELS.day })).toBeNull();
    expect(screen.getByRole('tab', { name: 'span' })).toBeInTheDocument();
    expect(await stored('span')).toEqual([]);
    fireEvent.click(screen.getByRole('tab', { name: 'span' }));
    expect(await screen.findByText('span 본문')).toBeInTheDocument();
  });

  it('E: a panel still reads the role that is always saved after an edit', async () => {
    function List({ reads }: Pick<OpenPanel, 'reads'>) {
      const { applied } = useAnalysisSelectionInputs('list', reads);
      return <p>목록 {applied.map(({ selection }) => selection.shape === 'set' ? selection.values.join() : '').join() || '전체'}</p>;
    }
    await mount(RULES.page, { add: ['list'] }, { list: { title: text('list'), render: (_: unknown, { reads }: OpenPanel) => <List reads={reads} /> } });
    fireEvent.click(screen.getByRole('tab', { name: 'list' }));
    expect(await screen.findByText('목록 S1')).toBeInTheDocument();
    await openSettings('list');
    await choose(LABELS.store!, '강조만');
    await choose(LABELS.store!, '거르기');
    expect(drawer()).toHaveTextContent('받는 선택 · matrix · 고른 매장');
    expect(await stored('list')).toEqual([follow('matrix.store', 'filter')]);
    expect(screen.getByText('목록 S1')).toBeInTheDocument();
  });
});

// ---- whose name a row shows, against what a body reads

/** Publishes its own title, and says so to the readers: a body that shows the title reads this panel. */
function Publisher({ panel, name, id }: { panel: string; name: string; id: string | null }) {
  const { select } = useAnalysisSelectionOutput(panel, 'store', { ...(id !== null && { instanceId: id }), available: [name] });
  return <button type="button" onClick={() => select({ shape: 'set', values: [name] })}>{name} 고르기</button>;
}
function Reader({ reads }: Pick<OpenPanel, 'reads'>) {
  const { applied } = useAnalysisSelectionInputs('table', reads);
  return <p>읽은 값: {applied.map(({ selection }) => selection.shape === 'set' ? selection.values.join() : '').join() || '없음'}</p>;
}
/** `id`: the instance it says it is, `null` when it does not say. */
const publisherBody = (panel: string, name = panel, id: string | null = panel) => ({ title: text(name), render: () => <Publisher panel={panel} name={name} id={id} /> });
/** «bars» is drawn in its own slot or in the one of its depth, always under the title «bars». */
const BODIES = {
  bars: ({ instance: { id } }: OpenPanel) => publisherBody('bars', 'bars', id),
  table: { title: text('table'), render: (_: unknown, { reads }: OpenPanel) => <Reader reads={reads} /> },
};
const bars = { role: { depth: 4, slot: 'chart' } } as const, keepAll = { query: 'all' } as const;
const reserved = 'held-source', reading = (from?: 'bars') => ({ table: { inputs: { store: { ...STORE, ...(from && { from }) } } } });
interface Crossed { readonly rules: PanelSlotRules; readonly drawn: (depth: number | undefined) => object }
const MATRIX = { matrix: publisherBody('matrix') };
const CROSSED: Readonly<Record<string, Crossed>> = {
  'the default publisher, a reserved record': { rules: panelSlots({ source: { panel: 'bars', reserved }, keep: keepAll, panels: { bars, ...reading() } }), drawn: () => ({}) },
  '`from`, a reserved record': { rules: panelSlots({ source: { panel: 'sales', reserved }, keep: keepAll, panels: { bars, sales: { role: true }, ...reading('bars') } }), drawn: () => ({ sales: publisherBody('sales') }) },
  '`from`, an always-saved role': { rules: panelSlots({ source: { role: 'matrix', saved: 'always' }, keep: keepAll, panels: { bars, ...reading('bars') } }), drawn: () => MATRIX },
};
const STEPPED: Crossed = {
  rules: panelSlots({ source: { panel: 'bars', role: { id: 'current', depth: 4 }, reserved }, keep: keepAll, panels: { bars: {}, ...reading() } }),
  drawn: depth => depth === 4 ? { current: { ...publisherBody('bars', 'current', 'current'), declarationId: 'bars' } } : {},
};
const SAVED: Crossed = { rules: panelSlots({ source: { role: 'matrix', saved: 'always' }, keep: keepAll, panels: reading() }), drawn: () => MATRIX };
type Move = 'edit' | 'open' | 'deep' | 'shallow' | 'hide' | 'behind' | 'away' | 'back';
/** What happens, and the panel whose value the reader then reads. `null`: nobody's, so what the page itself holds, or `NOTHING` when the input names a panel that does not publish. */
type Step = readonly [Move, string | null, typeof NOTHING?];
const NOTHING = '없음';
const front = async (name: string) => { fireEvent.click(await screen.findByRole('tab', { name })); };
const named = () => {
  const line = within(within(drawer()).getByRole('group', { name: LABELS.store })).getByText(/^받는 선택/).textContent!.split(' · ');
  return line.length === 3 ? line[1]! : null;
};
/** What the body of the reader shows, once `publisher` has published its title, or the page holds «page» while nobody publishes. */
async function readNow(publisher: string | null) {
  if (publisher === null) await act(async () => { platform.setPage({ store: ['page'] }); });
  if (publisher !== null && screen.queryByRole('tab', { name: publisher })) {
    await front(publisher);
    fireEvent.click(await screen.findByText(`${publisher} 고르기`));
  }
  await front('table');
  return (await screen.findByText(/^읽은 값/)).textContent!.replace('읽은 값: ', '');
}
async function walk({ rules, drawn }: Crossed, start: number, steps: readonly Step[], publisher = 'bars') {
  let now: Now = { depth: start }, edited = false;
  await mount(rules, { add: ['table'], now }, Object.fromEntries(Object.entries(BODIES).filter(([key]) => rules.panels.some(panel => panel.key === key))), drawn);
  const go = async (next: Now) => { now = next; await act(async () => { move(next); }); };
  const check = async (where: string, expected: string | null, value = expected ?? 'page') => {
    expect(await readNow(expected), `the body, ${where}`).toBe(value);
    await openSettings('table');
    expect(named(), `the row, ${where}`).toBe(expected);
    // The drawer offers to hold a value exactly while the body reads one.
    expect((radio(LABELS.store!, '선택 유지') as HTMLButtonElement).disabled, `the hold, ${where}`).toBe(value === NOTHING);
  };
  for (const [index, [kind, expected, value]] of steps.entries()) {
    const where = `step ${index + 1}: ${kind}`;
    if (kind === 'edit') { await openSettings('table'); await choose(LABELS.store!, '강조만'); edited = true; }
    if (kind === 'open') await addPanel('bars');
    if (kind === 'deep') await go({ ...now, depth: 4 });
    if (kind === 'shallow') await go({ ...now, depth: 3 });
    if (kind === 'away') { await go({ ...now, away: [publisher] }); expect(screen.queryByRole('tab', { name: publisher })).toBeNull(); }
    if (kind === 'back') await go({ depth: now.depth });
    if (kind === 'behind') { await front(publisher); await front('home'); }
    if (kind === 'hide') {
      fireEvent.keyDown(await screen.findByRole('tab', { name: publisher }), { key: 'F10', shiftKey: true });
      fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
      await waitFor(() => expect(screen.queryByRole('tab', { name: publisher })).toBeNull());
    }
    if (edited) await check(where, expected, value);
  }
  const [last, expected] = steps.at(-1)!, [input] = await stored('table');
  // A hold names the panel its reference still names, and nobody when it took the value through a record.
  const record = rules.record.always ? rules.panels.some(({ inputs }) => inputs.store?.from) && input!.from.startsWith('matrix.') : input!.from.startsWith(`${reserved}.`);
  if (expected !== null || record) {
    await choose(LABELS.store!, '선택 유지');
    expect(named(), `held after ${last}`).toBe(record ? null : expected);
    await choose(LABELS.store!, '따라가기');
    expect(named(), `followed again after ${last}`).toBe(expected);
  } else expect(radio(LABELS.store!, '선택 유지')).toBeDisabled();
  // An ignored row names the panel the body reads once it is connected again.
  await choose(LABELS.store!, '무시');
  const ignored = named();
  await choose(LABELS.store!, '강조만');
  expect(await readNow(ignored), `connected again after ${last}`).toBe(ignored ?? 'page');
}

describe('a row names the panel whose value the body reads', () => {
  const LATER: Readonly<Record<string, readonly Step[]>> = {
    3: [['edit', null], ['open', 'bars'], ['deep', 'bars'], ['shallow', 'bars']],
    4: [['edit', 'bars'], ['shallow', null], ['open', 'bars'], ['deep', 'bars']],
  };
  const OPEN: Readonly<Record<string, readonly Step[]>> = {
    3: [['open', 'bars'], ['edit', 'bars'], ['deep', 'bars'], ['shallow', 'bars']],
    4: [['shallow', null], ['open', 'bars'], ['deep', 'bars'], ['edit', 'bars'], ['shallow', 'bars'], ['deep', 'bars']],
  };
  const ends = (away: Step): readonly Step[] => [['hide', 'bars'], ['behind', 'bars'], away];
  describe.each(Object.entries(CROSSED))('%s', (_name, crossed) => {
    // An edit while the publisher is open names it, so the reader has nothing once it is away. The record it names else reads the page.
    describe.each([['closed at the edit', LATER, ends(['away', null])], ['open at the edit', OPEN, ends(['away', null, NOTHING])]] as const)('%s', (_when, paths, last) => {
      const cells = [3, 4].flatMap(depth => last.map(end => [depth, end[0], end] as const));
      it.each(cells)('at depth %s, then %s', (depth, _end, end) => walk(crossed, depth, [...paths[depth]!, end]));
    });
  });

  it.each<[string, number, readonly Step[]]>([
    ['closed at the edit', 3, [['edit', null], ['deep', 'current'], ['open', 'bars'], ['away', 'current'], ['shallow', null], ['back', 'bars']]],
    ['open at the edit', 3, [['open', 'bars'], ['edit', 'bars'], ['deep', 'bars'], ['away', null, NOTHING], ['back', 'bars'], ['behind', 'bars'], ['hide', 'bars']]],
    ['the role publishes at the edit', 4, [['edit', 'current'], ['shallow', null, NOTHING],['deep', 'current']]],
  ])('a fixed role that publishes at one depth, %s', (_name, depth, steps) => walk(STEPPED, depth, steps));

  it.each([3, 4])('the default publisher, an always-saved role, at depth %s', depth =>
    walk(SAVED, depth, [['edit', 'matrix'], [depth === 3 ? 'deep' : 'shallow', 'matrix'], ['behind', 'matrix'], ['hide', 'matrix']], 'matrix'));
});

describe('a body of a menu that only declares reads what its drawer shows', () => {
  const applied = (panel: string) => ({ title: text(panel), render: (_: unknown, { reads }: OpenPanel) => <Applied panel={panel} reads={reads} /> });
  function Applied({ panel, reads }: { panel: string } & Pick<OpenPanel, 'reads'>) {
    const inputs = useAnalysisSelectionInputs(panel, reads);
    return <p data-testid={`reads-${panel}`}>받음: {inputs.applied.map(({ key, use }) => `${key} ${use}`).sort().join(', ') || '없음'} / 못 읽음: {inputs.unavailable.join() || '없음'}</p>;
  }
  const received = async (panel: string) => { await front(panel); return (await screen.findByTestId(`reads-${panel}`)).textContent; };
  const chart: PanelInstance = { id: 'chart-1', inputs: [], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field: 'quantity' }], split: { field: 'storeId' } } } };
  const record = instance('held-source', 'bars', [], [{ key: 'store', ...STORE }]);

  it.each([['alone', []], ['beside a made chart', [chart]]] as const)('the page value, for a follow of the reserved record while nobody publishes, %s', async (_name, more) => {
    await mount(RULES.drill, { graph: [record, instance('table', 'table', [follow('held-source.store')]), ...more] }, { table: applied('table') });
    expect(await received('table')).toBe('받음: store filter / 못 읽음: 없음');
  });

  it.each([
    ['calls the hook', false, 'nobody', []], ['calls the hook', false, 'an open panel', [instance('bars')]],
    ['only declares', true, 'nobody', []], ['only declares', true, 'an open panel', [instance('bars')]],
  ] as const)('a follow of another key of the reserved record reads nothing, in a menu that %s (%s) where %s publishes its own key', async (_name, only, _publisher, more) => {
    const rules = panelSlots({ source: { panel: 'bars', reserved }, keep: keepAll, panels: { bars: {}, spare: { role: true }, many: { inputs: { k0: { ...STORE, from: 'spare' } } }, table: { inputs: { store: STORE } } } });
    const graph = [instance('table', 'table', [{ ...follow('held-source.k0'), key: 'store' }]), ...more, instance('held-source', 'bars', [], [{ key: 'k0', ...STORE }])];
    await mount(rules, { graph }, { table: applied('table') }, () => ({}), only);
    expect(await received('table')).toBe('받음: 없음 / 못 읽음: store');
    await openSettings('table');
    expect(named()).toBeNull();
    expect(radio(LABELS.store!, '거르기')).toBeChecked();
    expect(radio(LABELS.store!, '선택 유지')).toBeDisabled();
    const saved = await act(() => views.saveAs({ name: 'cross-key', kind: 'menu-view' }));
    expect(saved.ok && saved.value.view.kind === 'menu-view' && JSON.stringify(saved.value.view.panels)).toBe(JSON.stringify({ version: 1, instances: graph }));
  });

  it.each([['calls the hook', false], ['only declares', true]] as const)('a panel only its depth draws, for a reader that names it, in a menu that %s', async (_name, only) => {
    const own = only ? { ...BODIES, bars: publisherBody('bars', 'bars', null) } : BODIES;
    await mount(RULES.moved, { add: ['table'], now: { depth: 4 } }, own, () => ({}), only);
    await openSettings('table');
    await choose(LABELS.store!, '강조만');
    expect(named()).toBe('bars');
    // The value on the page is not one the publisher has, and it says so.
    await front('bars');
    expect(await readNow(null)).toBe('없음');
    expect(await readNow('bars')).toBe('bars');
  });

  it.each([['leaves out', {}], ['reads from the page', { day: { ...DAY, none: 'page' } }]] as const)('an input the Registry declares and the rule %s, before and after an edit of another', async (_name, more) => {
    const rules = panelSlots({ source: { panel: 'bars', reserved }, keep: keepAll, panels: { bars: {}, both: { inputs: { store: STORE, ...more } } } });
    await mount(rules, { add: ['both'] }, { both: applied('both') });
    expect(await received('both')).toBe('받음: day filter, store filter / 못 읽음: 없음');
    await openSettings('both');
    const after = async (choice: string) => { await choose(LABELS.store!, choice); return received('both'); };
    expect(await after('강조만')).toBe('받음: day filter, store highlight / 못 읽음: 없음');
    expect(await after('선택 유지')).toBe('받음: day filter, store highlight / 못 읽음: 없음');
    expect(await after('무시')).toBe('받음: day filter / 못 읽음: 없음');
    // The connection is the reader's own: a save lists only what the rule connects.
    expect(await stored('both')).toEqual([]);
  });

  /** Reports days the period of the page is not in, by the documented call. `id`: the instance it says it is. */
  function Days({ id }: { id: string | undefined }) {
    const { availabilityCurrent } = useAnalysisSelectionOutput('days', 'day', { available: { from: 'D8', to: 'D9' }, ...(id !== undefined && { instanceId: id }) });
    return <p data-testid="current">{String(availabilityCurrent)}</p>;
  }
  const daysBody = (named: boolean) => ({ instance, slot }: OpenPanel) => ({ title: text(slot), render: () => <Days id={named ? instance.id : undefined} /> });
  const both = { inputs: { store: STORE } }, sources = { source: { panel: 'bars', reserved }, keep: keepAll } as const;
  const inDepth = { role: { depth: 4, slot: 'chart' } } as const;

  // A menu that calls the hook lists who publishes what its rules connect, so there a report says which instance it is. Everything else is the
  // declaration's, which knows no instance.
  const connectedDay = { inputs: { store: STORE, day: { ...DAY, from: 'days' } } };
  describe.each([
    ['only declares', true, 'no rule connects', both, false], ['only declares', true, 'a rule connects', connectedDay, false],
    ['calls the hook', false, 'no rule connects', both, false], ['calls the hook', false, 'a rule connects', connectedDay, true],
  ] as const)('a menu that %s (%s): what a publisher reports for an input %s', (_menu, only, _input, reader, byId) => {
    const PLACES = [['an open panel', {}, ['days', 'both'], 3, 'days'], ['a fixed role', { role: true }, ['both'], 3, 'days'], ['a panel its depth draws', inDepth, ['both'], 4, 'chart']] as const;
    it.each(PLACES.flatMap(place => [[...place, true], [...place, false]] as const))('%s %o %o at %s in %s, with an id: %s', async (_where, days, add, depth, slot, withId) => {
      const fixed = 'role' in days && days.role === true, rules = panelSlots({ ...sources, panels: { bars: {}, days, both: reader } });
      await mount(rules, { add: [...add], now: { depth } }, { both: applied('both'), ...(!fixed && { days: daysBody(withId) }) },
        () => fixed ? { days: { title: text('days'), render: () => <Days id={withId ? 'days' : undefined} /> } } : {}, only);
      const counts = withId === byId, read = (use: string) => counts ? `받음: store ${use} / 못 읽음: day` : `받음: day filter, store ${use} / 못 읽음: 없음`;
      await front(slot);
      expect(await received('both')).toBe(read('filter'));
      expect(screen.getByTestId('current')).toHaveTextContent(String(counts));
      await openSettings('both');
      await choose(LABELS.store!, '강조만');
      expect(await received('both')).toBe(read('highlight'));
      expect((await stored('both')).filter(({ key }) => key === 'store')).toEqual([follow('held-source.store', 'highlight')]);
    });
  });

  // A record beside the publisher is no second copy, and the hold that names it keeps its value.
  it('a publisher that reports without an id, beside the record a hold took its value from', async () => {
    const rules = panelSlots({ ...sources, panels: { bars: {}, days: {}, both: { inputs: { store: STORE, day: { ...DAY, from: 'days' } } }, calendar: { inputs: { day: { ...DAY, from: 'days' } } } } });
    const kept = instance('held-source-2', 'days', [], [{ key: 'day', ...DAY }]);
    await mount(rules, { graph: [record, instance('days', 'days', [], kept.outputs), instance('bars'), instance('calendar', 'calendar', [follow('days.day')]), instance('both', 'both', [hold('held-source.store')])] }, {
      both: applied('both'), calendar: applied('calendar'), days: daysBody(false),
      bars: { title: text('bars'), render: () => <NoId panel="bars" /> },
    });
    await front('days');
    await front('bars');
    expect(screen.getByTestId('no-id')).toHaveTextContent('true');
    expect(await received('calendar')).toBe('받음: 없음 / 못 읽음: day');
    expect(await received('both')).toBe('받음: store filter / 못 읽음: 없음');
  });
  function NoId({ panel, id }: { panel: string; id?: string }) {
    const { availabilityCurrent } = useAnalysisSelectionOutput(panel, 'store', { available: ['other'], ...(id !== undefined && { instanceId: id }) });
    return <p data-testid="no-id">{String(availabilityCurrent)}</p>;
  }

  it.each([
    ['calls the hook', false, true, 'false', '없음 / 못 읽음: day'], ['calls the hook', false, false, 'false', 'day filter / 못 읽음: 없음'],
    ['only declares', true, true, 'false', 'day filter / 못 읽음: 없음'], ['only declares', true, false, 'true', '없음 / 못 읽음: day'],
  ] as const)('two open copies in a menu that %s (%s), with ids: %s', async (_name, only, withId, copyCounts, result) => {
    const rules = panelSlots({ ...sources, panels: { bars: {}, days: {}, calendar: { inputs: { day: { ...DAY, from: 'days' } } } } });
    await mount(rules, { graph: [instance('days'), instance('days-2', 'days'), instance('calendar')] }, { calendar: applied('calendar'), days: daysBody(withId) }, () => ({}), only);
    await openSettings('calendar');
    await choose(LABELS.day!, '거르기');
    await front('saved-instance-days-2');
    expect(screen.getAllByTestId('current').at(-1)).toHaveTextContent(copyCounts);
    await front('days');
    expect(await received('calendar')).toBe(`받음: ${result}`);
  });

  it.each([['calls the hook', false, 'false', 'store filter / 못 읽음: 없음'], ['only declares', true, 'true', '없음 / 못 읽음: store']] as const)('a fixed role that steps aside for an open chart and reports without an id, in a menu that %s', async (_name, only, current, result) => {
    await mount(STEPPED.rules, { graph: [instance('bars')], add: ['table'], now: { depth: 4 } }, { table: applied('table'), bars: { title: text('bars'), render: () => <p>bars 본문</p> } },
      () => ({ current: { title: text('current'), declarationId: 'bars', render: () => <NoId panel="bars" /> } }), only);
    await front('current');
    expect(screen.getByTestId('no-id')).toHaveTextContent(current);
    expect(await received('table')).toBe(`받음: ${result}`);
  });

  describe.each([['calls the hook', false], ['only declares', true]] as const)('beside a made chart the view stored under its name, in a menu that %s', (_name, only) => {
    const days: PanelInstance = { ...chart, id: 'days' };
    it('a panel its depth draws publishes', async () => {
      const rules = panelSlots({ ...sources, panels: { bars: {}, days: inDepth, both: connectedDay } }), from = instance('held-source', 'bars', [], [{ key: 'day', ...DAY }]);
      await mount(rules, { graph: [from, days, instance('both', 'both', [follow('held-source.day')])], now: { depth: 4 } }, { both: applied('both'), days: daysBody(!only) }, () => ({}), only);
      await front('chart');
      expect(screen.getByTestId('current')).toHaveTextContent('true');
      expect(await received('both')).toBe('받음: 없음 / 못 읽음: day');
      await openSettings('both');
      expect(drawer()).toHaveTextContent('받는 선택 · chart · 고른 날짜');
    });
    it('two panels their depth draws each publish their own key', async () => {
      const rules = panelSlots({ source: { panel: 'regions', reserved }, keep: keepAll, panels: { days: { ...inDepth, beside: 'days-2' }, regions: { role: { depth: 4, slot: 'second' } }, both: connectedDay } });
      const ids: Record<string, string> = {};
      const second = ({ instance: { id }, slot }: OpenPanel) => { ids[slot] = id; return { title: text(slot), render: () => <NoId panel="regions" {...(!only && { id })} /> }; };
      const first = (open: OpenPanel) => { ids[open.slot] = open.instance.id; return daysBody(!only)(open); };
      await mount(rules, { graph: [days], add: ['both'], now: { depth: 4 } }, { both: applied('both'), days: first, regions: second }, () => ({ second: conditional(body({ slot: 'second' }), false) }), only);
      for (const slot of ['chart', 'second']) await front(slot);
      expect(ids).toEqual({ chart: 'days-3', second: 'regions' });
      const counted = async () => [await received('both'), screen.getByTestId('current').textContent, screen.getByTestId('no-id').textContent];
      expect(await counted()).toEqual(['받음: 없음 / 못 읽음: day,store', 'true', 'true']);
      await openSettings('both');
      await choose(LABELS.day!, '강조만');
      expect(await counted()).toEqual(['받음: 없음 / 못 읽음: day,store', 'true', 'true']);
    });
  });

  it('the key a lent panel writes and one that only arrives with a link, after an edit of another', async () => {
    const rules = panelSlots({ ...sources, panels: { bars: {}, loan: { inputs: { store: STORE } } } });
    function Lent() { return <p data-testid="current">{String(useAnalysisSelectionOutput('lender/trend', 'loanDay', { available: { from: 'D8', to: 'D9' } }).availabilityCurrent)}</p>; }
    await mount(rules, { add: ['loan'] }, { loan: applied('loan') });
    await act(async () => { platform.setPage({ loanDay: ['D1/D2'], arrivedDay: ['D1/D2'] }); });
    expect(await received('loan')).toBe('받음: arrivedDay filter, loanDay filter, store filter / 못 읽음: 없음');
    await openSettings('loan');
    await choose(LABELS.store!, '강조만');
    expect(await received('loan')).toBe('받음: arrivedDay filter, loanDay filter, store highlight / 못 읽음: 없음');
    cleanup();
    await mount(rules, { add: ['loan'] }, { loan: applied('loan'), bars: { title: text('bars'), render: () => <Lent /> } });
    await act(async () => { platform.setPage({ loanDay: ['D1/D2'] }); });
    await openSettings('loan');
    await choose(LABELS.store!, '강조만');
    await addPanel('bars');
    expect(await screen.findByTestId('current')).toHaveTextContent('true');
    expect(await received('loan')).toBe('받음: store highlight / 못 읽음: loanDay');
  });

  it('two fixed roles that filter by each other: neither report counts, and the chips keep their order', async () => {
    const report = (panel: string, key: string, available: Parameters<typeof useAnalysisSelectionOutput>[2]) => function Report() {
      const { availabilityCurrent } = useAnalysisSelectionOutput(panel, key, available);
      return <p data-testid={`report-${panel}`}>{String(availabilityCurrent)}</p>;
    };
    const Sales = report('sales', 'store', { available: ['other'] }), Dates = report('days', 'day', { available: { from: 'D8', to: 'D9' } });
    await mount(RULES.two, { add: ['both'] }, { both: applied('both') }, () => ({ sales: { title: text('sales'), render: () => <Sales /> }, days: { title: text('days'), render: () => <Dates /> } }), true);
    for (const slot of ['sales', 'days']) await front(slot);
    const now = async () => [await received('both'), ...['sales', 'days'].map(panel => screen.getByTestId(`report-${panel}`).textContent), chips.filter(({ key }) => key === 'store' || key === 'day').map(({ key, after, available }) => [key, after, available])];
    const order = [['store', null, true], ['day', 'store', true]];
    expect(await now()).toEqual(['받음: day filter, store filter / 못 읽음: 없음', 'false', 'false', order]);
    await openSettings('both');
    await choose(LABELS.store!, '강조만');
    expect(await now()).toEqual(['받음: day filter, store highlight / 못 읽음: 없음', 'false', 'false', order]);
  });

  it('an input the Registry lists as both keeps its filter when it is saved and changed', async () => {
    const rules = panelSlots({ ...sources, panels: { bars: {}, mixed: { inputs: { store: STORE } } } });
    await mount(rules, { add: ['mixed'] }, { mixed: applied('mixed') });
    expect(await received('mixed')).toBe('받음: store filter, store highlight / 못 읽음: 없음');
    expect(await stored('mixed')).toEqual([follow('held-source.store')]);
    for (const id of ['asked', copy]) await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
    expect(await received('mixed')).toBe('받음: store filter, store highlight / 못 읽음: 없음');
    await openSettings('mixed');
    expect(radio(LABELS.store!, '거르기')).toBeChecked();
    await choose(LABELS.store!, '선택 유지');
    expect(await received('mixed')).toBe('받음: store filter, store highlight / 못 읽음: 없음');
  });

  it.each([['calls the hook', false], ['only declares', true]] as const)('no graph holds the name of the page value, in a menu that %s: every edit, saved and reopened', async (_name, only) => {
    const seen: Record<string, OpenPanel['reads']> = {};
    const reader = ({ slot, reads }: OpenPanel) => { seen[slot] = reads; return { title: text(slot), render: () => <Applied panel="table" reads={reads} /> }; };
    await mount(RULES.drill, { add: ['table'] }, { ...BODIES, table: reader }, () => ({}), only);
    /** What the body reads is as said, before and after a save is opened again, and only a panel is named in what is saved. */
    const kept = async (names: 'page' | 'panel' | 'nothing') => {
      const read = () => seen.table?.map(({ from }) => from.startsWith('.') ? 'page' : 'panel').join() || 'nothing';
      expect(read()).toBe(names);
      const written = await stored('table');
      await act(async () => { expect(await views.select('asked')).toMatchObject({ ok: true }); });
      delete seen.table;
      await act(async () => { expect(await views.select(copy)).toMatchObject({ ok: true }); });
      await front('table');
      expect(read()).toBe(names);
      expect(await stored('table')).toEqual(written);
      expect(written.filter(({ from }) => !/^(held-source|bars)\.store$/.test(from))).toEqual([]);
      return written.map(({ mode, use }) => `${mode} ${use ?? '-'}`).join();
    };
    const choice = async (name: string) => { await openSettings('table'); await choose(LABELS.store!, name); };
    await choice('강조만');
    expect(await kept('page')).toBe('follow highlight');
    await choice('거르기');
    expect(await kept('page')).toBe('follow filter');
    await choice('선택 유지');
    expect(await kept(only ? 'page' : 'panel')).toBe('hold -');
    await choice('따라가기');
    expect(await kept('page')).toBe('follow -');
    await choice('무시');
    expect(await kept('nothing')).toBe('');
    await choice('거르기');
    expect(await kept('page')).toBe('follow filter');
    await addPanel('bars');
    expect(await kept(only ? 'page' : 'panel')).toBe('follow filter');
  });

  it('two panels that read each other, one of them only to highlight', async () => {
    const rules = panelSlots({ source: { panel: 'bars', reserved }, keep: keepAll, panels: {
      bars: { role: true }, map: { inputs: { store: { ...STORE, from: 'plan' } } }, plan: { inputs: { day: { ...DAY, from: 'map' } } },
    } });
    await mount(rules, { add: ['map', 'plan'] }, { map: applied('map'), plan: applied('plan') });
    expect(await received('map')).toBe('받음: store highlight / 못 읽음: 없음');
    expect(await received('plan')).toBe('받음: day filter / 못 읽음: 없음');
    expect(await stored('map')).toEqual([follow('plan.store', 'highlight')]);
    expect(await stored('plan')).toEqual([follow('map.day')]);
  });
});
