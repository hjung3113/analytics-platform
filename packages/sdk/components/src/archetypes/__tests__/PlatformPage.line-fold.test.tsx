import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { SideScreenProvider, useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSpace } from '@ap/kernel/testing';
import { PlatformPageHeadCorner, PlatformPageOneLineHead, PlatformPageTitleLead } from '../pageHost';
import { PlatformPage } from '../PlatformPage';
import { WorkspaceQueryBarRow } from '../WorkspaceQueryBar';

// The browser half of #4523's narrow card is in `contract-side-screen.spec.ts`; here the line's widths are the test's own.
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('g'), primary: true, label: { ko: '사이클타임 상세', en: 'Cycle time' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'analysis', query: { mode: 'live' }, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const GAP = 8;
const PADDING = 32;
let rowWidth: number;
let fontScale = 1;
let notify: Set<(entries: never[]) => void>;
const row = () => document.querySelector<HTMLElement>('[data-workspace-query-row]')!;

function partWidth(part: Element): number {
  const scale = (px: number) => Math.round(px * fontScale);
  if (part.querySelector('[data-context-chip-lane]') || part.matches('[data-context-chip-lane]')) return scale(part.querySelector(':scope > .invisible.mr-1') ? 200 : 40);
  if (part.matches('[data-platform-page-title]')) {
    if (part.classList.contains('min-w-0')) return 0;
    return scale(part.classList.contains('min-w-12') ? 48 : 110);
  }
  if (part.matches('[data-title-lead]')) return part.classList.contains('min-w-0') ? scale(40) : scale(80);
  const label = part.getAttribute('aria-label') ?? part.querySelector('button')?.getAttribute('aria-label') ?? '';
  return scale({ '조건 편집': 38, '페이지 조건': 90, '안내 1': 50, '더보기': 28 }[label] ?? 0);
}
/** Right edge of each part with the row at its narrowest. */
function rightOf(target: Element) {
  let right = 0;
  for (const part of row().children) {
    const width = partWidth(part);
    if (width) right += width + (right ? GAP : 0);
    if (part === target) return width ? right : 0;
  }
  return 0;
}

let clear: () => void;
function Bar() {
  const [carried, setCarried] = useState(true);
  clear = () => { setCarried(false); };
  return <WorkspaceQueryBarRow line={{
    query: [{ key: 'time', label: carried ? '선택' : '기간', value: '09-24', ...(carried ? { onClear: clear, clearLabel: '선택 구간 지우기' } : {}) }],
    chip: { query: '', page: '' }, actions: null,
    liveEditor: { label: '전역 Context', handle: { expand: '조건 편집', collapse: '조건 접기' }, content: <p>기간 편집</p>, icon: null, handleRef: { current: null } },
  }} />;
}
let tabs: ReturnType<typeof useMainTab>;
function Host({ lead = null }: { lead?: ReactNode }) {
  tabs = useMainTab();
  return <SideScreenProvider onLeave={vi.fn()}><PlatformPageTitleLead.Provider value={lead}><PlatformPageOneLineHead.Provider value={true}>
    <PlatformPage contextNotes={[<span key="1">집계 기준 안내 <a href="#note">자세히</a></span>]} contextExtension={<input aria-label="집계 단위" />} queryBarExtension={{ appliedPageSummary: [] }}><p>본문</p></PlatformPage>
  </PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider></SideScreenProvider>;
}
async function mount(width: number, lead: ReactNode = null) {
  rowWidth = width;
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({})} mainTabs slots={{ contextBar: <Bar /> }}><Host lead={lead} /></PlatformProvider></I18nProvider>);
  act(() => { tabs.setSide({ menuId: 'home', params: {}, query: '?v=1' }); });
  await screen.findByText('본문');
}
const reportSizes = () => { act(() => { for (const report of [...notify]) report([]); }); };
/** The second report is of the parts the first one resized, such as the chip lane. */
const resize = (width: number) => { rowWidth = width; reportSizes(); reportSizes(); };
const onLine = () => ['안내 1', '페이지 조건'].filter(name => within(row()).queryByRole('button', { name }));
const reserved = () => row().querySelector('[data-context-chip-lane] > .invisible.mr-1') !== null;
const tight = () => within(row()).getByRole('heading', { level: 2 }).classList.contains('min-w-12');
const more = () => within(row()).getByRole('button', { name: '더보기' });

beforeEach(() => {
  notify = new Set();
  fontScale = 1;
  document.documentElement.style.fontSize = '16px';
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: never[]) => void) {}
    observe() { notify.add(this.callback); }
    unobserve() {}
    disconnect() { notify.delete(this.callback); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this === row() ? rowWidth : 0; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-context-chip-lane')) return new DOMRect(0, 0, reserved() ? 200 : 40, 32);
    if (this.parentElement?.hasAttribute('data-context-chip-measure')) return new DOMRect(0, 0, this.textContent?.startsWith('+') ? 30 : 150, 32);
    if (this.parentElement && this.parentElement === row()) return new DOMRect(0, 0, rightOf(this), 32);
    return new DOMRect(0, 0, 0, 0);
  });
  const { getComputedStyle } = window;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = getComputedStyle.call(window, element, pseudo);
    return element === row() ? new Proxy(style, { get: (from, name) => name === 'paddingRight' ? `${PADDING}px` : Reflect.get(from, name) }) : style;
  });
  window.history.replaceState(null, '', '/?v=1');
});
afterEach(() => { document.documentElement.style.fontSize = ''; cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// 110 + 38 + 200 + 90 + 50 + 28, five gaps and the padding.
const ALL = 588;

it('folds the notes, the page conditions, the brought condition and the title in that order, and returns each at the width it needs', async () => {
  await mount(ALL);
  const shown = () => [onLine(), reserved(), tight()];
  expect(shown()).toEqual([['안내 1', '페이지 조건'], true, false]);
  const steps = [
    [ALL - 1, [['페이지 조건'], true, false]],
    [ALL - 59, [[], true, false]],
    [ALL - 157, [[], false, false]],
    [ALL - 317, [[], false, true]],
  ] as const;
  for (const [width, expected] of steps) { resize(width); expect(shown(), String(width)).toEqual(expected); }
  resize(ALL);
  expect(shown()).toEqual([['안내 1', '페이지 조건'], true, false]);
});

it('keeps the room of the close button beside the scrolling line, not on it', async () => {
  await mount(ALL);
  const corner = document.querySelector('[data-page-head-corner]');
  expect(corner).not.toBeNull();
  expect(row().contains(corner)).toBe(false);
  expect(row().lastElementChild).toBe(more());
});

it('opens a folded note and the folded page conditions from the page menu by keyboard, and gives focus back to it', async () => {
  await mount(ALL - 59);
  const user = userEvent.setup();
  more().focus();
  await user.keyboard('{Enter}');
  screen.getByRole('button', { name: '안내 1' }).focus();
  await user.keyboard('{Enter}');
  expect(screen.getByText('집계 기준 안내')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(more()).toHaveFocus();
  await user.keyboard('{Enter}');
  screen.getByRole('button', { name: '페이지 조건' }).focus();
  await user.keyboard('{Enter}');
  const editor = await screen.findByRole('dialog', { name: '페이지 조건' });
  expect(within(editor).getByRole('textbox', { name: '집계 단위' })).toBeVisible();
  expect(more()).toHaveAttribute('aria-expanded', 'false');
  await act(async () => { await new Promise(done => { setTimeout(done, 0); }); });
  expect(editor).toContainElement(document.activeElement as HTMLElement);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '페이지 조건' })).toBeNull();
  expect(more()).toHaveFocus();
});

it.each([['안내 1', ALL - 1], ['페이지 조건', ALL - 59]])('moves focus from «%s» to the page menu when it folds', async (name, width) => {
  await mount(ALL);
  within(row()).getByRole('button', { name }).focus();
  resize(width);
  expect(within(row()).queryByRole('button', { name })).toBeNull();
  expect(more()).toHaveFocus();
});

it('does not claim focus into the page menu when a focused control outside the row disappears during a line fold (#5033)', async () => {
  await mount(ALL);
  const outside = document.createElement('button');
  outside.type = 'button';
  outside.textContent = '외부 손잡이';
  document.body.append(outside);
  outside.focus();
  expect(outside).toHaveFocus();

  act(() => {
    rowWidth = ALL - 1;
    for (const report of [...notify]) report([]);
    outside.remove();
  });

  expect(within(row()).queryByRole('button', { name: '안내 1' })).toBeNull();
  expect(more()).not.toHaveFocus();
  expect(document.activeElement).toBe(document.body);
});

it('moves focus from the clear button to +n, where the condition can still be cleared', async () => {
  await mount(ALL);
  within(row()).getByRole('button', { name: '선택 구간 지우기' }).focus();
  resize(ALL - 157);
  const rest = within(row()).getByRole('button', { name: '조건 1개 더 보기' });
  expect(rest).toHaveFocus();
  const user = userEvent.setup();
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: '선택 구간 지우기' }));
  expect(screen.queryByRole('button', { name: '선택 구간 지우기' })).toBeNull();
  expect(document.body).not.toHaveFocus();
});

it('keeps the corner beside a title row too, and at its narrowest moves the page action and its focus into the page menu', async () => {
  let width = 700;
  const header = () => document.querySelector('header')!;
  const action = () => within(header()).queryByRole('button', { name: '주 동작' });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this === header() ? Math.max(width, action() ? 400 : 260) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this === header() ? width : 0; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this === header() ? width : 0, 50);
  });
  function TitleRow() {
    tabs = useMainTab();
    return <SideScreenProvider onLeave={vi.fn()}><PlatformPageOneLineHead.Provider value={true}>
      <PlatformPage primaryAction={<button type="button">주 동작</button>} secondaryActions={<button type="button">보조</button>}><p>본문</p></PlatformPage>
    </PlatformPageOneLineHead.Provider></SideScreenProvider>;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({})} mainTabs><TitleRow /></PlatformProvider></I18nProvider>);
  act(() => { tabs.setSide({ menuId: 'home', params: {}, query: '?v=1' }); });
  await screen.findByText('본문');
  expect(header().querySelector('[data-page-head-corner]')).toBeNull();
  expect(header().nextElementSibling).toHaveAttribute('data-page-head-corner');
  action()!.focus();
  width = 300;
  reportSizes();
  expect(action()).toBeNull();
  const menu = within(header()).getByRole('button', { name: '더보기' });
  expect(menu).toHaveFocus();
  await userEvent.setup().keyboard('{Enter}');
  expect(screen.getByRole('button', { name: '주 동작' })).toBeVisible();
  width = 700;
  reportSizes();
  expect(action()).not.toBeNull();
});

it('keeps the notes dialog open with its scroll position and focus when its button folds into the page menu, and returns focus on Escape', async () => {
  await mount(ALL);
  const user = userEvent.setup();
  await user.click(within(row()).getByRole('button', { name: '안내 1' }));
  const dialog = await screen.findByRole('dialog', { name: '안내 1' });
  dialog.scrollTop = 42;
  const link = within(dialog).getByRole('link', { name: '자세히' });
  link.focus();
  resize(ALL - 1);
  expect(within(row()).queryByRole('button', { name: '안내 1' })).toBeNull();
  expect(dialog.isConnected).toBe(true);
  expect(dialog).toBeVisible();
  expect(dialog.scrollTop).toBe(42);
  expect(link).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '안내 1' })).toBeNull();
  expect(more()).toHaveFocus();
});

it('keeps the notes dialog open with its scroll position and focus when its button returns to the row, and returns focus on Escape', async () => {
  await mount(ALL - 1);
  const user = userEvent.setup();
  await user.click(more());
  await user.click(screen.getByRole('button', { name: '안내 1' }));
  const dialog = await screen.findByRole('dialog', { name: '안내 1' });
  expect(more()).toHaveAttribute('aria-expanded', 'false');
  dialog.scrollTop = 42;
  const link = within(dialog).getByRole('link', { name: '자세히' });
  link.focus();
  resize(ALL);
  expect(within(row()).getByRole('button', { name: '안내 1' })).toBeVisible();
  expect(dialog.isConnected).toBe(true);
  expect(dialog).toBeVisible();
  expect(dialog.scrollTop).toBe(42);
  expect(link).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '안내 1' })).toBeNull();
  expect(row().contains(document.activeElement)).toBe(true);
});

it('lets the title and Scope chip give up their floor widths only after every other part is folded and the line is still too wide', async () => {
  await mount(ALL + 100, <button type="button" aria-label="Scope: 메모리">메모리</button>);
  const heading = within(row()).getByRole('heading', { level: 2 });
  const lead = row().querySelector<HTMLElement>('[data-title-lead]')!;
  expect(heading.classList.contains('min-w-0')).toBe(false);
  expect(lead.classList.contains('min-w-20')).toBe(true);
  // Every part folded, still overflows (48 + 80 + 38 + 40 + 28 + 32 + 32 = 298 > 260).
  resize(260);
  expect(heading.classList.contains('min-w-0')).toBe(true);
  expect(heading).toHaveAttribute('title', '사이클타임 상세');
  expect(lead.classList.contains('min-w-0')).toBe(true);
  expect(within(lead).getByRole('button', { name: 'Scope: 메모리' })).toBeVisible();
  resize(ALL + 100);
  expect(heading.classList.contains('min-w-0')).toBe(false);
  expect(lead.classList.contains('min-w-20')).toBe(true);
});

it('forgets saved widths when the root font size changes from 16 px to 20 px and back at the same card width', async () => {
  await mount(ALL + 5);
  expect(onLine()).toEqual(['안내 1', '페이지 조건']);
  fontScale = 1.25;
  document.documentElement.style.fontSize = '20px';
  reportSizes();
  reportSizes();
  expect(onLine()).toEqual([]);
  fontScale = 1;
  document.documentElement.style.fontSize = '16px';
  reportSizes();
  reportSizes();
  expect(onLine()).toEqual(['안내 1', '페이지 조건']);
});

it.each([false, true])('has the control of its host beside the head, not in the part of it that scrolls (side screen: %s)', async side => {
  function Page() {
    tabs = useMainTab();
    const page = <PlatformPageHeadCorner.Provider value={<button type="button">크게</button>}><PlatformPageTitleLead.Provider value={<button type="button">범위</button>}><PlatformPageOneLineHead.Provider value={true}>
      <PlatformPage primaryAction={<button type="button">주 동작</button>}><p>본문</p></PlatformPage>
    </PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider></PlatformPageHeadCorner.Provider>;
    return side ? <SideScreenProvider onLeave={vi.fn()}>{page}</SideScreenProvider> : page;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({})} mainTabs><Page /></PlatformProvider></I18nProvider>);
  if (side) act(() => { tabs.setSide({ menuId: 'home', params: {}, query: '?v=1' }); });
  await screen.findByText('본문');
  const control = screen.getByRole('button', { name: '크게' });
  expect([control.closest('header'), control.closest('[aria-hidden]'), control.parentElement?.previousElementSibling?.tagName]).toEqual([null, null, 'HEADER']);
});

it('narrows the part before the conditions ahead of the title, which keeps its width first', async () => {
  await mount(ALL, <button type="button">범위</button>);
  const lead = row().querySelector('[data-title-lead]')!;
  const title = row().querySelector('[data-platform-page-title]')!;
  expect([lead.classList.contains('shrink-[99]'), title.classList.contains('shrink-[99]')]).toEqual([true, false]);
});

it.each([['the conditions line', true], ['the title row', false]])('keeps the elements of %s when the control of its host comes and goes', async (_, oneLine) => {
  let place: (control: ReactNode) => void = () => {};
  function Page() {
    const [control, setControl] = useState<ReactNode>(null);
    place = setControl;
    return <PlatformPageHeadCorner.Provider value={control}><PlatformPageOneLineHead.Provider value={oneLine}>
      <PlatformPage queryBarExtension={{ appliedPageSummary: [] }}><p>본문</p></PlatformPage>
    </PlatformPageOneLineHead.Provider></PlatformPageHeadCorner.Provider>;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({})} mainTabs slots={{ contextBar: <Bar /> }}><Page /></PlatformProvider></I18nProvider>);
  await screen.findByText('본문');
  // What measures the row watches these elements, so new ones in their place would never be measured again.
  const parts = () => [screen.getByRole('heading', { level: 1 }), document.querySelector('[data-context-chip-lane]')];
  const before = parts();
  expect(before[1]).not.toBeNull();
  act(() => { place(<button type="button">크게</button>); });
  expect(screen.getByRole('button', { name: '크게' })).toBeInTheDocument();
  expect(parts().map((part, index) => part === before[index])).toEqual([true, true]);
  act(() => { place(null); });
  expect(parts().map((part, index) => part === before[index])).toEqual([true, true]);
});
