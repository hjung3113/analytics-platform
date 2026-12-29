// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { holdKey, holdPointer } from '../heldHand';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const pointer = (type: string, buttons = 1, id = 7) =>
  Object.assign(new MouseEvent(type, { bubbles: true, buttons }), { pointerId: id }) as PointerEvent;
const key = (type: string, code = 'ArrowRight') => new KeyboardEvent(type, { bubbles: true, cancelable: true, key: code, code });

function surface() {
  const on = document.createElement('button');
  document.body.append(on);
  const capture = new Set<number>();
  Object.assign(on, {
    setPointerCapture: (id: number) => capture.add(id),
    hasPointerCapture: (id: number) => capture.has(id),
    releasePointerCapture: (id: number) => capture.delete(id),
  });
  const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener');
  const finish = vi.fn(() => ({
    installed: add.mock.calls.filter(([, , options]) => options === true),
    removed: [...remove.mock.calls],
    captured: capture.size,
  }));
  function released() {
    const { installed, removed, captured } = finish.mock.results[0]!.value!;
    expect(installed.length).toBeGreaterThan(0);
    expect(removed).toEqual(expect.arrayContaining(installed));
    expect(captured).toBe(0);
  }
  return { on, capture, finish, released };
}

it.each([
  'release', 'pointercancel', 'lostpointercapture', 'second button', 'page press', 'Escape', 'window blur', 'hidden', 'holder',
] as const)('releases pointer capture and listeners before reporting %s once', reason => {
  const { on, capture, finish, released } = surface();
  const move = vi.fn(), hand = holdPointer(on, pointer('pointerdown'), move, finish);
  expect(hand).toBeDefined();
  expect(capture.has(7)).toBe(true);
  expect(holdKey(on, key('keydown'), vi.fn(), vi.fn())).toBeUndefined();
  const up = pointer('pointerup', 0);
  on.dispatchEvent(pointer('pointerup', 0, 8));
  expect(finish).not.toHaveBeenCalled();
  switch (reason) {
    case 'release': on.dispatchEvent(up); break;
    case 'pointercancel':
    case 'lostpointercapture': on.dispatchEvent(pointer(reason)); break;
    case 'second button': on.dispatchEvent(pointer('pointermove', 5)); break;
    case 'page press': document.body.dispatchEvent(pointer('pointerdown', 1, 8)); break;
    case 'Escape': document.body.dispatchEvent(key('keydown', 'Escape')); break;
    case 'window blur': window.dispatchEvent(new Event('blur')); break;
    case 'hidden':
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      break;
    case 'holder': hand?.cancel(); break;
  }
  expect(finish).toHaveBeenCalledExactlyOnceWith(reason === 'release' ? up : undefined);
  released();
  hand?.cancel();
  on.dispatchEvent(pointer('pointermove'));
  on.dispatchEvent(pointer('pointerup', 0));
  expect(move).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledTimes(1);
});

it.each(['release', 'focus leaves', 'page press', 'Escape', 'window blur', 'hidden', 'holder'] as const)(
  'releases keyboard listeners before reporting %s once', reason => {
    const { on, finish, released } = surface();
    on.focus();
    const repeat = vi.fn(), hand = holdKey(on, key('keydown'), repeat, finish);
    expect(hand).toBeDefined();
    expect(holdPointer(on, pointer('pointerdown'), vi.fn(), vi.fn())).toBeUndefined();
    const up = key('keyup');
    window.dispatchEvent(key('keyup', 'ArrowLeft'));
    expect(finish).not.toHaveBeenCalled();
    switch (reason) {
      case 'release': window.dispatchEvent(up); break;
      case 'focus leaves': on.blur(); break;
      case 'page press': document.body.dispatchEvent(pointer('pointerdown')); break;
      case 'Escape': on.dispatchEvent(key('keydown', 'Escape')); break;
      case 'window blur': window.dispatchEvent(new Event('blur')); break;
      case 'hidden':
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        break;
      case 'holder': hand?.cancel(); break;
    }
    expect(finish).toHaveBeenCalledExactlyOnceWith(reason === 'release' ? up : undefined);
    released();
    hand?.cancel();
    on.dispatchEvent(key('keydown'));
    on.dispatchEvent(key('keyup'));
    expect(repeat).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledTimes(1);
  },
);
