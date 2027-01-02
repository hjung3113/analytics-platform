import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, type MenuEntry } from '@ap/kernel';
import { testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { contextCapabilities, groupId, NO_FEATURES, spaceId, type Permission } from '@ap/contracts';
import { manifests } from '../index';
import Faq from './Faq';

const compose = vi.hoisted(() => ({ openFrom: vi.fn(), panelId: 'voc-drawer', visible: false }));
vi.mock('@ap/components', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/components')>(),
  useVocCompose: () => compose,
}));

const opsHome: MenuEntry = {
  id: 'ops-home', primary: true, group: groupId('ops'), label: { ko: '운영 홈', en: 'Ops home' }, description: { ko: '', en: '' }, path: '/ops/home', icon: House,
  permission: 'notice:view', requiresScope: false, pageType: 'management', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
};
const vocMenu: MenuEntry = { ...opsHome, id: 'voc', group: groupId('noticeVoc'), label: { ko: 'VOC', en: 'VOC' }, path: '/voc', permission: 'voc:view', primary: false };
const registry = createRegistry({
  permissions: [], spaces: [testSpace({ id: spaceId('ops'), homeMenuId: 'ops-home' })],
  groups: [{ id: groupId('noticeVoc'), label: { ko: '소통', en: 'Communication' }, icon: House, space: null }, { id: groupId('ops'), label: { ko: '운영', en: 'Ops' }, icon: House, space: spaceId('ops') }],
  menus: [...manifests, vocMenu, opsHome],
});

function mount(permissions: Permission[]) {
  window.history.replaceState(null, '', '/faq');
  const session = testSession(permissions); // a stable snapshot: a new object per read re-renders forever
  render(<I18nProvider><PlatformProvider equipmentAxes={[]} adapter={testAdapter({ session: () => session })} registry={registry}><Faq /></PlatformProvider></I18nProvider>);
}
afterEach(() => { cleanup(); compose.openFrom.mockClear(); window.history.replaceState(null, '', '/'); });

describe('FAQ placeholder', () => {
  it('declares a screen for the faq menu', () => {
    expect(manifests.find(m => m.id === 'faq')?.component).toBeDefined();
  });

  it('shows the short FAQ status and opens the shell composer in place', () => {
    mount(['notice:view', 'voc:view']);
    expect(screen.getByText('준비 중입니다')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'VOC 남기기' });
    expect(button.getAttribute('aria-controls')).toBe(compose.panelId);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(compose.openFrom).toHaveBeenCalledWith(button);
    expect(window.location.pathname).toBe('/faq');
    expect(screen.queryByText('자주 묻는 질문은 준비 중입니다. 궁금한 점은 VOC로 남겨 주세요.')).toBeNull();
    expect(screen.queryByText(/레지스트리|Context/)).toBeNull();
  });

  it('hides the VOC action when the user cannot open it', () => {
    mount(['notice:view']);
    expect(screen.queryByText('VOC 남기기')).toBeNull();
  });
});
