import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useContext, useEffect, type ComponentType, type ContextType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformLink, PlatformProvider, createRegistry } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSavedView, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';

const mounted = vi.fn();
function Page({ name }: { name: string }) {
  useEffect(() => { mounted(name); }, [name]);
  return <PlatformPage><button type="button">{`${name} work`}</button><input aria-label={`${name} note`} /><PlatformLink href="/mars/plain?v=1">{`${name} to plain`}</PlatformLink></PlatformPage>;
}
let host: ReturnType<typeof useHostPlatform>;
let openReview: ContextType<typeof OpenApprovalReview>;
function First() {
  host = useHostPlatform();
  openReview = useContext(OpenApprovalReview);
  return <Page name="first" />;
}
const Second = () => <Page name="second" />;
const Plain = () => <Page name="plain" />;
const entry = (id: string, component: () => React.JSX.Element, board = true, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, component: component as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board }, pageKeys: [], ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('first', First, true, { primary: true }), entry('second', Second), entry('plain', Plain, false),
    ...['left', 'right'].map(id => entry(id, () => <Page name={id} />, true, { requiresScope: true }))],
});
const session = testSession(['platform:view']);
const beside = (menuId: string) => ({ menuId, params: {}, query: '?v=1' });

let tab: ReturnType<typeof useMainTab>;
function Tab() { tab = useMainTab(); return null; }
const mount = (over: Parameters<typeof testAdapter>[0] = {}) => render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, ...over })} registry={registry} mainTabs>
  <Tab /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
const side = () => screen.queryByRole('region', { name: /^옆 화면/ });
const main = () => document.getElementById('platform-main')!;
const working = () => [main(), side()].map(card => card?.getAttribute('data-working') ?? null);
const open = async (menuId = 'second') => { await act(async () => { tab.setSide(beside(menuId)); }); };

beforeEach(() => {
  mounted.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
  window.history.replaceState(null, '', '/mars/first?v=1');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('draws the side screen next to the first one, which keeps its element and is not mounted again', async () => {
  mount();
  const before = main();
  const work = await screen.findByRole('button', { name: 'first work' });
  expect([side(), working()]).toEqual([null, [null, null]]);
  await open();
  expect(await within(side()!).findByRole('button', { name: 'second work' })).toBeTruthy();
  expect([main() === before, screen.getByRole('button', { name: 'first work' }) === work, mounted.mock.calls.flat()]).toEqual([true, true, ['first', 'second']]);
  fireEvent.click(within(side()!).getByRole('button', { name: '옆 화면 닫기' }));
  expect([side(), screen.getByRole('button', { name: 'first work' }) === work]).toEqual([null, true]);
  await waitFor(() => { expect(document.activeElement).toBe(before); });
});

it('folds the sidebar while two screens are shown and leaves the stored choice alone', async () => {
  mount();
  const nav = () => document.getElementById('platform-sidebar');
  expect(nav()).not.toBeNull();
  await open();
  expect(nav()).toBeNull();
  fireEvent.keyDown(window, { key: '[' });
  expect(nav()).not.toBeNull();
  fireEvent.keyDown(window, { key: '[' });
  act(() => { tab.setSide(null); });
  expect(nav()).not.toBeNull();
});

it('marks the screen being worked in and moves there when a screen is opened', async () => {
  mount();
  await open();
  expect([working(), side()!.contains(document.activeElement)]).toEqual([['false', 'true'], true]);
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'first work' }));
  expect(working()).toEqual(['true', 'false']);
  act(() => { screen.getByRole('button', { name: 'second work' }).focus(); });
  expect(working()).toEqual(['false', 'true']);
});

it('marks the side screen that keeps the focus when Back goes to another tab', async () => {
  mount();
  await open();
  const first = tab.tab!, { id } = tab.sides[0]!, card = side()!;
  await act(async () => { tab.activate('copy', '/mars/first?v=1', [{ id, screen: beside('second') }]); });
  act(() => { side()!.focus(); });
  expect([tab.tab, working()]).toEqual(['copy', ['false', 'true']]);
  await act(async () => { window.history.back(); await new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); });
  expect([tab.tab, side() === card, document.activeElement === card, working()]).toEqual([first, true, true, ['false', 'true']]);
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'first work' }));
  act(() => { screen.getByRole('button', { name: 'first work' }).focus(); });
  await act(async () => { tab.activate('copy', '/mars/first?v=1', [{ id, screen: beside('second') }]); });
  expect(working()).toEqual(['true', 'false']);
});

// Every tab has a cell `side`.
it.each(['elsewhere', 'side~other'])('moves the focus to the first screen when Back goes to a tab with another side screen: %s', async id => {
  mount();
  await open();
  const first = tab.tab!;
  await act(async () => { tab.activate('other', '/mars/first?v=1', [{ id, screen: beside('second') }]); });
  act(() => { side()!.focus(); });
  await act(async () => { window.history.back(); await new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); });
  await waitFor(() => { expect(document.activeElement).toBe(main()); });
  expect([tab.tab, working()]).toEqual([first, ['true', 'false']]);
});

it.each(['first', 'second'])('keeps the focus on the screen being worked in when Back jumps to an earlier opening of the same menu: %s', async pane => {
  mount();
  await open();
  const [{ id }] = tab.sides;
  await act(async () => { tab.setSide(null); });
  await open();
  const work = await screen.findByRole('button', { name: `${pane} work` });
  act(() => { work.focus(); });
  await act(async () => { window.history.go(-2); await new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); });
  expect(tab.sides[0].id).toBe(id);
  expect([document.activeElement === work, side()!.contains(document.activeElement)]).toEqual(pane === 'first' ? [true, false] : [false, true]);
});

it('leaves the focus on a link of the shell when Back jumps to an earlier opening of the same menu', async () => {
  mount();
  await open();
  const [{ id }] = tab.sides;
  await act(async () => { tab.setSide(null); });
  await open();
  act(() => { side()!.focus(); });
  const link = screen.getByRole('link', { name: '본문으로 건너뛰기' });
  act(() => { link.focus(); });
  await act(async () => { window.history.go(-2); await new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); });
  expect([tab.sides[0].id, document.activeElement === link]).toEqual([id, true]);
});

it('leaves the focus alone for an edit of a side screen whose id is also a name every object has', async () => {
  mount();
  await act(async () => { tab.activate('other', '/mars/first?v=1', [{ id: 'toString', screen: beside('second') }]); });
  const work = await screen.findByRole('button', { name: 'first work' });
  act(() => { work.focus(); });
  await act(async () => { tab.setSide({ ...beside('second'), query: '?v=1&from=2026-01-01T00:00:00Z' }, { replace: true }); });
  expect([tab.sides[0].id, document.activeElement === work]).toEqual(['toString', true]);
});

/** What a card draws: the pane border, and the accent border with its ring, which one rule ties to the working mark. */
const look = (card: HTMLElement | null) => card && {
  border: ['border', 'border-border-pane'].every(part => card.classList.contains(part)),
  ring: card.matches('[data-working="true"]') && ['border', 'ring'].every(part => card.classList.contains(`data-[working=true]:${part}-accent-primary`)) && card.classList.contains('data-[working=true]:ring-1'),
};
it('gives both panes one border on a darker floor and the accent ring only to the working one', async () => {
  mount();
  const floor = () => main().parentElement!.classList.contains('bg-surface-pane-floor');
  const [plain, working] = [{ border: true, ring: false }, { border: true, ring: true }];
  expect([floor(), look(main())]).toEqual([false, { border: false, ring: false }]);
  await open();
  expect([floor(), look(main()), look(side())]).toEqual([true, plain, working]);
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'first work' }));
  expect([look(main()), look(side())]).toEqual([working, plain]);
  act(() => { tab.setSide(null); });
  expect([floor(), look(main())]).toEqual([false, { border: false, ring: false }]);
});

it('sends a menu a pane cannot hold to the first screen and keeps the side', async () => {
  mount();
  await open();
  fireEvent.click(await screen.findByRole('link', { name: 'second to plain' }));
  expect(await within(main()).findByRole('button', { name: 'plain work' })).toBeTruthy();
  expect([window.location.pathname, within(side()!).queryByRole('button', { name: 'second work' }) !== null, working()])
    .toEqual(['/mars/plain', true, ['true', 'false']]);
});

it('says so and still closes when the menu beside is no longer available', async () => {
  mount();
  await open('gone');
  expect(within(side()!).getByText('열 수 없는 화면입니다')).toBeTruthy();
  fireEvent.click(within(side()!).getByRole('button', { name: '옆 화면 닫기' }));
  expect(side()).toBeNull();
});

it('gives the whole area to an approval review and brings back the side screen with what was written in it', async () => {
  mount();
  await open();
  const note = await screen.findByRole<HTMLInputElement>('textbox', { name: 'second note' });
  fireEvent.change(note, { target: { value: 'half written' } });
  const card = side();
  const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'first', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
  let review: ReturnType<NonNullable<typeof openReview>> = null;
  act(() => {
    review = openReview!({
      proposal: { view, reason: '열 수 없는 뷰' }, requester: 'u9', origin: { visit: host.visit, entry: host.appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
  });
  expect([review!.isOpen(), side(), card!.hidden, main().hasAttribute('data-working')]).toEqual([true, null, true, false]);
  fireEvent.click(within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ }));
  expect([side() === card, screen.getByRole('textbox', { name: 'second note' }) === note, note.value]).toEqual([true, true, 'half written']);
});

it('gives the name of the Scope the room of its initial while two screens are shown, and keeps the mark of a Scope that failed', async () => {
  window.history.replaceState(null, '', '/mars/left?v=1&scopeId=MEM');
  const scoped = testSession(['platform:view'], { scopes: [{ id: 'MEM', label: '메모리', grantedRooms: 1, totalRooms: 1 }] });
  mount({ session: () => scoped, validateScope: async id => ({ status: id === 'MEM' ? 'valid' : 'forbidden', grantedRooms: [] }) });
  const chip = (card: HTMLElement) => within(card).getByRole('button', { name: /^Scope: / });
  // What stands before the name: the initial, or the icon of a Scope that is not usable.
  const mark = (card: HTMLElement) => chip(card).querySelector('[data-scope-mark]');
  expect(await screen.findByRole('button', { name: 'left work' })).toBeTruthy();
  expect([mark(main())?.textContent, chip(main()).textContent]).toEqual(['메', expect.stringContaining('메모리')]);
  await act(async () => { tab.setSide({ ...beside('right'), query: '?v=1&scopeId=MEM' }); });
  expect(await within(side()!).findByRole('button', { name: 'right work' })).toBeTruthy();
  expect([main(), side()!].map(card => [mark(card), chip(card).textContent])).toEqual([[null, expect.stringContaining('메모리')], [null, expect.stringContaining('메모리')]]);
  await act(async () => { tab.setSide({ ...beside('right'), query: '?v=1&scopeId=GONE' }); });
  await vi.waitFor(() => expect(mark(side()!)?.querySelector('svg')).toBeTruthy());
  act(() => { tab.setSide(null); });
  expect(mark(main())?.textContent).toBe('메');
});
