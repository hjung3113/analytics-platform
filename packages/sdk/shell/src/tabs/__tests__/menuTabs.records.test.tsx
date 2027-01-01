import { act, cleanup, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { newSheet, type TabLayoutDoc } from '../layout/model';
import { MAX_CLOSED } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests } from '../liveTabsSession';
import { cards, click, eachTabsApp, go, host, main, mount, open, session, settle, start } from './test-support';

eachTabsApp();

const run = async (move: () => void) => { await act(async () => { move(); }); await settle(); };
const card = (id: string) => cards().find(one => one.dataset.sheetId === id)!;
/** Reloads the window with these tabs open too. Opening each of them by hand would draw the whole shell once more for every one. */
const reloadWith = async (ids: readonly string[]) => {
  cleanup();
  resetLiveTabsForTests();
  const key = liveTabsKey(`${window.location.origin}/ ${session.user.id}`);
  const list = JSON.parse(sessionStorage.getItem(key)!) as { board: TabLayoutDoc };
  const sheets = ids.map(id => { const sheet = newSheet('', new Set()); return { ...sheet, id, panes: [{ ...sheet.panes[0]!, screen: { menuId: 'c', params: {}, query: '?v=1' } }] }; });
  sessionStorage.setItem(key, JSON.stringify({ ...list, board: { ...list.board, sheets: [...list.board.sheets, ...sheets] } }));
  mount();
  await settle();
  await waitFor(() => { expect(cards()).toHaveLength(list.board.sheets.length + ids.length); });
};
const close = (id: string) => click(card(id).parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);

it('ends the records of a tab that left both lists while a menu-less address is shown', async () => {
  await start('/mars/a');
  const home = main.tab;
  await open('b');
  const gone = main.tab, key = `platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'b', gone])}`;
  sessionStorage.setItem(key, 'view');
  await run(() => { host.navigate('/nowhere'); });
  const others = Array.from({ length: MAX_CLOSED }, (_, i) => `other-${i}`);
  await reloadWith([...others, 'stays']);
  await click(card(home));
  await close(gone);
  await go(() => { window.history.back(); });
  expect([main.tab, host.route]).toEqual([gone, null]);
  await close(others[0]!);
  expect(sessionStorage.getItem(key)).toBe('view');
  for (const id of others.slice(1)) await close(id);
  expect([cards().map(({ dataset }) => dataset.sheetId), sessionStorage.getItem(key)]).toEqual([[home, 'stays'], null]);
  await go(() => { window.history.back(); });
  expect([main.tab, cards().map(({ dataset }) => dataset.sheetId).includes(gone), sessionStorage.getItem(key)]).toEqual([gone, true, null]);
});
