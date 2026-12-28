import { act } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MAX_CLOSED } from '../liveTabs';
import { cards, click, eachTabsApp, go, host, main, open, session, settle, start } from './test-support';

eachTabsApp();

const run = async (move: () => void) => { await act(async () => { move(); }); await settle(); };
const card = (id: string) => cards().find(one => one.dataset.sheetId === id)!;
const close = (id: string) => click(card(id).parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);

it('ends the records of a tab that left both lists under its own board, when the active tab of the list is shown again', async () => {
  await start('/mars/a');
  const home = main.tab;
  await open('b');
  const gone = main.tab, key = `platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'b', gone])}`;
  sessionStorage.setItem(key, 'view');
  await run(() => { host.navigate('/board'); });
  await click(card(home));
  await close(gone);
  const others = Array.from({ length: MAX_CLOSED }, (_, i) => `other-${i}`);
  for (const id of [...others, 'stays']) await run(() => { main.open(id, '/mars/c'); });
  await click(card(home));
  await go(() => { window.history.go(-MAX_CLOSED - 3); });
  expect([main.tab, host.platformScreen]).toEqual([gone, 'board']);
  for (const id of others) await close(id);
  // Its board is still the entry on screen, and Back leads to it.
  expect([cards().map(({ dataset }) => dataset.sheetId), sessionStorage.getItem(key)]).toEqual([[home, 'stays'], 'view']);
  await click(card(home));
  expect([main.tab, sessionStorage.getItem(key)]).toEqual([home, null]);
});
