import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useEffect, type ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PanelAddMenu, PanelWorkspace, PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { useMainTab, useOpenBeside } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../AppShell';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { RouteOutlet } from '../../routing/RouteOutlet';

const mounted = vi.fn();
let beside: ReturnType<typeof useOpenBeside>;
function Body({ name }: { name: string }) {
  const here = useOpenBeside();
  useEffect(() => { mounted(name); if (here) beside = here; }, [name, here]);
  return <PanelWorkspace persistKey={name} initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }} initialMode="fit"
    toolbarActions={<PanelAddMenu items={[{ id: 'extra', title: { ko: '추가 지표', en: 'Extra metric' } }]} onAdd={() => {}} />}
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
    panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>{`${name} chart`}</p> }]} />;
}
const flowPage = () => <PlatformPage primaryAction={<button type="button">바로 가기</button>}><p>plain chart</p></PlatformPage>;
const actionPage = () => <PlatformPage layout="fill" primaryAction={<button type="button">바로 가기</button>}><Body name="action" /></PlatformPage>;
function DraftPage() { useUnsavedGuard(true); return <PlatformPage layout="fill"><Body name="draft" /></PlatformPage>; }
const page = (name: string) => () => <PlatformPage layout="fill"><Body key={name} name={name} /></PlatformPage>;
const entry = (id: string, mode: 'apply' | 'live', space = 'g', extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId(space), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: page(id) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'analysis' as const, query: { mode },
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [], ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' }), testSpace({ id: spaceId('other'), homeMenuId: 'abroad', scopePresentation: 'hidden' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }, { id: groupId('o'), label: { ko: '다른 그룹', en: 'O' }, icon: House, space: spaceId('other') }],
  menus: [entry('first', 'apply', 'g', { primary: true }), entry('live', 'live'), entry('apply', 'apply'), entry('action', 'live', 'g', { component: actionPage }), entry('draft', 'live', 'g', { component: DraftPage }), entry('plain', 'apply', 'g', { component: flowPage }), entry('abroad', 'live', 'o', { primary: true })],
});
const session = testSession(['platform:view'], { scopes: [{ id: 'S1', label: '가 라인', grantedRooms: 1, totalRooms: 1 }] });
const adapter = testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: ['A'] }) });
const address = '/mars/first?v=1&from=2026-09-20T00%3A00%3A00&to=2026-09-27T00%3A00%3A00&scopeId=S1';
const range = { from: '2026-09-24T07:00:00', to: '2026-09-24T22:00:00' };

let tab: ReturnType<typeof useMainTab>;
let areaWidth: number;
let scrollbar: number;
let resizeArea: (width: number) => void;
/** `p-2` of the area while two screens are shown: the observer reports the box inside it, `getBoundingClientRect` the one around it. */
const AREA_PADDING = 8;
function Tab() { tab = useMainTab(); return null; }
const main = () => document.getElementById('platform-main')!;
const side = () => screen.getByRole('region', { name: /^옆 화면/ });
const line = (card: HTMLElement) => card.querySelector<HTMLElement>('[data-workspace-query-row]')!;
const chart = (card: HTMLElement, name: string) => within(card).findByText(`${name} chart`);
const mount = async () => {
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
    <Tab /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
  return await chart(main(), 'first');
};
const open = async (menuId: string) => { await act(async () => { beside!.open(menuId, range); }); await chart(side(), menuId); };

beforeEach(() => {
  areaWidth = 1380;
  scrollbar = 0;
  mounted.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
  const box = (width: number, height = 600) => ({ width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, toJSON() {} });
  // More than one part of the shell can watch the area, and a new width reaches them all.
  const watchers = new Set<() => void>();
  resizeArea = width => { areaWidth = width; for (const report of [...watchers]) report(); };
  vi.stubGlobal('ResizeObserver', class {
    private own: (() => void)[] = [];
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const area = target.hasAttribute('data-board-window-area');
      const report = () => { this.callback([{ target, contentRect: box(area ? areaWidth - scrollbar - 2 * AREA_PADDING : 600) } as ResizeObserverEntry], this as unknown as ResizeObserver); };
      if (area) { watchers.add(report); this.own.push(report); }
      report();
    }
    unobserve() {}
    disconnect() { for (const report of this.own) watchers.delete(report); }
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-board-window-area')) return box(areaWidth);
    if (this.hasAttribute('data-context-chip-lane')) return box(400, 32);
    if (this.parentElement?.hasAttribute('data-context-chip-measure')) return box(this.textContent?.startsWith('+') ? 30 : 100, 32);
    return box(0, 32);
  });
  // A classic scrollbar takes its width from inside the stacked area only.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => areaWidth);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-board-window-area') ? areaWidth - scrollbar : areaWidth; });
  window.history.replaceState(null, '', address);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('puts each page’s name, Scope and menu on its conditions line while two are shown, without mounting the first page again', async () => {
  const work = await mount();
  expect([within(main()).getByRole('heading', { level: 1 }).closest('header') !== null, line(main()).querySelector('h1')]).toEqual([true, null]);
  await open('live');
  expect(within(line(main())).getByRole('heading', { level: 1 })).toHaveTextContent('메뉴 first');
  expect(within(line(side())).getByRole('heading', { level: 2 })).toHaveTextContent('메뉴 live');
  for (const card of [main(), side()]) {
    expect(card.querySelector('header')).toBeNull();
    expect(within(line(card)).getByRole('button', { name: /가 라인/ })).toBeTruthy();
  }
  act(() => { tab.setSide(null); });
  expect(within(main()).getByRole('heading', { level: 1 }).closest('header')).not.toBeNull();
  expect([main().contains(work), mounted.mock.calls.flat()]).toEqual([true, ['first', 'live']]);
});

it('keeps one set of workspace tools through opening and closing, and puts it back on the line', async () => {
  await mount();
  const add = () => within(line(main())).getByRole('button', { name: /패널 추가/ });
  const before = add();
  await open('live');
  await userEvent.setup().click(within(line(main())).getAllByRole('button', { name: '더보기' }).at(-1)!);
  expect(screen.getAllByRole('button', { name: /패널 추가/ })).toContain(before);
  act(() => { tab.setSide(null); });
  expect(add()).toBe(before);
});

it('moves to the screen beside at each opening, also for a new range in the same menu, and not for an edit made there', async () => {
  await mount();
  await open('apply');
  const work = within(line(main())).getAllByRole('button').at(-1)!;
  act(() => { work.focus(); });
  await act(async () => { beside!.open('apply', { ...range, to: '2026-09-25T07:00:00' }); });
  expect(side()).toHaveFocus();
  const field = within(line(side())).getAllByRole('button').at(-1)!;
  act(() => { field.focus(); });
  await act(async () => { tab.setSide({ ...tab.side!, query: `${tab.side!.query}&x=1` }, { replace: true }); });
  expect(field).toHaveFocus();
});

it('moves to the screen beside once the question about unsaved input there is answered', async () => {
  await mount();
  await open('draft');
  act(() => { within(line(main())).getAllByRole('button').at(-1)!.focus(); });
  await act(async () => { expect(beside!.open('apply', range)).toBe(false); });
  await userEvent.setup().click(await screen.findByRole('button', { name: '변경 버리고 이동' }));
  await chart(side(), 'apply');
  expect(side()).toHaveFocus();
});

it('names both screens while two are shown', async () => {
  await mount();
  expect(main()).not.toHaveAttribute('aria-label');
  await open('live');
  expect([main().getAttribute('aria-label'), side().getAttribute('aria-label')]).toEqual(['본 화면 메뉴 first', '옆 화면 메뉴 live']);
});

it('keeps the workspace tools in the page menu, which stays open while a layer of theirs is used', async () => {
  await mount();
  await open('apply');
  const user = userEvent.setup();
  const add = /패널 추가/;
  expect(within(line(side())).queryByRole('button', { name: add })).toBeNull();
  const more = within(line(side())).getAllByRole('button', { name: '더보기' }).at(-1)!;
  await user.click(more);
  await user.click(screen.getByRole('button', { name: add }));
  expect(await screen.findByText('추가 지표')).toBeTruthy();
  expect(more).toHaveAttribute('aria-expanded', 'true');
});

it.each(['live', 'apply'])('labels the range a %s page was opened with, and clearing it restores the period and keeps focus on the line', async menuId => {
  await mount();
  await open(menuId);
  const chip = within(side()).getByRole('button', { name: '선택 09-24 07:00~22:00' });
  expect(chip).toHaveAttribute('title', '메뉴 first에서 선택한 구간 2026-09-24 07:00~22:00');
  expect(within(main()).queryByRole('button', { name: '선택 구간 지우기' })).toBeNull();
  const user = userEvent.setup();
  await user.click(within(side()).getByRole('button', { name: '선택 구간 지우기' }));
  const period = within(side()).getByRole('button', { name: '기간 2026-09-20 → 2026-09-26 (7일)' });
  expect(period).toHaveFocus();
  expect([window.location.pathname + window.location.search, within(side()).queryByRole('button', { name: '선택 구간 지우기' })]).toEqual([address, null]);
});

it('labels the range on a page whose conditions are one text too, and clearing it returns focus to the conditions', async () => {
  await mount();
  await open('plain');
  expect(line(side())?.querySelector('h2') ?? null).toBeNull();
  const clear = within(side()).getByRole('button', { name: '선택 구간 지우기' });
  expect(clear.parentElement).toHaveTextContent('선택 09-24 07:00~22:00');
  expect(clear.parentElement).toHaveAttribute('title', '메뉴 first에서 선택한 구간 2026-09-24 07:00~22:00');
  await userEvent.setup().click(clear);
  expect(within(side()).queryByRole('button', { name: '선택 구간 지우기' })).toBeNull();
  expect(within(side()).getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

it('puts the page’s own action first in the page menu, where the line has no room for it', async () => {
  await mount();
  await open('action');
  expect(within(side()).queryByRole('button', { name: '바로 가기' })).toBeNull();
  await userEvent.setup().click(within(line(side())).getAllByRole('button', { name: '더보기' }).at(-1)!);
  expect(screen.getByRole('button', { name: '바로 가기' })).toBeTruthy();
});

it.each(['live', 'apply'])('copies the address of the %s screen beside from its own page menu, not that of the first screen', async menuId => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  await mount();
  await open(menuId);
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await user.click(within(line(side())).getAllByRole('button', { name: '더보기' }).at(-1)!);
  await user.click(screen.getByRole('button', { name: '조회 조건 동작' }));
  await user.click(menuId === 'apply' ? await screen.findByRole('menuitem', { name: /^현재 조건 공유/ }) : await screen.findByRole('button', { name: '현재 조건 공유' }));
  const copied = new URL(writeText.mock.calls[0]![0]);
  expect([copied.pathname, copied.searchParams.get('from'), copied.searchParams.get('to')]).toEqual([`/mars/${menuId}`, range.from, range.to]);
  expect(await screen.findByText(/^현재 적용된 조건의 링크를 복사했습니다/)).toBeTruthy();
});

it('draws the Scope chip by the space of the menu beside, not by that of the first screen', async () => {
  await mount();
  await open('abroad');
  expect([line(main()), line(side())].map(row => row.querySelector('[data-page-scope-chip]') !== null)).toEqual([true, false]);
});

it.each([
  ['in the gap between the two', 1000, '496px'], ['still where both halves have their narrowest width', 710, '351px'],
])('puts the splitter %s, measured inside the padding of the area', async (_name, width, left) => {
  areaWidth = width;
  await mount();
  await open('live');
  expect((await screen.findByRole('separator', { name: '두 화면 너비 조절' })).style.getPropertyValue('--split-left')).toBe(left);
});

it('puts the two side by side as soon as both fit, whatever the scrollbar of the stacked area takes', async () => {
  await mount();
  await open('live');
  const split = () => screen.queryByRole('separator', { name: '두 화면 너비 조절' });
  // The splitter waits for the tab list, so it has to be there once before its absence says anything about the width.
  await waitFor(() => { expect(split()).not.toBeNull(); });
  scrollbar = 15;
  act(() => { resizeArea(700); });
  expect(split()).toBeNull();
  act(() => { resizeArea(703); });
  expect(split()).toBeNull();
  act(() => { resizeArea(704); });
  expect(split()).not.toBeNull();
  // Side by side the area does not scroll, so its scrollbar is gone and the splitter stays in the gap.
  scrollbar = 0;
  act(() => { resizeArea(704); });
  expect(split()!.style.getPropertyValue('--split-left')).toBe('348px');
});

it('returns to the share the person set when Escape ends a drag begun while a narrow window held it back', async () => {
  areaWidth = 1016;
  await mount();
  await open('live');
  const split = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const share = () => Number(split.getAttribute('aria-valuenow'));
  fireEvent.keyDown(split, { key: 'ArrowRight' }); fireEvent.keyDown(split, { key: 'ArrowRight' });
  expect(share()).toBe(60);
  act(() => { resizeArea(800); });
  const held = share();
  expect(held).toBeLessThan(60);
  split.setPointerCapture = vi.fn(); split.hasPointerCapture = () => false;
  const pointer = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX });
    Object.defineProperty(event, 'pointerId', { value: 7 }); fireEvent(split, event);
  };
  pointer('pointerdown', 400); pointer('pointermove', 360);
  expect(share()).toBeLessThan(held);
  fireEvent.keyDown(split, { key: 'Escape' });
  expect(share()).toBe(held);
  act(() => { resizeArea(1016); });
  expect(share()).toBe(60);
});

it('stacks the two screens without a splitter where a half would be too narrow', async () => {
  await mount();
  await open('live');
  expect(await screen.findByRole('separator', { name: '두 화면 너비 조절' })).toBeTruthy();
  cleanup();
  areaWidth = 700;
  window.history.replaceState(null, '', address);
  await mount();
  await open('live');
  expect([screen.queryByRole('separator', { name: '두 화면 너비 조절' }), main().parentElement!.classList.contains('flex-col')]).toEqual([null, true]);
});

it('draws the handle in the control border colour, which the frame of a card is too light for', async () => {
  await mount();
  await open('live');
  const { classList } = (await screen.findByRole('separator', { name: '두 화면 너비 조절' })).querySelector('span')!;
  expect(['bg-border-control', 'bg-border-pane'].map(name => classList.contains(name))).toEqual([true, false]);
});
