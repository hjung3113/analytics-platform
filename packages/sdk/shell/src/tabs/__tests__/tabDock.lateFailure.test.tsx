import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LayoutNode, TabLayoutDoc } from '../layout/model';
import { click, eachTabsApp, go, host, reported, session, settle, start } from './test-support';

/** The download of the dock fails once the person is on a screen that is no menu (#4523). */
const reload = vi.hoisted(() => vi.fn());
vi.mock('../../frame/reload', () => ({ reloadApp: reload }));
const download = vi.hoisted(() => { let fail = () => {}; const failed = new Promise<void>(resolve => { fail = resolve; }); return { failed, fail: () => { fail(); } }; });
vi.mock('../../frame/TabDock', async () => { await download.failed; throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js'); });
eachTabsApp();
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); return () => { vi.restoreAllMocks(); }; });

const group = (id: string): LayoutNode => ({ type: 'group', panes: [id], active: id });

const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
const sheetOf = (id: string, name: string, menus: string[], sizes: number[]): TabLayoutDoc['sheets'][number] => {
  const panes = menus.map((menuId, i) => ({ id: `${id}p${i}`, screen: { menuId, params: {}, query }, previous: null }));
  return { id, name, panes, selectedPaneId: panes[0].id, tree: { type: 'branch', dir: 'row', sizes, children: panes.map(pane => group(pane.id)) } };
};
const openLayout = async (id: string) => {
  await click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector(`[data-layout="${id}"]`)).toBeTruthy(); });
  await click(document.querySelector<HTMLElement>(`[data-layout="${id}"]`)!);
};
const shownCards = () => [...document.querySelectorAll<HTMLElement>('[data-side-screen]')].map(({ hidden }) => !hidden);
beforeEach(() => {
  localStorage.setItem(`platform:board:v2:${session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [sheetOf('s1', '셋', ['a', 'b', 'c'], [30, 30, 40]), sheetOf('s2', '둘', ['a', 'b'], [50, 50])] } satisfies TabLayoutDoc));
});

it('puts a download that fails while a route without a menu is shown on record at the tab that needs the dock', async () => {
  await start('/mars/b?v=1');
  await openLayout('s1');
  await go(() => { window.history.back(); });
  const retries = () => screen.queryAllByRole('button', { name: '다시 시도' }).length;
  await act(async () => { host.navigate('/nowhere'); });
  await settle();
  expect(window.location.pathname).toBe('/nowhere');
  await act(async () => { download.fail(); });
  await settle();
  expect([retries(), reported.mock.calls.length]).toEqual([0, 0]);
  await go(() => { window.history.back(); });
  await openLayout('s1');
  await waitFor(() => { expect(retries()).toBe(1); });
  expect(reported.mock.calls).toHaveLength(1);
});
