import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

const SPACE = 'Space';
type PressId = number | typeof SPACE;
/** Presses now down in the document. The value is null until the release, then the timer that ends the press. */
const presses = new Map<PressId, ReturnType<typeof setTimeout> | null>();
const readers = new Set<() => void>();
let watchers = 0;

const isSpace = (event: KeyboardEvent) => event.key === ' ' || event.code === SPACE;

function end(ids: Iterable<PressId>) {
  if (presses.size === 0) return;
  for (const id of [...ids]) {
    clearTimeout(presses.get(id) ?? undefined);
    presses.delete(id);
  }
  if (presses.size === 0) for (const read of [...readers]) read();
}

/** The browser sends the click in the task of the release, and React would draw between the two events: end the press in the next task. */
function release(id: PressId) {
  if (presses.get(id) === null) presses.set(id, setTimeout(() => end([id]), 0));
}

function start(id: PressId) {
  clearTimeout(presses.get(id) ?? undefined);
  presses.set(id, null);
}

const onPointerDown = (event: PointerEvent) => { if (event.button === 0) start(event.pointerId); };
// Also on a move or a click of the same pointer: a primary button that is no longer down was released where no `pointerup` could arrive.
const onPointer = (event: PointerEvent) => { if ((event.buttons & 1) === 0) release(event.pointerId); };
const onPointerCancel = (event: PointerEvent) => { end([event.pointerId]); };
const onKeyDown = (event: KeyboardEvent) => { if (isSpace(event) && !event.repeat) start(SPACE); };
const onKeyUp = (event: KeyboardEvent) => { if (isSpace(event)) release(SPACE); };
const abandon = () => end(presses.keys());
const onVisibility = () => { if (document.hidden) abandon(); };

function watchPresses() {
  watchers += 1;
  if (watchers === 1) {
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointer, true);
    document.addEventListener('pointerup', onPointer, true);
    document.addEventListener('click', onPointer, true);
    document.addEventListener('pointercancel', onPointerCancel, true);
    document.addEventListener('contextmenu', abandon, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('visibilitychange', onVisibility);
    // Not capturing: that would also hear a control inside the window lose focus.
    window.addEventListener('blur', abandon);
  }
  return () => {
    watchers -= 1;
    if (watchers > 0) return;
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointermove', onPointer, true);
    document.removeEventListener('pointerup', onPointer, true);
    document.removeEventListener('click', onPointer, true);
    document.removeEventListener('pointercancel', onPointerCancel, true);
    document.removeEventListener('contextmenu', abandon, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('blur', abandon);
    abandon();
  };
}

function subscribe(read: () => void) {
  readers.add(read);
  return () => { readers.delete(read); };
}

/**
 * The value to lay controls out with: `value` at once, except while a press that started before the change is still down. A browser sends
 * no click when the pressed control is detached or moves away before the release, so the old value stays until the click is out (#4611).
 * Pass only what moves controls; draw text, status and handlers from current state. A press costs no render. Every caller changes in one
 * commit, because they share one record of presses. A Space whose release was missed ends with window `blur` (Command with Space leaves the
 * window on macOS), a hidden document, a context menu, or the next Space press and release. `arriving`: the value can still change by itself; presses are watched only then.
 */
export function useAfterPress<T extends boolean | number>(value: T, arriving: boolean): T {
  const laidOut = useRef(value);
  const current = useSyncExternalStore(subscribe, () => presses.size > 0 ? laidOut.current : value, () => value);
  useLayoutEffect(() => { laidOut.current = current; }, [current]);
  const watching = arriving || current !== value;
  useLayoutEffect(() => watching ? watchPresses() : undefined, [watching]);
  return current;
}
