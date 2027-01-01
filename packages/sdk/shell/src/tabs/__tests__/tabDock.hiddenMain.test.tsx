import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { LayoutNode, TabLayoutDoc } from '../layout/model';
import { click, eachTabsApp, main, session, settle, start } from './test-support';

/** A layout whose first screen stands behind another tab of its group while the dock loads (#4523 F5). */
const gate = vi.hoisted(() => { let open = () => {}; const opened = new Promise<void>(resolve => { open = resolve; }); return { opened, open: () => { open(); } }; });
vi.mock('../../frame/TabDock', async importActual => { await gate.opened; return importActual(); });
eachTabsApp();

const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });

it('keeps the first screen hidden, inert and unmounted while behind another tab during dock load and after, until brought to front', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const query = '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
  const panes = ['a', 'b', 'c'].map((menuId, i) => ({ id: `p${i}`, screen: { menuId, params: {}, query }, previous: null }));
  const tree: LayoutNode = { type: 'branch', dir: 'row', sizes: [50, 50], children: [group('p1', 'p0'), group('p2')] };
  localStorage.setItem(`platform:board:v2:${session.user.id}`, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '뒤', panes, selectedPaneId: 'p1', tree }] } satisfies TabLayoutDoc));
  await start('/mars/b?v=1');
  await click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ }));
  await waitFor(() => { expect(document.querySelector('[data-layout="s1"]')).toBeTruthy(); });
  await click(document.querySelector<HTMLElement>('[data-layout="s1"]')!);
  await waitFor(() => { expect(main.sides).toHaveLength(2); });
  await settle();
  const mainEl = document.getElementById('platform-main')!;
  expect([document.querySelector('[data-pane-dock]'), document.querySelectorAll('[data-pane-loading]').length, mainEl.hidden, mainEl.hasAttribute('inert'), mainEl.querySelector('input')])
    .toEqual([null, 1, true, true, null]);
  await act(async () => { gate.open(); await gate.opened; });
  await waitFor(() => { expect(document.querySelector('[data-pane-loading]')).toBeNull(); });
  expect([mainEl.hidden, mainEl.hasAttribute('inert'), mainEl.querySelector('input')]).toEqual([true, true, null]);
  await userEvent.click(document.querySelector<HTMLElement>('[data-pane-dock] [data-tab-panel-id="p0"]')!);
  await settle();
  await waitFor(() => { expect([mainEl.hidden, mainEl.hasAttribute('inert')]).toEqual([false, false]); });
  const input = mainEl.querySelector<HTMLInputElement>('input')!;
  expect(input).toBeTruthy();
  fireEvent.change(input, { target: { value: 'kept' } });
  await userEvent.click(document.querySelector<HTMLElement>('[data-pane-dock] [data-tab-panel-id="p1"]')!);
  await settle();
  await waitFor(() => { expect([mainEl.hidden, mainEl.hasAttribute('inert')]).toEqual([true, true]); });
  expect([mainEl.querySelector('input') === input, input.value]).toEqual([true, 'kept']);
});
