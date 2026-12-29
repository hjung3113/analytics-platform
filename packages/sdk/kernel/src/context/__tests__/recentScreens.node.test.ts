import { expect, it } from 'vitest';
import { testSession } from '../../testing';
import { createRecentScreens, type RecentScreen } from '../recentScreens';

const screen = (id: string) => ({ id, conditions: '', page: [] }) as unknown as RecentScreen;
const session = testSession(['platform:view']);

it('takes no row from, and gives none to, another session or another place', () => {
  const store = createRecentScreens();
  const mine = { session, place: 'a' };
  store.own(mine);
  store.leave(mine, screen('1'));
  for (const other of [{ session: { ...session }, place: 'a' }, { session, place: 'b' }]) {
    store.leave(other, screen('2'));
    expect([store.read(other), store.read(mine).map(({ id }) => id)]).toEqual([[], ['1']]);
  }
});

it('holds the last ten', () => {
  const store = createRecentScreens();
  const mine = { session, place: 'a' };
  store.own(mine);
  for (let index = 0; index < 12; index += 1) store.leave(mine, screen(String(index)));
  expect(store.read(mine).map(({ id }) => id)).toEqual(['11', '10', '9', '8', '7', '6', '5', '4', '3', '2']);
});
