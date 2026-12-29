import { expect, it, vi } from 'vitest';
import { deliverPanels, receiptOf } from '../panel-receipt';
import { createViewSlotStore, slotScreenKey } from '../table-slots';

it('collects the latest registration, applies to all, and never reapplies a consumed key on remount', () => {
  const screen = createViewSlotStore().screen('home');
  const first = vi.fn(); const second = vi.fn();
  const release = screen.register('tables', 'raw', { value: {}, apply: first });
  screen.register('tables', 'raw', { value: { groups: { basis: 'a', items: [] } }, apply: second });
  expect(screen.capture('tables')).toEqual({ raw: { groups: { basis: 'a', items: [] } } });
  screen.apply('v', { tables: { raw: {} } });
  expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
  release();
  screen.register('tables', 'raw', { value: {}, apply: first });
  expect(first).toHaveBeenCalledOnce();
  screen.apply('v', { tables: { raw: {} } });
  expect(first).toHaveBeenCalledTimes(2);
});
it('late mounts apply once, absent entries stay untouched, and selection changes retire the token', () => {
  const screen = createViewSlotStore().screen('home'); const apply = vi.fn();
  screen.apply('v', { tables: { raw: {} } });
  screen.register('tables', 'other', { value: {}, apply });
  expect(apply).not.toHaveBeenCalled();
  screen.register('tables', 'raw', { value: {}, apply });
  expect(apply).toHaveBeenCalledOnce();
  screen.select(null);
  screen.register('tables', 'late', { value: {}, apply });
  expect(apply).toHaveBeenCalledOnce();
});
it('restore and a default apply of the same view reach each slot once in either order; a pick reapplies', () => {
  for (const order of ['restore-first', 'default-first'] as const) {
    const screen = createViewSlotStore().screen('home'); const panels = vi.fn(); const tables = vi.fn();
    screen.register('panels', 'panels', { value: null, apply: panels });
    screen.register('tables', 'raw', { value: {}, apply: tables });
    const reentry = () => screen.restore('v', { panels: { panels: 'saved' } });
    const viaDefault = () => screen.restore('v', { tables: { raw: {} }, panels: { panels: 'saved' } });
    if (order === 'restore-first') { reentry(); viaDefault(); } else { viaDefault(); reentry(); }
    expect(panels).toHaveBeenCalledExactlyOnceWith('saved', 'v');
    expect(tables).toHaveBeenCalledOnce();
    screen.apply('v', { tables: { raw: {} }, panels: { panels: 'saved' } });
    expect(panels).toHaveBeenCalledTimes(2);
  }
});
it.each([
  ['the first was edited and the second is untouched', { ready: false, edit: {} }, { ready: false }, 'first'],
  ['both were edited', { ready: false, edit: {} }, { ready: false, edit: {} }, 'second'],
  ['the first is ready and the second still loads', { ready: true }, { ready: false }, 'first'],
  ['neither has a value', { ready: false }, { ready: false }, undefined],
])('captures the last registration that has a value: %s (#4592)', (_, first, second, stored) => {
  const screen = createViewSlotStore().screen('home'); const apply = vi.fn();
  screen.register('tables', 'raw', { value: 'first', apply, ...first });
  screen.register('tables', 'raw', { value: 'second', apply, ...second });
  expect(screen.capture('tables')).toEqual(stored === undefined ? {} : { raw: stored });
});

it('settles a handed callback when the screen replaces its lifetime even if its registered value differs (#4523)', () => {
  const screen = createViewSlotStore().screen('home');
  let value: unknown = null;
  let lifetime: object = {};
  const handed = vi.fn();
  screen.register('panels', 'panels', {
    get value() { return value; },
    get lifetime() { return lifetime; },
    apply: () => { value = { version: 1, instances: [] }; lifetime = {}; },
  });
  screen.apply('v', { panels: { panels: { version: 1, instances: [{ id: 'a' }] } } }, handed);
  screen.changed();
  expect(handed).toHaveBeenCalledExactlyOnceWith('applied');
});

it('takeSave returns null only when no registration matches, and false when a matching slot lacks a receiver (#4523)', () => {
  const screen = createViewSlotStore().screen('home');
  const lifetime = {};
  const answer = { lifetime, viewId: 'v', stored: null, opens: false };
  // No matching registration -> null
  expect(screen.takeSave('panels', 'panels', answer)).toBeNull();
  // Matching registration without takeSave -> false (must not fall back to kept work)
  screen.register('panels', 'panels', { value: null, lifetime, apply: () => {} });
  expect(screen.takeSave('panels', 'panels', answer)).toBe(false);
  const work = vi.fn(() => true);
  const receipt = receiptOf({ source: 'screen', graph: null, read: { value: null, lifetime, isCurrent: () => true } })!;
  expect(deliverPanels(receipt, { viewId: 'v', opens: false }, { slots: screen, work, unmovedHost: () => true })).toBe(false);
  expect(work).not.toHaveBeenCalled();
});
it('drops the slots of a tab that nothing opens again, unless a table, a panel or a reader is still on them', () => {
  const store = createViewSlotStore();
  const place = (tab: string, field?: string) => store.screen(slotScreenKey('plain', 'S1', tab, field));
  const home = place(''), open = place('b'), gone = place('c'), panels = place('c', 'panels'), drawn = place('d'), read = place('e');
  const leave = drawn.register('tables', 'raw', { value: {}, apply: vi.fn() });
  const stop = read.subscribe(vi.fn());
  store.dropTabs(tab => tab !== '' && tab !== 'b');
  expect([place('') === home, place('b') === open, place('c') === gone, place('c', 'panels') === panels, place('d') === drawn, place('e') === read])
    .toEqual([true, true, false, false, true, true]);
  leave(); stop();
  store.dropTabs(tab => tab !== 'b');
  expect([place('') === home, place('b') === open, place('d') === drawn, place('e') === read]).toEqual([false, true, false, false]);
});
