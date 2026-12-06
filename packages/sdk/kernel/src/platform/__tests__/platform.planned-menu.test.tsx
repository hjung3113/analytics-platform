import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useRecentLinks, useRecentVisits, type HostPlatform, type Recent } from '../platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace, testScreen } from '../../testing';

// #1944: a menu registered without a screen (no `component`, no `moduleScreen`) is shown but never remembered:
// not in the recent visits and not as the space's last screen, so 이어서 and 최근 방문 never point at an empty place.

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, path: string, over: object = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'overview' as const, features, pageKeys: [], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'built' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [entry('built', '/built', { primary: true, component: testScreen }), entry('planned', '/planned'), entry('hidden', '/hidden', { component: testScreen, navHidden: true })],
});

let host: HostPlatform;
let visits: readonly Recent[];
let links: readonly { menu: { id: string }; href: string }[];
function Consumer() {
  host = useHostPlatform();
  visits = useRecentVisits();
  links = useRecentLinks();
  return null;
}
const viewer = testSession(['platform:view']);
const mount = () => render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => viewer })} registry={registry}><Consumer /></PlatformProvider></I18nProvider>);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/built?v=1');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('planned menus leave no trace (#1944)', () => {
  it('records neither a recent visit nor the space resume for a menu without a screen', async () => {
    const session = testSession(['platform:view']);
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Consumer /></PlatformProvider></I18nProvider>);
    expect(visits.map(v => v.menuId)).toEqual(['built']);
    await act(async () => { host.navigate('/planned?v=1'); });
    expect(host.route?.menu.id).toBe('planned');
    expect(visits.map(v => v.menuId)).toEqual(['built']);
    expect(host.spaceResume(spaceId('mars'))?.menuId).toBe('built');
    expect(host.spaceEntry(spaceId('mars'))).toMatchObject({ menuId: 'built', resumed: true });
  });

});

// #3689: a hidden (`navHidden`) or screenless menu that an older build stored stays in storage and opens by direct address, but is not offered again.
describe('stored references to hidden menus (#3689)', () => {
  it('keeps a navHidden menu out of the favorites handed to consumers and leaves the stored list alone', async () => {
    const key = 'platform:favorites:u1';
    localStorage.setItem(key, JSON.stringify(['hidden', 'built', 'retired-unknown']));
    mount();
    expect(host.favorites).toEqual(['built', 'retired-unknown']);
    await act(async () => { host.toggleFavorite('built'); });
    expect(host.favorites).toEqual(['retired-unknown']);
    expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual(['hidden', 'retired-unknown']);
  });

  it('does not resolve a stored recent visit of a menu without a screen', () => {
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'planned', url: '/planned?v=1', at: 3 }, { menuId: 'built', url: '/built', at: 2 }]));
    mount();
    expect(links.map(l => l.menu.id)).toEqual(['built']);
    expect(visits.map(v => v.menuId)).toContain('planned');
    expect(host.recentHref({ menuId: 'planned', url: '/planned?v=1' })).toBeNull();
  });

  it('keeps a stored recent visit of a navHidden detail menu that has a screen', () => {
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'hidden', url: '/hidden?v=1', at: 3 }]));
    mount();
    expect(links.filter(l => l.menu.id !== 'built').map(l => l.menu.id)).toEqual(['hidden']);
    const hiddenLink = links.find(l => l.menu.id === 'hidden');
    expect(hiddenLink?.href).toContain('/hidden');
    expect(hiddenLink?.href).toContain('v=1');
  });

  it('does not resume a stored space-last address of a menu without a screen and enters by the default menu', () => {
    window.history.replaceState(null, '', '/');
    sessionStorage.setItem('platform:space-last:u1', JSON.stringify({ mars: '/planned?v=1' }));
    mount();
    expect(host.spaceResume(spaceId('mars'))).toBeNull();
    expect(host.spaceEntry(spaceId('mars'))).toMatchObject({ menuId: 'built', resumed: false });
    expect(host.canOpen('planned')).toBe(true);
  });
});
