import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';

vi.mock('../WindowTabs', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js'); });

const entry = (id: string) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, primary: id === 'a',
  component: (() => <PlatformPage><p>화면</p></PlatformPage>) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('a'), entry('b'), entry('c')],
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('innerWidth', 1440);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('opens a picked menu in the one tab there is when the code of the tabs cannot be had, now and at the next pick (#4523)', async () => {
  window.history.replaceState(null, '', '/mars/a?v=1');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} mainTabs><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
  for (const id of ['b', 'c']) {
    fireEvent.click(await screen.findByRole('link', { name: `메뉴 ${id}` }));
    await waitFor(() => { expect(screen.getByRole('main').querySelector('h1')).toHaveTextContent(`메뉴 ${id}`); });
    expect(window.location.pathname).toBe(`/mars/${id}`);
  }
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it('says that «탭 배치» could not be opened when its code cannot be had (#4523)', async () => {
  window.history.replaceState(null, '', '/mars/a?v=1');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} mainTabs><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '탭 배치 저장 및 열기' }));
  await waitFor(() => { expect(document.querySelector('[data-toast-item]')).toHaveTextContent('탭 배치를 불러오지 못했습니다.'); });
});
