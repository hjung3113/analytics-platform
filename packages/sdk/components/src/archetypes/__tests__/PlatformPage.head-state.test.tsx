import { useState } from 'react';
import { act, cleanup, render, screen, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { PlatformPageOneLineHead } from '../pageHost';
import { PlatformPage } from '../PlatformPage';
import { usePageHeadFocus } from '../usePageHeadFocus';
import { WorkspaceQueryBarRow } from '../WorkspaceQueryBar';
import { useReportQueryBarStatus } from '../../filters/QueryBarStatus';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { installResizeObserver } from '../../dock/__tests__/harness';

const observer = installResizeObserver();
afterAll(() => observer.restore());
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem('platform:tab:u1', 'a');
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const STORED = 'platform:page-head-collapsed:v1:u1:home';
const menu = (id: string, path: string) => testMenu({
  id, path, group: groupId('overview'), pageType: 'analysis', context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
});
const registryOf = (mode: 'apply' | 'live') => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('home', '/'), primary: true, query: { mode } }, { ...menu('other', '/other'), primary: false }],
});

type Issue = 'grain' | 'line';
type Shape = { place: 'head' | 'row' | 'line'; issues: Issue[]; notes: boolean; notesOnly: boolean; textOnly: boolean; oneLine: boolean; actions: boolean; reason: string; summary: boolean; search: boolean };

function Bar({ folded }: { folded: boolean }) {
  useReportQueryBarStatus({ folded, editing: false, reasonKeys: [] });
  const [pin, setPin] = useState<HTMLDivElement | null>(null);
  return <><section aria-label="조회 조건">
    <WorkspaceQueryBarRow render={active => active
      ? <WorkspaceQueryBarRow line={{ query: [], queryOpen: false, queryEditorId: 'q', onQueryChip: () => {}, queryHandle: <button type="button">조회</button>, actions: null, pinnedTarget: pin, chip: { query: '', page: '' } }} />
      : folded ? <WorkspaceQueryBarRow /> : <button type="button">조회</button>} />
  </section><div ref={setPin} /></>;
}

const panels = [{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }];
/** Takes focus itself when it arrives, as a panel with a search field does. */
const searchPanels = [{ ...panels[0]!, render: () => <input aria-label="찾기" ref={node => { node?.focus(); }} /> }];
const presets = [{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group' as const, panels: ['chart'] } }];

function Screen({ place, issues, notes, notesOnly, textOnly, actions, reason, summary, search, flow }: Shape & { flow: boolean }) {
  const { route } = useHostPlatform();
  tabs = useMainTabOptional();
  if (route?.menu.id !== 'home') return <p>다른 화면</p>;
  return <PlatformPage key={tabs?.screenKey} layout={flow ? 'flow' : 'fill'} secondaryActions={actions ? <button type="button">내보내기</button> : undefined} contextExtension={notesOnly ? undefined : textOnly ? <p>글만 있는 조건</p> : <label>메모<input type="text" /></label>}
    contextNotes={notes || notesOnly ? [<p key="n">안내 글</p>] : []}
    queryBarExtension={{ appliedPageSummary: summary ? [{ key: 'grain', label: '집계', value: '시간' }] : undefined, issues: issues.map(key => ({ key, label: key, reason })) }}>
    {place === 'line'
      ? <PanelWorkspace persistKey="head-state" label={{ ko: '작업 영역', en: 'Workspace' }} initialPreset="default" initialMode="fit" panels={search ? searchPanels : panels} presets={presets} />
      : <p>body</p>}
  </PlatformPage>;
}

let tabs: ReturnType<typeof useMainTabOptional> = null;
const settle = (move: () => void = () => {}) => act(async () => {
  move();
  for (let i = 0; i < 6; i += 1) await new Promise(done => setTimeout(done, 0));
});

async function mount(from: Partial<Shape> = {}, { stored, mainTabs = false, mode = 'apply', flow = false }: { stored?: boolean; mainTabs?: boolean; mode?: 'apply' | 'live'; flow?: boolean } = {}) {
  if (stored !== undefined) localStorage.setItem(STORED, String(stored));
  const adapter = testAdapter({ session: () => session });
  let shape: Shape = { place: 'head', issues: [], notes: false, notesOnly: false, textOnly: false, oneLine: false, actions: false, reason: '잘못된 값', summary: true, search: false, ...from };
  const registry = registryOf(mode);
  const page = () => <I18nProvider><PlatformPageOneLineHead.Provider value={shape.oneLine}><PlatformProvider registry={registry} adapter={adapter} mainTabs={mainTabs} slots={{ contextBar: <Bar folded={shape.place === 'row'} /> }}>
    <Screen {...shape} flow={flow} />
  </PlatformProvider></PlatformPageOneLineHead.Provider></I18nProvider>;
  const { rerender } = render(page());
  await settle();
  const user = userEvent.setup();
  return {
    set: (patch: Partial<Shape>) => { shape = { ...shape, ...patch }; return settle(() => rerender(page())); },
    press: async (name: string | RegExp) => { await user.click(screen.getByRole('button', { name })); await settle(); },
    write: () => user.type(screen.getByRole('textbox', { name: '메모' }), 'x'),
    focus: (name: string | RegExp) => act(async () => { screen.getByRole('button', { name }).focus(); }),
    escape: async () => { await user.keyboard('{Escape}'); await settle(); },
  };
}
const session = testSession(['platform:view']);

const EXPAND = '페이지 머리 펼치기';
const COLLAPSE = '페이지 머리 접기';
const CONDITIONS = /^페이지 조건/;
const PIN = '편집기 고정';

/** What is open, whichever place draws it. */
function form() {
  const editor = document.querySelector('[data-context-editor-pinned], [data-context-editor-retained]');
  if (editor) return editor.hasAttribute('data-context-editor-pinned') ? 'pinned' : 'temporary';
  if (screen.queryByRole('dialog')) return 'popover';
  return document.querySelector('[data-page-head]')?.getAttribute('data-collapsed') === 'false' ? 'head' : 'closed';
}
const stored = () => localStorage.getItem(STORED);

describe('the stored choice', () => {
  it('stays when Escape closes a temporary or pinned editor in the head', async () => {
    for (const pinned of [false, true]) {
      const page = await mount({ place: 'line' }, { stored: false });
      await page.press(CONDITIONS);
      if (pinned) await page.press(PIN);
      await page.set({ place: 'head' });
      expect(form()).toBe(pinned ? 'pinned' : 'temporary');
      await page.write();
      await page.escape();
      expect([form(), stored()]).toEqual(['closed', 'false']);
      expect(screen.getByRole('button', { name: EXPAND })).toHaveFocus();
      cleanup();
    }
  });

  it('is written by the head\'s own buttons, not by «접기» of the folded bar', async () => {
    const page = await mount();
    await page.press(EXPAND);
    expect(stored()).toBe('false');
    await page.write();
    await page.set({ place: 'row' });
    await page.press(COLLAPSE);
    expect([form(), stored()]).toEqual(['closed', 'false']);
    await page.set({ place: 'head' });
    await page.press(COLLAPSE);
    expect([form(), stored()]).toEqual(['closed', 'true']);
  });
});

it('keeps the last choice on the screen when the browser refuses to store it', async () => {
  const page = await mount({}, { stored: false });
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  await page.press(COLLAPSE);
  await page.set({ place: 'row' });
  await page.set({ place: 'head' });
  expect([form(), stored()]).toEqual(['closed', 'false']);
});

describe('a live page, where the applied values can come late or leave for a while', () => {
  it('keeps the editor and focus of page conditions in use on a flow page when the line takes them', async () => {
    const page = await mount({ summary: false }, { mode: 'live', flow: true });
    await page.write();
    await page.set({ summary: true });
    expect(form()).toBe('temporary');
    expect(screen.getByRole('textbox', { name: '메모' })).toHaveFocus();
  });

  it('starts the line closed when the page conditions of a flow page were not used', async () => {
    const page = await mount({ summary: false }, { mode: 'live', flow: true });
    await page.set({ summary: true });
    expect(form()).toBe('closed');
  });

  it.each([['closed', false], ['temporary', false], ['pinned', true]] as const)('brings a %s editor back to the line of a flow page with the same input', async (want, pin) => {
    const page = await mount({}, { mode: 'live', flow: true });
    if (want !== 'closed') await page.press(CONDITIONS);
    if (pin) await page.press(PIN);
    const input = document.querySelector('input[type="text"]');
    await page.set({ summary: false });
    expect(screen.getByRole('textbox', { name: '메모' }) === input).toBe(true);
    await page.set({ summary: true });
    expect(form()).toBe(want);
    expect(document.querySelector('input[type="text"]') === input).toBe(true);
  });

  it('does not open the notes again after they left the line', async () => {
    const page = await mount({ notesOnly: true }, { mode: 'live' });
    await page.press('안내 1');
    expect(form()).toBe('popover');
    await page.set({ summary: false });
    await page.set({ summary: true });
    expect(screen.getByRole('button', { name: '안내 1' })).toBeVisible();
    expect(form()).toBe('closed');
  });
});

describe('a popover the person opened but did not use', () => {
  it.each([['line', 'head'], ['line', 'row'], ['row', 'head'], ['row', 'line']] as const)('goes from the %s to the %s as the temporary editor', async (from, to) => {
    const page = await mount({ place: from });
    await page.press(CONDITIONS);
    expect(form()).toBe('popover');
    await page.set({ place: to });
    expect([form(), stored()]).toEqual(['temporary', null]);
  });

  it.each([['line', 'head'], ['line', 'row'], ['row', 'head'], ['row', 'line']] as const)('keeps focus in the editor from the %s to the %s', async (from, to) => {
    const page = await mount({ place: from, textOnly: true });
    await page.press(CONDITIONS);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await page.set({ place: to });
    expect(screen.getByRole('button', { name: from === 'line' ? PIN : to === 'line' ? '닫기' : COLLAPSE })).toHaveFocus();
  });

  it('ends with the place when the page has notes only', async () => {
    const page = await mount({ place: 'row', notesOnly: true });
    await page.press(CONDITIONS);
    expect(form()).toBe('popover');
    await page.set({ place: 'line' });
    await page.set({ place: 'row' });
    expect(form()).toBe('closed');
    await page.press(CONDITIONS);
    await page.set({ place: 'head' });
    expect(form()).toBe('closed');
  });
});

describe('an invalid key', () => {
  it('opens the head when it takes its place, also if the key arrived while the bar was folded', async () => {
    const page = await mount({ place: 'row' });
    await page.set({ issues: ['grain'] });
    await page.set({ place: 'head' });
    expect([form(), stored()]).toEqual(['head', null]);
  });

  it('does not open the head again after it was fixed in the folded bar', async () => {
    const page = await mount({ issues: ['grain'] });
    await page.set({ place: 'row' });
    await page.set({ issues: [] });
    await page.set({ place: 'head' });
    expect(form()).toBe('closed');
  });

  it.each<[string, (page: Awaited<ReturnType<typeof mount>>) => Promise<unknown>]>([
    ['«접기» in the head', page => page.press(COLLAPSE)],
    ['Escape in the folded bar', async page => { await page.set({ place: 'row' }); await page.press(CONDITIONS); await page.escape(); }],
    ['the trigger on the line', async page => { await page.set({ place: 'line' }); await page.press(CONDITIONS); await page.press(CONDITIONS); }],
    ['Escape on the line, for a key that arrived there', async page => {
      await page.set({ issues: [] });
      await page.set({ place: 'line' });
      await page.set({ issues: ['grain'] });
      await page.press(CONDITIONS);
      await page.escape();
    }],
  ])('stays closed after %s until it is fixed and another appears', async (_, close) => {
    const page = await mount({ issues: ['grain'] }, { stored: true });
    expect(form()).toBe('head');
    await close(page);
    for (const place of ['line', 'head'] as const) await page.set({ place });
    expect(form()).toBe('closed');
    // Another key is news; so is the same key after it was fixed.
    for (const issues of [['grain', 'line'], []] as Issue[][]) {
      await page.set({ place: 'row', issues });
      await page.set({ place: 'head' });
      expect(form()).toBe(issues.length > 0 ? 'head' : 'closed');
    }
    await page.set({ place: 'row', issues: ['grain'] });
    await page.set({ place: 'head' });
    expect([form(), stored()]).toEqual(['head', 'true']);
  });
});

it('takes an invalid key for the same one when only the words of its reason change', async () => {
  const page = await mount({ issues: ['grain'] });
  await page.press(COLLAPSE);
  await page.set({ reason: 'Invalid value' });
  await page.set({ place: 'row' });
  await page.set({ place: 'head' });
  expect(form()).toBe('closed');
});

describe('another in-app tab and back', () => {
  const trip = async () => {
    await settle(() => { tabs?.activate('b', '/other', []); });
    expect(screen.getByText('다른 화면')).toBeInTheDocument();
    await settle(() => { tabs?.activate('a', '/', []); });
  };

  it('keeps an invalid key closed that the person closed, and opens for a new one', async () => {
    const page = await mount({ issues: ['grain'] }, { stored: true, mainTabs: true });
    await page.press(COLLAPSE);
    await trip();
    expect(form()).toBe('closed');
    // A trip with the key fixed forgets it.
    await page.set({ issues: [] });
    await trip();
    await page.set({ place: 'row', issues: ['grain'] });
    await page.set({ place: 'head' });
    expect(form()).toBe('head');
  });

  it('starts a pinned editor closed again', async () => {
    const page = await mount({ place: 'line' }, { mainTabs: true });
    await page.press(CONDITIONS);
    await page.press(PIN);
    expect(form()).toBe('pinned');
    await trip();
    expect(form()).toBe('closed');
  });
});

type Page = Awaited<ReturnType<typeof mount>>;
describe('focus on a control of the head when the page moves it', () => {
  const NOTES = '안내 1';
  const MENU = '더보기';
  const UNPIN = '편집기 고정 해제';
  const at = (name: string | RegExp) => (page: Page) => page.focus(name);
  /** A line that fits one of its parts at most, until it is given more room. */
  const narrowLine = (from = 40) => {
    let room = from;
    const isRow = (element: Element | null) => element?.hasAttribute('data-workspace-query-row') === true;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return isRow(this) ? room : 0; });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const parent = this.parentElement;
      return isRow(parent) && parent ? new DOMRect(0, 0, ([...parent.children].indexOf(this) + 1) * 60, 32) : new DOMRect(0, 0, 0, 0);
    });
    return (width: number) => { room = width; };
  };
  const temporaryOnLine = async (page: Page) => { await page.press(EXPAND); await page.set({ place: 'line' }); };
  const pinned = (name: string | RegExp = CONDITIONS) => async (page: Page) => { await page.press(name); await page.press(PIN); };

  it.each<[string, Partial<Shape>, (page: Page) => Promise<unknown>, Shape['place'], string | RegExp]>([
    ['closed: head to row', {}, at(EXPAND), 'row', CONDITIONS],
    ['closed: head to line', {}, at(EXPAND), 'line', CONDITIONS],
    ['closed: row to head', { place: 'row' }, at(CONDITIONS), 'head', EXPAND],
    ['closed: row to line', { place: 'row' }, at(CONDITIONS), 'line', CONDITIONS],
    ['closed: line to head', { place: 'line' }, at(CONDITIONS), 'head', EXPAND],
    ['closed: line to row', { place: 'line' }, at(CONDITIONS), 'row', CONDITIONS],
    ['opened by an invalid key: line to head', { place: 'line', issues: ['grain'] }, at(CONDITIONS), 'head', COLLAPSE],
    ['temporary: line to head', {}, temporaryOnLine, 'head', COLLAPSE],
    ['temporary: line to row', {}, temporaryOnLine, 'row', COLLAPSE],
    ['pinned: line to head', { place: 'line' }, pinned(), 'head', UNPIN],
    ['pinned: line to row', { place: 'line' }, pinned(), 'row', UNPIN],
    ['notes button: line to head', { place: 'line', notes: true }, at(NOTES), 'head', EXPAND],
    ['notes popover: line to head', { place: 'line', notes: true }, page => page.press(NOTES), 'head', EXPAND],
    ['notes only: head to line', { notesOnly: true }, at(EXPAND), 'line', NOTES],
    ['notes only: line to head', { place: 'line', notesOnly: true }, at(NOTES), 'head', EXPAND],
    ['`⋯` of the line to `⋯` of the title row', { place: 'line', oneLine: true, actions: true }, at(MENU), 'head', MENU],
    ['`⋯` of the line, a title row without one', { place: 'line', oneLine: true, notes: true }, at(MENU), 'head', EXPAND],
  ])('%s', async (_, from, before, to, want) => {
    const page = await mount(from);
    await before(page);
    await page.set({ place: to });
    expect(screen.getByRole('button', { name: want })).toHaveFocus();
  });

  it.each([['head', COLLAPSE], ['line', '닫기']] as const)('stays open when focus is on the button of the folded bar and its popover goes to the %s', async (to, want) => {
    const page = await mount({ place: 'row' });
    await page.press(CONDITIONS);
    await page.focus(CONDITIONS);
    expect(form()).toBe('popover');
    await page.set({ place: to });
    expect(form()).toBe('temporary');
    expect(screen.getByRole('button', { name: want })).toHaveFocus();
  });

  it.each([['page conditions', {}, CONDITIONS], ['notes', { notesOnly: true }, NOTES]] as const)('goes to the head from the %s button inside `⋯`', async (_, shape, name) => {
    narrowLine();
    try {
      const page = await mount({ place: 'line', oneLine: true, ...shape });
      await page.press(MENU);
      await page.focus(name);
      await page.set({ place: 'head' });
      expect(screen.getByRole('button', { name: EXPAND })).toHaveFocus();
    } finally { vi.restoreAllMocks(); }
  });

  it.each<[string, Partial<Shape>, (page: Page) => Promise<unknown>, string]>([
    ['the conditions button', {}, at(CONDITIONS), EXPAND],
    ['the notes button', { notesOnly: true }, at(NOTES), EXPAND],
    ['the conditions popover', {}, page => page.press(CONDITIONS), PIN],
    ['the notes popover', { notesOnly: true }, page => page.press(NOTES), EXPAND],
    ['the pin of a pinned editor', {}, pinned(), UNPIN],
  ])('goes to the head from %s when the line of a live page stays', async (_, shape, before, want) => {
    const page = await mount(shape, { mode: 'live' });
    await before(page);
    await page.set({ summary: false });
    expect(document.querySelector('[data-workspace-query-row]')).not.toBeNull();
    expect(screen.getByRole('button', { name: want })).toHaveFocus();
  });

  it.each([['into', 2000, 40], ['out of', 40, 2000]] as const)('forgets a notes button that only folded %s `⋯`, so a later move does not take focus', async (_, from, to) => {
    const resize = narrowLine(from);
    try {
      const page = await mount({ oneLine: true, notesOnly: true }, { mode: 'live' });
      if (from < to) await page.press(MENU);
      await page.focus(NOTES);
      resize(to);
      await page.set({});
      await act(async () => { (document.activeElement as HTMLElement).blur(); });
      await page.set({ summary: false });
      expect(screen.getByRole('button', { name: EXPAND })).toBeInTheDocument();
      expect(document.activeElement === document.body).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });

  const inMenu = (name: string | RegExp) => async (page: Page) => { await page.press(MENU); await page.focus(name); };
  it.each<[string, Partial<Shape>, (page: Page) => Promise<unknown>, string | RegExp, Partial<Shape>, string | RegExp]>([
    ['the notes button in `⋯`, live line to head', { oneLine: true, notesOnly: true }, inMenu(NOTES), MENU, { summary: false }, EXPAND],
    ['the conditions button in `⋯`, live line to head', { oneLine: true }, inMenu(CONDITIONS), MENU, { summary: false }, EXPAND],
    ['the notes popover, live line to head', { notesOnly: true }, page => page.press(NOTES), NOTES, { summary: false }, EXPAND],
    ['the popover of the folded bar, to line', { place: 'row', textOnly: true }, page => page.press(CONDITIONS), CONDITIONS, { place: 'line' }, CONDITIONS],
    ['the popover of the folded bar, to head', { place: 'row', textOnly: true }, page => page.press(CONDITIONS), CONDITIONS, { place: 'head' }, EXPAND],
  ])('forgets a layer closed with Escape before the move: %s', async (_, from, open, returned, to, control) => {
    if (from.oneLine) narrowLine();
    try {
      const page = await mount(from, { mode: from.place === 'row' ? 'apply' : 'live' });
      await open(page);
      await page.escape();
      expect(screen.getByRole('button', { name: returned })).toHaveFocus();
      await act(async () => { (document.activeElement as HTMLElement).blur(); });
      await page.set(to);
      expect(screen.getByRole('button', { name: control })).toBeInTheDocument();
      expect(document.activeElement === document.body).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });

  it('waits for a control that comes later than the move', async () => {
    const button = () => document.body.appendChild(document.createElement('button'));
    const titleMenu = { current: null };
    const { result, rerender } = renderHook(({ place }: { place: 'head' | 'line' }) => usePageHeadFocus({ place, value: 'closed', editor: true, contentHost: null, titleMenu }), { initialProps: { place: 'head' } });
    const from = button();
    const detach = result.current.watch.head(from);
    from.focus();
    detach?.();
    from.remove();
    rerender({ place: 'line' });
    await act(async () => {});
    const to = button();
    result.current.controls.lineTrigger.current = to;
    rerender({ place: 'line' });
    expect(to).toHaveFocus();
    to.remove();
  });

  it('leaves focus outside the head alone, also after the person left a control of the head', async () => {
    const page = await mount({ place: 'line' });
    await page.focus(CONDITIONS);
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    await page.set({ place: 'head' });
    expect(document.activeElement === document.body).toBe(true);
    const title = () => screen.getByRole('heading', { level: 1 });
    act(() => title().focus());
    await page.set({ place: 'line' });
    expect(title()).toHaveFocus();
  });

  it.each([['head', EXPAND], ['row', CONDITIONS]] as const)('does not take focus from a panel that took it when it arrived with the move from the %s', async (place, name) => {
    const page = await mount({ place, search: true });
    await page.focus(name);
    await page.set({ place: 'line' });
    expect(screen.getByRole('textbox', { name: '찾기' })).toHaveFocus();
  });

  it.each([['닫기', false], [UNPIN, true]] as const)('goes to «%s» of the open editor although the button beside it folds into `⋯`', async (want, pin) => {
    narrowLine();
    try {
      const page = await mount({ oneLine: true });
      await page.press(EXPAND);
      if (pin) {
        await page.set({ place: 'line' });
        await page.press(PIN);
        await page.set({ place: 'head' });
      }
      await page.set({ place: 'line' });
      expect(screen.queryByRole('button', { name: CONDITIONS })).toBeNull();
      expect(screen.getByRole('button', { name: want })).toHaveFocus();
    } finally { vi.restoreAllMocks(); }
  });
});
