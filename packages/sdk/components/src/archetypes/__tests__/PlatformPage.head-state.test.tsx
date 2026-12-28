import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { PlatformPage } from '../PlatformPage';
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
type Shape = { place: 'head' | 'row' | 'line'; issues: Issue[]; notesOnly: boolean; textOnly: boolean; reason: string; summary: boolean };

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
const presets = [{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group' as const, panels: ['chart'] } }];

function Screen({ place, issues, notesOnly, textOnly, reason, summary, flow }: Shape & { flow: boolean }) {
  const { route } = useHostPlatform();
  tabs = useMainTabOptional();
  if (route?.menu.id !== 'home') return <p>다른 화면</p>;
  return <PlatformPage key={tabs?.screenKey} layout={flow ? 'flow' : 'fill'} contextExtension={notesOnly ? undefined : textOnly ? <p>글만 있는 조건</p> : <label>메모<input type="text" /></label>}
    contextNotes={notesOnly ? [<p key="n">안내 글</p>] : []}
    queryBarExtension={{ appliedPageSummary: summary ? [{ key: 'grain', label: '집계', value: '시간' }] : undefined, issues: issues.map(key => ({ key, label: key, reason })) }}>
    {place === 'line'
      ? <PanelWorkspace persistKey="head-state" label={{ ko: '작업 영역', en: 'Workspace' }} initialPreset="default" initialMode="fit" panels={panels} presets={presets} />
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
  let shape: Shape = { place: 'head', issues: [], notesOnly: false, textOnly: false, reason: '잘못된 값', summary: true, ...from };
  const registry = registryOf(mode);
  const page = () => <I18nProvider><PlatformProvider registry={registry} adapter={adapter} mainTabs={mainTabs} slots={{ contextBar: <Bar folded={shape.place === 'row'} /> }}>
    <Screen {...shape} flow={flow} />
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(page());
  await settle();
  const user = userEvent.setup();
  return {
    set: (patch: Partial<Shape>) => { shape = { ...shape, ...patch }; return settle(() => rerender(page())); },
    press: async (name: string | RegExp) => { await user.click(screen.getByRole('button', { name })); await settle(); },
    write: () => user.type(screen.getByRole('textbox', { name: '메모' }), 'x'),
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
    expect(screen.getByRole('button', { name: to === 'line' ? '닫기' : PIN })).toHaveFocus();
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
