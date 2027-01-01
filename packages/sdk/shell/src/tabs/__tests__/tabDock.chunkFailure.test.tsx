import { screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LayoutNode, TabLayoutDoc } from '../layout/model';
import { cards, click, eachTabsApp, main, publish, reported, session, settle, start, title } from './test-support';

/** The code of the dock cannot be had (#4523), as after a deploy. */
const reload = vi.hoisted(() => vi.fn());
vi.mock('../../frame/reload', () => ({ reloadApp: reload }));
vi.mock('../../frame/TabDock', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js'); });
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

it('says so with a retry, keeps the first screen, and draws no other one in a wrong place', async () => {
  await start('/mars/b?v=1');
  await openLayout('s1');
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect([title(), cards().length, main.sides.length, shownCards(), document.querySelector('[data-pane-loading]')])
    .toEqual(['메뉴 a', 2, 2, [false, false], null]);
  await click(retry);
  expect(reload).toHaveBeenCalledOnce();
});

it('says nothing on a tab that needs no dock, and says it again on the one that does', async () => {
  await start('/mars/b?v=1');
  const retries = () => screen.queryAllByRole('button', { name: '다시 시도' }).length;
  await openLayout('s1');
  await waitFor(() => { expect(retries()).toBe(1); });
  await openLayout('s2');
  await waitFor(() => { expect([shownCards(), retries()]).toEqual([[true], 0]); });
  await openLayout('s1');
  await waitFor(() => { expect([shownCards(), retries()]).toEqual([[false, false], 1]); });
  // The code was asked for once, so it is one error on record.
  expect(reported.mock.calls).toHaveLength(1);
});

it('reports nothing for a tab that needs no dock when the server data changes', async () => {
  await start('/mars/b?v=1');
  const retries = () => screen.queryAllByRole('button', { name: '다시 시도' }).length;
  await openLayout('s1');
  await waitFor(() => { expect(retries()).toBe(1); });
  await openLayout('s2');
  await waitFor(() => { expect([shownCards(), retries()]).toEqual([[true], 0]); });
  publish();
  await settle();
  expect([retries(), reported.mock.calls.length]).toEqual([0, 1]);
  await openLayout('s1');
  await waitFor(() => { expect(retries()).toBe(1); });
});
