import { act, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { LayoutNode, TabLayoutDoc } from '../layout/model';
import { click, eachTabsApp, main, session, settle, start, title } from './test-support';

/** A tab that needs the dock while its code is still on its way (#4523). */
const gate = vi.hoisted(() => { let open = () => {}; const opened = new Promise<void>(resolve => { open = resolve; }); return { opened, open: () => { open(); } }; });
vi.mock('../../frame/TabDock', async importActual => { await gate.opened; return importActual(); });
eachTabsApp();

const group = (id: string): LayoutNode => ({ type: 'group', panes: [id], active: id });

it('covers the area until the dock is there, and draws no screen in a place it does not have', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
  const panes = ['a', 'b', 'c'].map((menuId, i) => ({ id: `p${i}`, screen: { menuId, params: {}, query }, previous: null }));
  localStorage.setItem(`platform:board:v2:${session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '셋', panes, selectedPaneId: 'p0', tree: { type: 'branch', dir: 'row', sizes: [30, 30, 40], children: panes.map(({ id }) => group(id)) } }] } satisfies TabLayoutDoc));
  await start('/mars/b?v=1');
  await click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  await waitFor(() => { expect(main.sides).toHaveLength(2); });
  await settle();
  const cards = () => [...document.querySelectorAll<HTMLElement>('[data-side-screen]')].map(({ hidden }) => hidden);
  expect([title(), cards(), document.querySelectorAll('[data-pane-loading]').length, document.querySelector('[data-pane-dock]')]).toEqual(['메뉴 a', [true, true], 1, null]);
  await act(async () => { gate.open(); await gate.opened; });
  await waitFor(() => { expect([cards(), document.querySelector('[data-pane-loading]')]).toEqual([[false, false], null]); });
  expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(3);
});
