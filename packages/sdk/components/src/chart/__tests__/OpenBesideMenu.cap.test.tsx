import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { OpenBesideMenu } from '../NextAnalysisItems';

const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'm0' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'].map((id, i) => entry(id, i === 0 ? { primary: true } : {})),
});
const session = testSession(['platform:view']);
const address = '/mars/m0?v=1&from=2026-09-01T00%3A00%3A00&to=2026-10-01T00%3A00%3A00&scopeId=S1';
const range = { from: '2026-09-24T07:00:00', to: '2026-09-24T22:00:00' };

let tabs: ReturnType<typeof useMainTab>;
function Harness() {
  tabs = useMainTab();
  return <OpenBesideMenu range={range} dayAxis={false} />;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', address);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('disables menus that have no room at eight screens with the cap reason, while keeping already-open side menus enabled', async () => {
  render(
    <I18nProvider>
      <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
        <Harness />
      </PlatformProvider>
    </I18nProvider>,
  );
  act(() => {
    tabs.open('t-cap', address, {
      side: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'].map((menuId, i) => ({
        id: `s${i + 1}`,
        screen: { menuId, params: {}, query: '?v=1' },
      })),
    });
  });

  await userEvent.click(screen.getByRole('button', { name: '옆에 열기' }));
  const unavailable = screen.getByRole('menuitem', { name: /메뉴 m8/ });
  const replaceable = screen.getByRole('menuitem', { name: /메뉴 m1/ });
  expect(unavailable.getAttribute('aria-disabled')).toBe('true');
  expect(unavailable.textContent).toContain('8개까지');
  expect(replaceable.getAttribute('aria-disabled')).not.toBe('true');

  await userEvent.click(replaceable);
  expect(new URLSearchParams(tabs.sides[0]!.screen.query).get('from')).toBe(range.from);
});
