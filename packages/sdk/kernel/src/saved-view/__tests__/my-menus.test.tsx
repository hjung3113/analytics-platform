import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useMyMenuPick } from '../my-menus';

// #3249 R4: a same-menu pick's focus ends at the first accepted address off its menu, even if the screen comes back before a deferred
// discard-dialog close runs; same-menu writes (including the pick's own URL write) keep it.
function setup() {
  const at = { menuId: 'home' };
  const generation = () => true;
  const { result } = renderHook(() => useMyMenuPick({
    isCurrentGeneration: generation, canOpen: () => true, usageNav: { current: { user: 'u1', via: null, seen: false, prev: null } },
    isOnMenu: menuId => at.menuId === menuId,
  }));
  const focusOrigin = vi.fn();
  const focusOriginAfterDialog = vi.fn();
  act(() => result.current.open({ menu: { id: 'home' }, viaAlias: false }, () => true, 'home', 'v1', '/home', { focusOrigin, focusOriginAfterDialog }));
  const pick = result.current.read()[0];
  if (!pick) throw new Error('no pick');
  // An accepted write at the latest address, as MainScreenProvider calls it.
  const write = (menuId: string) => act(() => { at.menuId = menuId; result.current.settle(undefined, false); });
  const traverse = (menuId: string) => act(() => { at.menuId = menuId; result.current.drop(); });
  return { pick, write, traverse, focusOrigin, focusOriginAfterDialog };
}

describe('useMyMenuPick focus lifetime (#3249)', () => {
  it('keeps focus through same-menu writes, including the pick\'s own', () => {
    const { pick, write, focusOrigin, focusOriginAfterDialog } = setup();
    write('home');
    pick.focusOrigin?.();
    pick.focusOriginAfterDialog?.();
    expect(focusOrigin).toHaveBeenCalledTimes(1);
    expect(focusOriginAfterDialog).toHaveBeenCalledTimes(1);
  });

  it.each(['write', 'traverse'] as const)('ends focus for good after a %s leaves the menu, even after returning', how => {
    const { pick, write, traverse, focusOrigin, focusOriginAfterDialog } = setup();
    const move = how === 'write' ? write : traverse;
    move('live');
    pick.focusOriginAfterDialog?.();
    move('home');
    pick.focusOrigin?.();
    pick.focusOriginAfterDialog?.();
    expect(focusOrigin).not.toHaveBeenCalled();
    expect(focusOriginAfterDialog).not.toHaveBeenCalled();
  });
});
