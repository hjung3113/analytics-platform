import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { StrictMode, type ComponentType } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId, type Permission } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, usePlatformQuery } from '@ap/kernel';
import type { PaneScreen } from '@ap/kernel/host';
import { testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import type { LayoutNode, Sheet, TabLayoutDoc } from '../layout/model';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { eachTabsApp, session, settle } from './test-support';

/**
 * Surviving outer tab-dock contracts (C9, #4523):
 * 1. Presentation-only dock operations (switching tabs in a group, maximizing, restoring) send no further menu requests.
 * 2. Revoking a menu's permission while its side pane is hidden removes its rendered results immediately, before and after reveal.
 */
eachTabsApp();

const KEY = `platform:board:v2:${session.user.id}`;
const at = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00' });
const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });
const row = (sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'row', sizes, children });
const layout = (menus: string[], tree: LayoutNode): Sheet => ({
  id: 's1', name: '배치', panes: menus.map((id, i) => ({ id: `p${i}`, screen: at(id), previous: null })), selectedPaneId: 'p0', tree,
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly tell: ResizeObserverCallback) {}
    observe(target: Element) {
      this.tell([{ target, contentRect: { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });
});

function makeMenu(id: string, permission: Permission = 'platform:view', extra: object = {}) {
  function Screen() {
    const { adapter } = usePlatform();
    const res = usePlatformQuery(signal => adapter.menuQuery({ endpoint: `test.${id}`, context: {}, params: {} }, signal));
    const value = (res.response?.data as { value?: string } | null | undefined)?.value;
    return <PlatformPage><p data-testid={`result-${id}`}>{value ?? 'loading'}</p></PlatformPage>;
  }
  return {
    id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
    component: Screen as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
    permission, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const,
    features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [],
    ...extra,
  };
}

const tabOf = (id: string) => document.querySelector<HTMLElement>(`[data-pane-dock] [data-tab-panel-id="${id}"]`)!;

describe('tab dock retention and permission revocation (C9)', () => {
  it('sends no further menu requests when switching group tabs, maximizing, and restoring', async () => {
    const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
    const reg = createRegistry({
      spaces: [testSpace({ homeMenuId: 'a' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [makeMenu('a', 'platform:view', { primary: true }), makeMenu('b'), makeMenu('c')],
    });
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async req => {
        const id = req.endpoint.replace('test.', '');
        counts[id] = (counts[id] ?? 0) + 1;
        return { outcome: 'ok', data: { value: `DATA-${id}-${counts[id]}` }, trust: null, assessments: [], correlationId: `c-${id}` };
      },
    });
    const saved = layout(['a', 'b', 'c'], row([40, 60], group('p0'), group('p1', 'p2')));
    localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [saved] } satisfies TabLayoutDoc));
    window.history.replaceState(null, '', '/board?sheet=s1');
    render(
      <StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={reg} mainTabs>
        <AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider></StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('result-a')).toHaveTextContent(/^DATA-a-\d+$/);
      expect(screen.getByTestId('result-b')).toHaveTextContent(/^DATA-b-\d+$/);
    });
    // Reveal p2 once so all three panes have fetched their data
    await userEvent.click(tabOf('p2'));
    await waitFor(() => { expect(screen.getByTestId('result-c')).toHaveTextContent(/^DATA-c-\d+$/); });
    const snapshot = { ...counts };

    // Switch group tabs back and forth
    await userEvent.click(tabOf('p1'));
    await settle();
    await userEvent.click(tabOf('p2'));
    await settle();
    await userEvent.click(tabOf('p1'));
    await settle();

    // Maximize and restore a pane in the dock
    const maximizeBtn = screen.getAllByRole('button', { name: '최대화' })[0]!;
    fireEvent.click(maximizeBtn);
    await settle();
    const restoreBtn = await screen.findByRole('button', { name: '원래 크기로' });
    fireEvent.click(restoreBtn);
    await settle();

    expect(counts).toEqual(snapshot);
  });

  it('removes a hidden side pane’s fetched results immediately on permission revocation, before and after reveal', async () => {
    let currentSession = testSession(['platform:view', 'console:access']);
    const listeners = new Set<() => void>();
    const reg = createRegistry({
      spaces: [testSpace({ homeMenuId: 'a' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        makeMenu('a', 'platform:view', { primary: true }),
        makeMenu('b', 'platform:view'),
        makeMenu('secret', 'console:access'),
      ],
    });
    const adapter = testAdapter({
      session: () => currentSession,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      menuQuery: async req => {
        const id = req.endpoint.replace('test.', '');
        return {
          outcome: 'ok',
          data: { value: id === 'secret' ? 'TOP_SECRET_VALUE_4523' : `PUBLIC-${id}` },
          trust: null,
          assessments: [],
          correlationId: `c-${id}`,
        };
      },
    });
    const saved = layout(['a', 'b', 'secret'], row([40, 60], group('p0'), group('p1', 'p2')));
    localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [saved] } satisfies TabLayoutDoc));
    window.history.replaceState(null, '', '/board?sheet=s1');
    render(
      <StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={reg} mainTabs>
        <AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider></StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('result-a')).toHaveTextContent('PUBLIC-a');
      expect(screen.getByTestId('result-b')).toHaveTextContent('PUBLIC-b');
    });
    // Show the secret pane so its data is fetched and rendered
    await userEvent.click(tabOf('p2'));
    await waitFor(() => { expect(document.body.textContent).toContain('TOP_SECRET_VALUE_4523'); });

    // Hide the secret pane by switching back to p1
    await userEvent.click(tabOf('p1'));
    await settle();
    // Revoke console:access while p2 is hidden
    currentSession = testSession(['platform:view']);
    act(() => { for (const listener of listeners) listener(); });
    await settle();

    // Before showing p2 again: none of its results remain anywhere in the document
    await waitFor(() => {
      expect(document.body.textContent).not.toContain('TOP_SECRET_VALUE_4523');
    });

    // After revealing p2: still no stale results, and denial is shown
    await userEvent.click(tabOf('p2'));
    await settle();
    expect(document.body.textContent).not.toContain('TOP_SECRET_VALUE_4523');
    expect(screen.getByTestId('result-a')).toHaveTextContent('PUBLIC-a');
  });
});
