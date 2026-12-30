import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { DetailDrawer, PlatformPage, RecoverButton, useInPlaceDetail } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';

type Case = { at: 'notice' | 'body'; replacesPage: boolean };
let shape: Case = { at: 'notice', replacesPage: false };
let opensDetail = false;
/** A menu whose rejected value has a Reset, in the page's notice or in its body. */
function Rejected() {
  const [rejected, setRejected] = useState(true);
  const [detail, setDetail] = useState(false);
  const reset = rejected && <RecoverButton onRecover={() => { setRejected(false); setDetail(opensDetail); }} />;
  return <PlatformPage key={shape.replacesPage && !rejected ? 'valid' : 'rejected'} notice={shape.at === 'notice' ? reset : undefined}>
    {shape.at === 'body' && reset}<p>{rejected ? 'rejected' : 'valid'}</p>
    {detail && <input aria-label="new place" ref={element => { element?.focus(); }} />}
  </PlatformPage>;
}
let answer: (keys: string[] | null) => void = () => {};
/** A list whose rows open a detail in place. */
function List() {
  const [keys, setKeys] = useState<string[] | null>(['a']);
  answer = setKeys;
  const detail = useInPlaceDetail<string>({ rows: keys && { list: keys }, enabled: true });
  return <PlatformPage>{keys?.map(key => <button key={key} type="button" {...detail.control('list', key, key)}>{`row ${key}`}</button>)}
    {detail.selected !== null && <button type="button" onClick={detail.close}>close detail</button>}</PlatformPage>;
}
/** A list whose row opens the docked drawer; the consumer names no return target. */
function Drawer() {
  const [keys, setKeys] = useState<string[] | null>(['a']);
  const [open, setOpen] = useState(false);
  answer = setKeys;
  return <PlatformPage>{keys?.map(key => <button key={key} type="button" onClick={() => { setOpen(true); }}>{`row ${key}`}</button>)}
    {open && <DetailDrawer title="detail" onClose={() => { setOpen(false); }} tabs={[{ id: 'a', label: 'A', content: 'body' }]} />}</PlatformPage>;
}
let drop: Record<string, () => void> = {};
let handsOver = false;
/** A control that hands the focus on to the other screen as it gets it, and the control there. */
function Passer({ name, to }: { name: string; to: string }) {
  const [shown, setShown] = useState(true);
  drop[name] = () => { setShown(false); };
  return <><button type="button" onFocus={() => { document.getElementById(`work-${to}`)?.focus(); }}>{`enter ${name}`}</button>
    {shown && <button type="button" id={`work-${name}`}>{`work ${name}`}</button>}</>;
}
/** A host's own tool, drawn beside the shell. */
function HostTool() {
  const [shown, setShown] = useState(true);
  drop.host = () => { setShown(false); };
  return shown && <button type="button">host tool</button>;
}
let hideShell: (hidden: boolean) => void = () => {};
/** A host that can hide the shell and keep it. */
function Hideable({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  hideShell = setHidden;
  return <Activity mode={hidden ? 'hidden' : 'visible'}>{children}</Activity>;
}
const entry = (id: string, component: () => React.JSX.Element, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, component: component as unknown as LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [], ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('home', () => <PlatformPage>home{handsOver && <Passer name="main" to="side" />}</PlatformPage>, { primary: true }), entry('passer', () => <PlatformPage><Passer name="side" to="main" /></PlatformPage>), entry('rejected', Rejected), entry('list', List), entry('drawer', Drawer)],
});
const session = testSession(['platform:view']);
let tab: ReturnType<typeof useMainTab>;
function Tab() { tab = useMainTab(); return null; }
const main = () => document.getElementById('platform-main')!;
const side = () => screen.getByRole('region', { name: /^옆 화면/ });
/** Shows the menu in the place and returns its card. */
async function show(menuId: string, place: 'main' | 'side') {
  window.history.replaceState(null, '', `/mars/${place === 'main' ? menuId : 'home'}?v=1`);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Tab /><Hideable><AppShell><RouteOutlet /></AppShell></Hideable><HostTool /></PlatformProvider></I18nProvider>);
  if (place === 'main') return main();
  await act(async () => { tab.setSide({ menuId, params: {}, query: '?v=1' }); });
  return side();
}
const press = (button: HTMLElement) => { act(() => { button.focus(); }); fireEvent.click(button); };

beforeEach(() => {
  shape = { at: 'notice', replacesPage: false };
  opensDetail = false;
  handsOver = false;
  drop = {};
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const cases = (['main', 'side'] as const).flatMap(place => (['notice', 'body'] as const).flatMap(at => [false, true].map(replacesPage => ({ place, at, replacesPage }))));
it.each(cases)('keeps the focus on the $place screen when a Reset in the $at goes away (page replaced: $replacesPage)', async ({ place, ...next }) => {
  shape = next;
  const card = await show('rejected', place);
  press(await within(card).findByRole('button', { name: '초기화' }));
  await within(card).findByText('valid');
  expect(within(card).queryByRole('button', { name: '초기화' })).toBeNull();
  expect(document.activeElement).toBe(card);
});

it('leaves the focus where the reset itself moved it', async () => {
  opensDetail = true;
  const card = await show('rejected', 'side');
  press(await within(card).findByRole('button', { name: '초기화' }));
  await waitFor(() => { expect(document.activeElement).toBe(within(card).getByRole('textbox', { name: 'new place' })); });
});

it.each(['main', 'side'] as const)('gives the focus to the page title on the %s screen when a detail closes over an emptied list', async place => {
  const card = await show('list', place);
  press(await within(card).findByRole('button', { name: 'row a' }));
  act(() => { answer([]); });
  press(within(card).getByRole('button', { name: 'close detail' }));
  expect(document.activeElement).toBe(within(card).getByRole('heading', { name: '메뉴 list' }));
});

const other = (place: 'main' | 'side') => place === 'main' ? side() : main();
const late = (['main', 'side'] as const).flatMap(place => (['place', 'page body'] as const).map(at => ({ place, at })));
it.each(late)('a detail of the $place screen, closed while its list reads again, leaves the focus on the $at of the other screen', async ({ place, at }) => {
  const card = await show('list', place);
  if (place === 'main') await act(async () => { tab.setSide({ menuId: 'home', params: {}, query: '?v=1' }); });
  press(await within(card).findByRole('button', { name: 'row a' }));
  act(() => { answer(null); });
  press(within(card).getByRole('button', { name: 'close detail' }));
  await waitFor(() => { expect(other(place).querySelector('[data-platform-page-content]')).not.toBeNull(); });
  const chosen = at === 'place' ? other(place) : other(place).querySelector<HTMLElement>('[data-platform-page-content]')!;
  act(() => { chosen.focus(); });
  expect(document.activeElement).toBe(chosen);
  act(() => { answer([]); });
  expect(document.activeElement).toBe(chosen);
});

const openDrawer = async (card: HTMLElement, opener: 'focused' | 'not focused') => {
  const row = await within(card).findByRole('button', { name: 'row a' });
  // Safari does not focus a button that is clicked.
  if (opener === 'focused') press(row); else { (document.activeElement as HTMLElement).blur(); fireEvent.click(row); }
  const close = await screen.findByRole('button', { name: '상세 닫기' });
  await waitFor(() => { expect(document.activeElement).toBe(close); });
  return close;
};
const drawers = (['main', 'side'] as const).flatMap(place => (['focused', 'not focused'] as const).map(opener => ({ place, opener })));
it.each(drawers)('a drawer of the $place screen gives the focus back to that screen when its row is gone (row $opener)', async ({ place, opener }) => {
  const card = await show('drawer', place);
  const close = await openDrawer(card, opener);
  act(() => { answer([]); });
  fireEvent.click(close);
  await waitFor(() => { expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(); });
  expect(document.activeElement).toBe(card);
});

it.each(['stays', 'is gone'] as const)('gives the focus to the first screen when the side screen closes under its drawer and the row %s', async row => {
  await openDrawer(await show('drawer', 'side'), 'focused');
  if (row === 'is gone') act(() => { answer([]); });
  await act(async () => { tab.setSide(null); });
  expect(document.querySelector('[data-side-screen]')).toBeNull();
  expect(document.activeElement).toBe(main());
});

const acted = () => act(async () => { await new Promise(done => { setTimeout(done, 5); }); });
/** The focus goes to a control of one screen, which hands it on at once to the control that is given back, in the other one. */
const handOver = async (from: string, to: string) => {
  handsOver = true;
  await show('passer', 'side');
  const enter = await screen.findByRole('button', { name: `enter ${from}` });
  const work = await screen.findByRole('button', { name: `work ${to}` });
  act(() => { enter.focus(); });
  expect(document.activeElement).toBe(work);
};
const ways = [['side', 'main'], ['main', 'side']] as const;
it.each(ways)('a control of the %s screen that hands the focus on to the %s screen at once: what is lost there stays there', async (from, to) => {
  await handOver(from, to);
  act(() => { drop[to]!(); });
  await acted();
  expect(document.activeElement).toBe(to === 'main' ? main() : side());
});
it.each(ways)('a control of the %s screen that hands the focus on to the %s screen at once: that one is worked in, and the skip link goes there', async (from, to) => {
  await handOver(from, to);
  const there = to === 'main' ? main() : side();
  expect([main(), side()].filter(card => card.dataset.working === 'true')).toEqual([there]);
  act(() => { screen.getByRole('link', { name: '본문으로 건너뛰기' }).click(); });
  expect(document.activeElement).toBe(there);
});

it.each(['never', 'before'])('a control of the host beside the shell that goes away gives no screen the focus (a screen had it: %s)', async had => {
  const card = await show('home', 'side');
  if (had === 'before') act(() => { card.focus(); });
  act(() => { screen.getByRole('button', { name: 'host tool' }).focus(); });
  act(() => { drop.host!(); });
  await acted();
  expect(document.activeElement).toBe(document.body);
});

it('a control that goes away in a window that the host draws over the screens leaves the focus in that window', async () => {
  await show('home', 'side');
  const over = document.createElement('div');
  over.setAttribute('role', 'dialog');
  over.dataset.state = 'open';
  over.tabIndex = -1;
  const control = document.createElement('button');
  over.append(control);
  document.body.append(over);
  act(() => { control.focus(); });
  act(() => { control.remove(); });
  await acted();
  const heir = document.activeElement;
  over.remove();
  expect(heir).toBe(over);
});

it('a control of the host that got the focus while the shell was hidden, and goes away after it is back, gives no screen the focus', async () => {
  const card = await show('home', 'side');
  act(() => { card.focus(); });
  await act(async () => { hideShell(true); });
  act(() => { screen.getByRole('button', { name: 'host tool' }).focus(); });
  await act(async () => { hideShell(false); });
  act(() => { drop.host!(); });
  await acted();
  expect(document.activeElement).toBe(document.body);
});
