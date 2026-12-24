import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState, type ComponentType, type LazyExoticComponent } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage, RecoverButton, useInPlaceDetail } from '@ap/components';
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
let answer: (keys: string[]) => void = () => {};
/** A list whose rows open a detail in place. */
function List() {
  const [keys, setKeys] = useState(['a']);
  answer = setKeys;
  const detail = useInPlaceDetail<string>({ rows: { list: keys }, enabled: true });
  return <PlatformPage>{keys.map(key => <button key={key} type="button" {...detail.control('list', key, key)}>{`row ${key}`}</button>)}
    {detail.selected !== null && <button type="button" onClick={detail.close}>close detail</button>}</PlatformPage>;
}
const entry = (id: string, component: () => React.JSX.Element, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, component: component as unknown as LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [], ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('home', () => <PlatformPage>home</PlatformPage>, { primary: true }), entry('rejected', Rejected), entry('list', List)],
});
const session = testSession(['platform:view']);
let tab: ReturnType<typeof useMainTab>;
function Tab() { tab = useMainTab(); return null; }
const main = () => document.getElementById('platform-main')!;
const side = () => screen.getByRole('region', { name: /^옆 화면/ });
/** Shows the menu in the place and returns its card. */
async function show(menuId: string, place: 'main' | 'side') {
  window.history.replaceState(null, '', `/mars/${place === 'main' ? menuId : 'home'}?v=1`);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Tab /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
  if (place === 'main') return main();
  await act(async () => { tab.setSide({ menuId, params: {}, query: '?v=1' }); });
  return side();
}
const press = (button: HTMLElement) => { act(() => { button.focus(); }); fireEvent.click(button); };

beforeEach(() => {
  shape = { at: 'notice', replacesPage: false };
  opensDetail = false;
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
