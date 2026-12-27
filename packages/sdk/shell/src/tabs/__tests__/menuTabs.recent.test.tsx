import { act, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { card, click, eachTabsApp, host, open, recent, settle, start, title } from './test-support';

/** «최근 본 화면» of a tab goes with the tab (#4381). */
eachTabsApp();

const seen = () => recent.screens.map(row => row.trail.map(step => step.value).join('/') || 'all');

it.each([
  ['the shown tab', async () => {}],
  ['a tab beside the shown one', async () => { await click(card('메뉴 b')); }],
])('closing %s and taking the close back opens it without what was seen in it', async (_, before) => {
  await start('/mars/b?v=1');
  await open('c');
  await act(async () => { host.setPage({ part: '1' }); });
  expect(seen()).toEqual(['1', 'all']);
  await before();
  await click(card('메뉴 c1').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
  expect(title()).toBe('메뉴 b');
  await click(screen.getByRole('button', { name: '실행 취소' }));
  await click(card('메뉴 c1'));
  await settle();
  expect([title(), seen()]).toEqual(['메뉴 c', ['1']]);
});
