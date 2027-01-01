import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSpace } from '@ap/kernel/testing';
import { TransientOverlayScope } from '@ap/ui';
import { HeaderOverflowItem } from '../HeaderOverflowItem';
import { PlatformPage } from '../PlatformPage';
import { PlatformPageMenuGroup } from '../pageHost';

// Items of the host in the page's `⋯` (#4523).
const menu = (id: string, path: string, requiresScope = false) => ({
  id, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const, requiresScope,
  context: noContext, pageType: 'overview' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('home', '/'), primary: true }, menu('scoped', '/scoped', true)],
});
beforeEach(() => { for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const ran = vi.fn();
const mounted = vi.fn();
const HOST = { title: '호스트', items: (pick: (action: () => void) => void) => <HeaderOverflowItem label="호스트 동작" onSelect={() => { pick(ran); }} /> };
async function mount(page: ReactNode, url = '/') {
  window.history.replaceState(null, '', url);
  const view = render(<I18nProvider><PlatformProvider adapter={testAdapter({})} registry={registry}>{page}</PlatformProvider></I18nProvider>);
  await screen.findByRole('heading', { level: 1 });
  await act(async () => { await new Promise(done => { setTimeout(done, 0); }); });
  return view;
}
const more = () => screen.queryByRole('button', { name: '더보기' });
const own = <HeaderOverflowItem label="페이지 동작" onSelect={mounted} />;

it('has the items of the host in a named group after the ones of the page', async () => {
  await mount(<PlatformPageMenuGroup.Provider value={HOST}><PlatformPage secondaryActions={own}>본문</PlatformPage></PlatformPageMenuGroup.Provider>);
  await userEvent.click(more()!);
  const all = screen.getByRole('group', { name: '기타 페이지 동작' });
  expect(within(all).getAllByRole('button').map(item => item.textContent)).toEqual(['페이지 동작', '호스트 동작']);
  expect(within(all).getAllByRole('separator')).toHaveLength(1);
  expect(within(within(all).getByRole('group', { name: '호스트' })).getAllByRole('button').map(item => item.textContent)).toEqual(['호스트 동작']);
});

it('draws the menu for the items of the host alone, but not on a page that holds its actions back', async () => {
  const view = await mount(<PlatformPageMenuGroup.Provider value={HOST}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider>);
  await userEvent.click(more()!);
  expect([screen.getByRole('group', { name: '호스트' }).textContent, screen.queryByRole('separator')]).toEqual(['호스트호스트 동작', null]);
  view.unmount();
  await mount(<PlatformPageMenuGroup.Provider value={HOST}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider>, '/scoped');
  expect(more()).toBeNull();
});

it('leaves a page of a host without items as it was', async () => {
  await mount(<PlatformPage>본문</PlatformPage>);
  expect(more()).toBeNull();
  cleanup();
  await mount(<PlatformPage secondaryActions={own}>본문</PlatformPage>);
  await userEvent.click(more()!);
  const all = screen.getByRole('group', { name: '기타 페이지 동작' });
  expect([within(all).getAllByRole('button').length, within(all).queryByRole('group'), within(all).queryByRole('separator')]).toEqual([1, null, null]);
});

it('runs what the host picked before anything that listens to focus, gives focus back to its button, and leaves focus where the action put it', async () => {
  const seen: unknown[] = [];
  ran.mockImplementation(() => { seen.push('ran'); });
  await mount(<PlatformPageMenuGroup.Provider value={HOST}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider>);
  const user = userEvent.setup();
  more()!.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: '호스트 동작' })).toHaveFocus();
  more()!.addEventListener('focus', () => { seen.push('focus'); }, { once: true });
  fireEvent.click(screen.getByRole('button', { name: '호스트 동작' }));
  expect([...seen, document.activeElement === more()]).toEqual(['ran', 'focus', true]);
  await waitFor(() => { expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull(); });
  expect(more()).toHaveFocus();
  await user.keyboard('{Enter}{Escape}');
  await waitFor(() => { expect(more()).toHaveFocus(); });
  expect(seen).toEqual(['ran', 'focus']);

  const elsewhere = document.body.appendChild(document.createElement('button'));
  ran.mockImplementation(() => { elsewhere.focus(); });
  await user.keyboard('{Enter}');
  fireEvent.click(screen.getByRole('button', { name: '호스트 동작' }));
  await waitFor(() => { expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull(); });
  await act(async () => { await new Promise(done => { setTimeout(done, 0); }); });
  expect(elsewhere).toHaveFocus();
  elsewhere.remove();
});

it('gives focus back to its button when the action drew the page at once and took the picked item away', async () => {
  let drawn = 0;
  function Page() {
    const [turn, setTurn] = useState(0);
    drawn = turn;
    const host = { title: '호스트', items: (pick: (action: () => void) => void) => <HeaderOverflowItem label="호스트 동작" onSelect={() => { pick(() => { flushSync(() => { setTurn(1); }); }); }} /> };
    return <PlatformPageMenuGroup.Provider value={host}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider>;
  }
  await mount(<Page />);
  more()!.focus();
  await userEvent.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: '호스트 동작' })).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => { expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull(); });
  expect([drawn, document.activeElement === more()]).toEqual([1, true]);
});

it('asks the host anew when the menu is opened again before its closing animation ends', async () => {
  // jsdom plays no animation, so the layer is told that each of its two states has one.
  const styles = window.getComputedStyle.bind(window);
  vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string | null) => new Proxy(styles(element, pseudo), {
    get(all, key) {
      if (key === 'animationName') return element.getAttribute('data-state') ?? 'none';
      const value: unknown = Reflect.get(all, key, all);
      return typeof value === 'function' ? value.bind(all) : value;
    },
  }));
  const asked = vi.fn();
  const Asking = () => { useEffect(() => { asked(); }, []); return null; };
  await mount(<PlatformPageMenuGroup.Provider value={{ title: '호스트', items: () => <Asking /> }}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider>);
  const layer = () => document.querySelector('[role="group"][data-state]');
  await userEvent.click(more()!);
  const first = layer();
  expect([first?.getAttribute('data-state'), asked.mock.calls.length]).toEqual(['open', 1]);
  fireEvent.click(more()!);
  expect([layer(), layer()?.getAttribute('data-state')]).toEqual([first, 'closed']);
  fireEvent.click(more()!);
  expect([layer(), layer()?.getAttribute('data-state'), asked.mock.calls.length]).toEqual([first, 'open', 2]);
});

it('takes one pick while the layer goes, and the next opening closes as any other', async () => {
  const styles = window.getComputedStyle.bind(window);
  vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string | null) => new Proxy(styles(element, pseudo), {
    get(all, key) {
      if (key === 'animationName') return element.getAttribute('data-state') ?? 'none';
      const value: unknown = Reflect.get(all, key, all);
      return typeof value === 'function' ? value.bind(all) : value;
    },
  }));
  const picked = vi.fn();
  const host = { title: '호스트', items: (pick: (action: () => void) => void) => <HeaderOverflowItem label="호스트 동작" onSelect={() => { pick(picked); }} /> };
  const ended = (layer: Element) => { const end = new Event('animationend', { bubbles: true }); Object.defineProperty(end, 'animationName', { value: 'closed' }); fireEvent(layer, end); };
  let showScope: (active: boolean) => void = () => {};
  function Page() {
    const [active, setActive] = useState(true);
    useEffect(() => { showScope = setActive; }, []);
    return <TransientOverlayScope active={active}><PlatformPageMenuGroup.Provider value={host}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider></TransientOverlayScope>;
  }
  await mount(<Page />);
  await userEvent.click(more()!);
  const layer = screen.getByRole('group', { name: '기타 페이지 동작' });
  const item = screen.getByRole('button', { name: '호스트 동작' });
  fireEvent.click(item);
  fireEvent.click(item);
  expect([layer.getAttribute('data-state'), picked.mock.calls.length]).toEqual(['closed', 1]);
  // A layer that is taken away never comes to its close.
  act(() => { showScope(false); });
  ended(layer);
  await waitFor(() => { expect(layer).not.toBeInTheDocument(); });
  act(() => { showScope(true); });
  await userEvent.click(more()!);
  const next = screen.getByRole('group', { name: '기타 페이지 동작' });
  fireEvent.keyDown(next, { key: 'Escape' });
  ended(next);
  await waitFor(() => { expect(next).not.toBeInTheDocument(); });
  await waitFor(() => { expect(more()).toHaveFocus(); });
  expect(picked).toHaveBeenCalledTimes(1);
});
