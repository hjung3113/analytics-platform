import { expect, it, vi } from 'vitest';
import { createViewSlotStore } from '../table-slots';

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
it.each(['registered before', 'registered after'] as const)('a slot that brought its values back with its tab is told the view on re-entry and keeps them and its edit; a pick opens the view: %s (#4523)', order => {
  const screen = createViewSlotStore().screen('home');
  const apply = vi.fn(), bound = vi.fn(), kept = vi.fn(), edit = {};
  const register = () => screen.register('panels', 'panels', { value: 'mine', edit, unsaved: 'costly', resumed: true, apply, onViewIdChange: bound });
  if (order === 'registered before') register();
  screen.restore('v', { panels: { panels: 'saved' } }, kept);
  if (order === 'registered after') register();
  screen.restore('v', { tables: {}, panels: { panels: 'saved' } });
  expect([apply.mock.calls, bound.mock.calls, kept.mock.calls.length, screen.unsaved('panels')]).toEqual([[], [['v']], 1, 'costly']);
  screen.apply('v', { panels: { panels: 'saved' } });
  expect([apply.mock.calls, screen.unsaved('panels')]).toEqual([[['saved', 'v']], null]);
});
it.each([['starts new', null, false], ['brought back what the view holds by now', 'saved', true]])('a slot that %s takes the view on re-entry (#4523)', (_slot, value, resumed) => {
  const screen = createViewSlotStore().screen('home'); const apply = vi.fn(), bound = vi.fn(), kept = vi.fn();
  screen.register('panels', 'panels', { value, edit: {}, unsaved: 'costly', resumed, apply, onViewIdChange: bound });
  screen.restore('v', { panels: { panels: 'saved' } }, kept);
  expect([apply.mock.calls, bound.mock.calls, kept.mock.calls, screen.unsaved('panels')]).toEqual([[['saved', 'v']], [], [], null]);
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

// A save that lands after its screen was left credits the arrangement it took, or nothing (#4523).
const ARRANGEMENT = {}, TAKEN = ['one'];
it.each<[string, shown: { lifetime: object; heldBy: string | null } | null, left: object, selected: string | null, told: unknown[][]]>([
  ['the tab is hidden', null, ARRANGEMENT, 'view', [['view', TAKEN, false]]],
  ['the tab is hidden, with another view selected', null, ARRANGEMENT, 'other', [['view', TAKEN, false], ['other']]],
  ['the tab is hidden, and its arrangement was replaced before', null, {}, 'view', []],
  ['the tab shows the same arrangement again', { lifetime: ARRANGEMENT, heldBy: 'view' }, ARRANGEMENT, 'view', [['view', TAKEN, false]]],
  ['the tab shows another arrangement', { lifetime: {}, heldBy: 'view' }, ARRANGEMENT, 'view', []],
  ['another view holds the arrangement by now', { lifetime: ARRANGEMENT, heldBy: 'other' }, ARRANGEMENT, 'view', []],
])('credit of a late save: %s', (_name, shown, left, selected, told) => {
  const slots = createViewSlotStore().screen('main'), heard: unknown[][] = [];
  const slot = { value: TAKEN, heldBy: 'view', lifetime: ARRANGEMENT, apply: () => {}, onViewIdChange: (...args: unknown[]) => { heard.push(args); } };
  const leave = slots.register('panels', 'panels', slot);
  const capture = slots.captureSlot<string[]>('panels', 'panels');
  leave();
  slot.lifetime = left;
  if (shown) slots.register('panels', 'panels', { ...slot, ...shown });
  expect([capture.credit('view', capture.value, selected), heard]).toEqual([told.length > 0, told]);
});

it.each<[string, lifetime: object | undefined, credited: boolean | null, told: unknown[][]]>([
  ['a registration whose tab keeps it no more took nothing', ARRANGEMENT, false, [['view', TAKEN, false]]],
  ['a screen that names no arrangement has nothing to credit', undefined, null, []],
])('credit of a late save: %s', (_name, lifetime, credited, told) => {
  const slots = createViewSlotStore().screen('main'), heard: unknown[][] = [];
  const leave = slots.register('panels', 'panels', { value: TAKEN, heldBy: 'view', ...(lifetime && { lifetime }), apply: () => {}, onViewIdChange: (...args: unknown[]) => { heard.push(args); return false; } });
  const capture = slots.captureSlot<string[]>('panels', 'panels');
  leave();
  expect([capture.credit('view', capture.value, 'other'), heard]).toEqual([credited, told]);
});
