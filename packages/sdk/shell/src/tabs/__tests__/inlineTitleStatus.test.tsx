import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { stubLayout } from './test-support';

const ReadOnlyPage = () => (
  <PlatformPage readOnly layout="fill">
    <p>read-only body</p>
  </PlatformPage>
);

const SidePage = () => (
  <PlatformPage layout="fill">
    <p>side body</p>
  </PlatformPage>
);

const entry = (id: string, component: ComponentType<{ params: Record<string, string> }>, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: component as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false,
  context: contextCapabilities({ time: 'apply' }),
  pageType: 'analysis' as const,
  query: { mode: 'live' as const },
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: [],
  ...extra,
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [
    entry('a', ReadOnlyPage, { primary: true }),
    entry('b', SidePage),
  ],
});

let main: ReturnType<typeof useMainTab>;
function Probe() { main = useMainTab(); return null; }

const session = testSession(['platform:view']);

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  stubLayout();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
});

afterEach(() => {
  cleanup();
  resetLiveTabsForTests();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('PlatformPage declared readOnly status across header hosts (#4694 C13)', () => {
  it('keeps the declared read-only mark and title focus moving into the inline query bar and back', async () => {
    window.history.replaceState(null, '', '/mars/a?v=1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
    render(
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
            <Probe />
            <AppShell>
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>,
    );

    const mainRegion = screen.getByRole('main');
    const ordinaryTitle = await within(mainRegion).findByRole('heading', { level: 1, name: '메뉴 a' });
    expect(mainRegion.querySelector('header')).toContainElement(ordinaryTitle);
    expect(within(mainRegion).getByText('조회 전용')).toBeTruthy();

    act(() => { ordinaryTitle.focus(); });
    expect(ordinaryTitle).toHaveFocus();

    // Open a side screen: title moves into the inline query bar; focus lands on the new side section, never body.
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: '?v=1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00' }); });
    await waitFor(() => {
      const inlineBar = mainRegion.querySelector('[data-workspace-query-row]');
      expect(inlineBar).not.toBeNull();
      expect(within(inlineBar as HTMLElement).getByRole('heading', { level: 1, name: '메뉴 a' })).toBeTruthy();
    });
    const sideSection = document.getElementById(`platform-side-${main.sides[0]!.id}`);
    expect(sideSection).not.toBeNull();
    expect(document.activeElement).toBe(sideSection);
    expect(document.activeElement).not.toBe(document.body);
    const inlineBar = mainRegion.querySelector('[data-workspace-query-row]') as HTMLElement;
    expect(within(inlineBar).getByText('조회 전용')).toBeTruthy();
    const inlineTitle = within(inlineBar).getByRole('heading', { level: 1, name: '메뉴 a' });
    act(() => { inlineTitle.focus(); });
    expect(inlineTitle).toHaveFocus();

    // Close the side screen: title and read-only mark return to the ordinary header; focus lands on main, never body.
    await act(async () => { main.closeSide(main.sides[0]!.id); });
    await waitFor(() => {
      expect(mainRegion.querySelector('header')?.contains(within(mainRegion).getByRole('heading', { level: 1, name: '메뉴 a' }))).toBe(true);
    });
    expect(within(mainRegion.querySelector('header')!).getByText('조회 전용')).toBeTruthy();
    expect(document.activeElement).toBe(mainRegion);
    expect(document.activeElement).not.toBe(document.body);
  });
});
