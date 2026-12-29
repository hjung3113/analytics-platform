import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider, type PlatformMenuEntry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { GlobalContextBar } from '../LazyGlobalContextBar';

// #4380: the bar's chunk stays on its way until a test ends it, so each route shows what it does without the bar.
const chunk = vi.hoisted(() => {
  let fail: (error: Error) => void = () => {};
  const arrival = new Promise<never>((_resolve, reject) => { fail = reject; });
  arrival.catch(() => {});
  return { arrival, fail: (error: Error) => fail(error) };
});
vi.mock('../GlobalContextBar', () => chunk.arrival);

const Page = () => <PlatformPage>screen content</PlatformPage>;
const menu = (id: string, over: Partial<PlatformMenuEntry> = {}): PlatformMenuEntry => ({ id, group: groupId('fixture'), path: `/${id}`, primary: true, label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [], component: Page as unknown as PlatformMenuEntry['component'], ...over });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'plain' })],
  groups: [{ id: groupId('fixture'), space: spaceId('mars'), label: { ko: '공간', en: 'Space' }, icon: House }],
  menus: [menu('plain'), menu('timed', { primary: false, context: { ...noContext, time: 'apply' } })],
});
const session = testSession(['platform:view']);
const open = (path: string) => {
  window.history.replaceState(null, '', path);
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}><RouteOutlet /></PlatformProvider></I18nProvider>);
};
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('a route with no usable Context key draws without the bar, and a route with one waits for it; a failed bar shows its retry only where the bar belongs', async () => {
  const plain = open('/plain');
  expect(await screen.findByText('screen content')).toBeVisible();
  plain.unmount();

  const timed = open('/timed');
  await settle();
  expect(screen.queryByText('screen content')).toBeNull();

  chunk.fail(new TypeError('Failed to fetch dynamically imported module: /assets/fixture-bar.js'));
  await waitFor(() => expect(document.querySelector('[data-shell-boundary]')).not.toBeNull());
  expect(screen.getByText('screen content')).toBeVisible();
  timed.unmount();

  open('/plain');
  expect(await screen.findByText('screen content')).toBeVisible();
  await settle();
  expect(document.querySelector('[data-shell-boundary]')).toBeNull();
});
