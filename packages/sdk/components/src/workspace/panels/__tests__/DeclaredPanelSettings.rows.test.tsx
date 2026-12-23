// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, NO_FEATURES, PANEL_INSTANCE_INPUTS_MAX, type MenuChartFields, type PanelDeclaration, type PanelInstance } from '@ap/contracts';
import { AnalysisSelectionInstances, createRegistry, I18nProvider, PlatformProvider, useAnalysisSelectionInputs, useAnalysisSelectionOutput } from '@ap/kernel';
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
const KEYS = ['store', 'day', ...MANY], PAGE_KEYS = [...KEYS, 'pins'];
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
    lentPanels: [{ source: 'lender/trend', context: { time: { kind: 'context', key: 'time' } } }],
    panels: [
      ...registeredFor(rules).map(([id, { reads = {}, publishes = [] }]) => {
        const page = Object.entries(reads).map(([key, selection]) => ({ key, selection }));
        return panelOf(id, 'orders', { ...(id === 'map' ? { displayInputs: { page } } : { queryInputs: { context: ['time'], page } }),
          outputs: publishes.map(key => ({ key, action: 'select' as const, selection: { ...(key === 'store' ? STORE : DAY), label: text(LABELS[key]!) } })) });
      }),
      ...['source', 'spare'].map((id, half) => panelOf(id, 'orders', { outputs: MANY.filter((_, index) => half === 0 ? index > 0 : index === 0).map(key => ({ key, action: 'select' as const, selection: { ...STORE, label: text(key) } })) })),
      panelOf('many', 'orders', { queryInputs: { context: ['time'], page: MANY.map(key => ({ key, selection: 'filter' as const })) } }),
    ],
    features: { ...NO_FEATURES, savedView: true }, savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  }), testMenu({ id: 'lender', path: '/lender', primary: false, label: text('빌려주는 메뉴'), context, panels: [panelOf('trend', 'lender', { endpoints: [{ id: 'lender.trend', menuId: 'lender', permission: 'platform:view', requiresScope: false, context: { time: 'apply' } }] })] })],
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

let views: SavedViews;
function DrawerSlot() { views = useSavedViews(); const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
const CONTEXT = { from: '2026-11-01T00:00:00', to: '2026-11-08T00:00:00' };
async function mount(rules: PanelSlotRules, { graph, add = [], now = {} }: Pick<SettingsCase, 'graph' | 'add' | 'now'>, bodies = {}, drawn?: (depth: number | undefined) => object) {
  window.history.replaceState(null, '', '/orders?v=1&scopeId=MEM');
  const session = testSession(['platform:view', 'analytics:view']);
  const page = [...Object.entries(PAGE), ...MANY.map(key => [key, ['S1']] as const), ['pins', now.pins ?? []] as const].flatMap(([key, values]) => values.map(value => [key, value] as const));
  const store = createFakeSavedViewStore([testSavedView({
    id: 'asked', kind: 'menu-view', name: 'asked', menuId: 'orders', menuSchemaVersion: 1, context: CONTEXT, page: page as [string, string][], chartOptions: {}, layout: null,
    panels: graph ? { version: 1, instances: [...graph] } : null,
  })]);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registryOf(rules)} savedViews={store}>
    <DetailPanelSlotProvider><DrawerSlot /><main tabIndex={-1}>{now.away || now.status || drawn ? <Hooked rules={rules} now={now} bodies={bodies} drawn={drawn} /> : <DeclaredWorkspace {...menuOf(rules, now.depth ?? 3, bodies)} />}</main></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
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
let copies = 0;
const stored = async (id: string) => {
  const result = await act(() => views.saveAs({ name: `copy-${copies += 1}`, kind: 'menu-view' }));
  if (!result.ok || result.value.view.kind !== 'menu-view') throw new Error('not saved');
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

const WORDS = { filter: '거르기', highlight: '강조만', ignore: '무시', follow: '따라가기', hold: '붙잡기' } as const;
type Word = keyof typeof WORDS;
const CHOICES = Object.keys(WORDS) as Word[];
/** What the drawer says for a row of the table: the line, what is chosen, what can be chosen and the held value. */
const said = (row: string) => {
  const [line, chosen, choices] = row.split(' | ') as [string, string, string], [from, publisher] = line.split(' < ') as [string, string], [use, mode, held] = chosen.split(' ') as [Word, Word, string?];
  const label = LABELS[from.split('.')[1]!]!, offered = choices.split(' ').map(choice => choice.split('=')[0]);
  return { line: `받는 선택 · ${publisher === '–' ? '' : `${publisher} · `}${label}`, chosen: [WORDS[use], WORDS[mode]], offered: CHOICES.filter(choice => offered.includes(choice)).map(choice => WORDS[choice]), held: held ? `붙잡은 값 · ${held.replace('–', ' – ')}` : null };
};
const read = (row: HTMLElement) => {
  const radios = within(row).getAllByRole('radio'), names = (list: HTMLElement[]) => list.map(item => item.textContent);
  const lines = [...row.querySelectorAll('p')].map(line => line.textContent);
  return { line: lines[0], chosen: names(radios.filter(item => item.getAttribute('aria-checked') === 'true')), offered: names(radios.filter(item => !(item as HTMLButtonElement).disabled)), held: lines.find(line => line?.startsWith('붙잡은 값')) ?? null };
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
function Publisher({ panel, name, id = panel }: { panel: string; name: string; id?: string }) {
  const { select } = useAnalysisSelectionOutput(panel, 'store', { instanceId: id, available: [name] });
  return <button type="button" onClick={() => select({ shape: 'set', values: [name] })}>{name} 고르기</button>;
}
function Reader({ reads }: Pick<OpenPanel, 'reads'>) {
  const { applied } = useAnalysisSelectionInputs('table', reads);
  return <p>읽은 값: {applied.map(({ selection }) => selection.shape === 'set' ? selection.values.join() : '').join() || '없음'}</p>;
}
const publisherBody = (panel: string, name = panel, id = panel) => ({ title: text(name), render: () => <Publisher panel={panel} name={name} id={id} /> });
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
/** Another reader of the same key names the default publisher: the page keeps one publisher of a key, and both read that one. */
const SHARED: Crossed = {
  rules: panelSlots({ source: { panel: 'sales', reserved }, keep: keepAll, panels: { sales: { role: true }, bars: {}, ...reading('bars'), near: { inputs: { store: STORE } } } }),
  drawn: () => ({ sales: publisherBody('sales') }),
};

type Move = 'edit' | 'open' | 'deep' | 'shallow' | 'hide' | 'behind' | 'away' | 'back';
/** What happens, and the panel whose value the reader then reads. `null`: nobody's. */
type Step = readonly [Move, string | null];
const front = async (name: string) => { fireEvent.click(await screen.findByRole('tab', { name })); };
const named = () => {
  const line = within(within(drawer()).getByRole('group', { name: LABELS.store })).getByText(/^받는 선택/).textContent!.split(' · ');
  return line.length === 3 ? line[1]! : null;
};
/** What the body of the reader shows, once `publisher` has published its title. */
async function readNow(publisher: string | null) {
  if (publisher !== null && screen.queryByRole('tab', { name: publisher })) {
    await front(publisher);
    fireEvent.click(await screen.findByText(`${publisher} 고르기`));
  }
  await front('table');
  const value = (await screen.findByText(/^읽은 값/)).textContent!.replace('읽은 값: ', '');
  return value === '없음' ? null : value;
}
async function walk({ rules, drawn }: Crossed, start: number, steps: readonly Step[], publisher = 'bars') {
  let now: Now = { depth: start }, edited = false;
  await mount(rules, { add: ['table'], now }, Object.fromEntries(Object.entries(BODIES).filter(([key]) => rules.panels.some(panel => panel.key === key))), drawn);
  const go = async (next: Now) => { now = next; await act(async () => { move(next); }); };
  const check = async (where: string, expected: string | null) => {
    expect(await readNow(expected), `the body, ${where}`).toBe(expected);
    await openSettings('table');
    expect(named(), `the row, ${where}`).toBe(expected);
  };
  for (const [index, [kind, expected]] of steps.entries()) {
    const where = `step ${index + 1}: ${kind}`;
    if (kind === 'edit') { await openSettings('table'); await choose(LABELS.store!, '강조만'); edited = true; }
    if (kind === 'open') await addPanel('bars');
    if (kind === 'deep') await go({ ...now, depth: 4 });
    if (kind === 'shallow') await go({ ...now, depth: 3 });
    if (kind === 'away') await go({ ...now, away: [publisher] });
    if (kind === 'back') await go({ depth: now.depth });
    if (kind === 'behind') { await front(publisher); await front('home'); }
    if (kind === 'hide') {
      fireEvent.keyDown(await screen.findByRole('tab', { name: publisher }), { key: 'F10', shiftKey: true });
      fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
      await waitFor(() => expect(screen.queryByRole('tab', { name: publisher })).toBeNull());
    }
    if (edited) await check(where, expected);
  }
  const [last, expected] = steps.at(-1)!, [input] = await stored('table');
  // A hold names the panel its reference still names, and nobody when it took the value through a record.
  const record = rules.record.always ? rules.panels.some(({ inputs }) => inputs.store?.from) && input!.from.startsWith('matrix.') : input!.from.startsWith(`${reserved}.`);
  if (expected !== null || record) {
    await choose(LABELS.store!, '붙잡기');
    expect(named(), `held after ${last}`).toBe(record ? null : expected);
    await choose(LABELS.store!, '따라가기');
    expect(named(), `followed again after ${last}`).toBe(expected);
  } else expect(radio(LABELS.store!, '붙잡기')).toBeDisabled();
  // An ignored row names the panel the body reads once it is connected again.
  await choose(LABELS.store!, '무시');
  const ignored = named();
  await choose(LABELS.store!, '강조만');
  expect(await readNow(ignored), `connected again after ${last}`).toBe(ignored);
}

describe('a row names the panel whose value the body reads', () => {
  const LATER: Readonly<Record<string, readonly Step[]>> = {
    3: [['edit', null], ['open', 'bars'], ['deep', 'bars'], ['shallow', 'bars']],
    4: [['edit', null], ['shallow', null], ['open', 'bars'], ['deep', 'bars']],
  };
  const OPEN: Readonly<Record<string, readonly Step[]>> = {
    3: [['open', 'bars'], ['edit', 'bars'], ['deep', 'bars'], ['shallow', 'bars']],
    4: [['shallow', null], ['open', 'bars'], ['deep', 'bars'], ['edit', 'bars'], ['shallow', 'bars'], ['deep', 'bars']],
  };
  const ENDS: readonly Step[] = [['hide', 'bars'], ['behind', 'bars'], ['away', null]];
  describe.each(Object.entries(CROSSED))('%s', (_name, crossed) => {
    describe.each([['closed at the edit', LATER], ['open at the edit', OPEN]] as const)('%s', (_when, paths) => {
      // `project` still draws a panel in the slot of its own depth while it is `away`: which of the two is meant is not the drawer's to say.
      const cells = [3, 4].flatMap(depth => ENDS.filter(([end]) => depth === 3 || end !== 'away').map(end => [depth, end[0], end] as const));
      it.each(cells)('at depth %s, then %s', (depth, _end, end) => walk(crossed, depth, [...paths[depth]!, end]));
    });
  });

  it.each<[string, number, readonly Step[]]>([
    ['closed at the edit', 3, [['edit', null], ['deep', 'current'], ['open', 'bars'], ['away', 'current'], ['shallow', null], ['back', 'bars']]],
    ['open at the edit', 3, [['open', 'bars'], ['edit', 'bars'], ['deep', 'bars'], ['away', null], ['back', 'bars'], ['behind', 'bars'], ['hide', 'bars']]],
    ['the role publishes at the edit', 4, [['edit', 'current'], ['shallow', null], ['deep', 'current']]],
  ])('a fixed role that publishes at one depth, %s', (_name, depth, steps) => walk(STEPPED, depth, steps));

  it.each([3, 4])('the default publisher, an always-saved role, at depth %s', depth =>
    walk(SAVED, depth, [['edit', 'matrix'], [depth === 3 ? 'deep' : 'shallow', 'matrix'], ['behind', 'matrix'], ['hide', 'matrix']], 'matrix'));

  it('two readers of one key that name different publishers', () => walk(SHARED, 3, [['edit', 'sales'], ['deep', 'sales']], 'sales'));
});
