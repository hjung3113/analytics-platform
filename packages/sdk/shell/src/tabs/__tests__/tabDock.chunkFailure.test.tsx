import { screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Board, LayoutNode } from '../../board/boardModel';
import { cards, click, eachTabsApp, main, session, start, title } from './test-support';

/** The code of the dock cannot be had (#4523), as after a deploy. */
const reload = vi.hoisted(() => vi.fn());
vi.mock('../../frame/reload', () => ({ reloadApp: reload }));
vi.mock('../../frame/TabDock', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js'); });
eachTabsApp();
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); return () => { vi.restoreAllMocks(); }; });

const group = (id: string): LayoutNode => ({ type: 'group', panes: [id], active: id });

it('says so with a retry, keeps the first screen, and draws no other one in a wrong place', async () => {
  const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
  const panes = ['a', 'b', 'c'].map((menuId, i) => ({ id: `p${i}`, screen: { menuId, params: {}, query }, previous: null }));
  localStorage.setItem(`platform:board:v2:${session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '셋', panes, selectedPaneId: 'p0', tree: { type: 'branch', dir: 'row', sizes: [30, 30, 40], children: panes.map(({ id }) => group(id)) } }] } satisfies Board));
  await start('/mars/b?v=1');
  await click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect([title(), cards().length, main.sides.length, [...document.querySelectorAll<HTMLElement>('[data-side-screen]')].map(({ hidden }) => hidden), document.querySelector('[data-pane-loading]')])
    .toEqual(['메뉴 a', 2, 2, [true, true], null]);
  await click(retry);
  expect(reload).toHaveBeenCalledOnce();
});
