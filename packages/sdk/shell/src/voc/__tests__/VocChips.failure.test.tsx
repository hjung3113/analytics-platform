import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AppShell } from '../../frame/AppShell';

vi.mock('../VocChips', () => { throw new Error('chunk is gone'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps the form usable and says so when the screen details can not be loaded', async () => {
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
  expect(await drawer.findByRole('button', { name: /다시|새로고침/ })).toBeVisible();
  expect(drawer.getByLabelText('내용')).toBeVisible();
  expect(drawer.getByRole('button', { name: '닫기' })).toBeVisible();
});
