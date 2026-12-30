import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AppShell } from '../../frame/AppShell';
import { reloadApp } from '../../frame/reload';

const chunk = vi.hoisted(() => {
  let fail = () => {};
  const gone = new Promise<never>((_, reject) => { fail = () => { reject(new Error('chunk is gone')); }; });
  return { gone, fail };
});
vi.mock('../VocChips', () => chunk.gone);
vi.mock('../../frame/reload', () => ({ reloadApp: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('offers no form to send while the screen details it would attach are not on show, and reloads when they can not be loaded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', '/?v=1');
  const registry = createRegistry({
    spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [{
      id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view',
      requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
    }],
  });
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} slots={{ vocCompose: { Compose: () => <input aria-label="내용" /> } }}>
    <AppShell><p>본문</p></AppShell>
  </PlatformProvider></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: /^VOC 등록/ }));
  const drawer = within(screen.getByRole('complementary', { name: 'VOC 등록' }));
  expect(drawer.queryByLabelText('내용')).toBeNull();
  chunk.fail();
  fireEvent.click(await drawer.findByRole('button', { name: /다시/ }));
  expect(reloadApp).toHaveBeenCalledOnce();
  expect(drawer.queryByLabelText('내용')).toBeNull();
  fireEvent.click(drawer.getByRole('button', { name: '닫기' }));
  expect(screen.queryByRole('complementary', { name: 'VOC 등록' })).toBeNull();
});
