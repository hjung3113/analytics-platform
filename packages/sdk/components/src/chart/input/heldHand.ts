type Finish<E> = (commit?: E) => void;
export type HeldHand = { cancel: () => void };

const hands = new WeakMap<Window, HeldHand>();
const spentPresses = new WeakSet<PointerEvent>();

export function canHold(on: HTMLElement, press: PointerEvent | KeyboardEvent) {
  const window = on.ownerDocument.defaultView;
  return Boolean(window && !hands.has(window) && (!('pointerId' in press) || !spentPresses.has(press)));
}

function takeHand(on: HTMLElement, press: PointerEvent | KeyboardEvent, finish: Finish<PointerEvent | KeyboardEvent>,
  move?: (event: PointerEvent) => void, repeat?: (event: KeyboardEvent) => void, takesEscape = true): HeldHand | undefined {
  const document = on.ownerDocument, window = document.defaultView;
  const pointer = 'pointerId' in press ? press : undefined;
  const key = 'code' in press ? press : undefined;
  if (!window || !canHold(on, press)) return;

  const hand = { cancel: () => end() };
  function end(commit?: PointerEvent | KeyboardEvent) {
    if (!window || hands.get(window) !== hand) return;
    hands.delete(window);
    for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true);
    if (pointer && on.hasPointerCapture?.(pointer.pointerId)) on.releasePointerCapture(pointer.pointerId);
    finish(commit);
  }
  function secondPress(event: PointerEvent) {
    if (event.pointerId !== pointer?.pointerId) spentPresses.add(event);
    end();
  }
  function keyDown(event: KeyboardEvent) {
    if (takesEscape && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      end();
    } else if (key && event.code === key.code && event.target === on && !event.defaultPrevented) {
      repeat?.(event);
    }
  }
  function pointerMove(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.pointerId) return;
    if (event.buttons & ~pointer.buttons) end();
    else move?.(event);
  }
  function pointerUp(event: PointerEvent) {
    if (event.pointerId === pointer?.pointerId) end(event);
  }
  function pointerCancel(event: PointerEvent) {
    if (event.pointerId === pointer?.pointerId) end();
  }
  function keyUp(event: KeyboardEvent) {
    if (key && event.code === key.code) end(event);
  }
  function blur(event: FocusEvent) {
    if (event.target === window || (key && event.target === on)) end();
  }
  function visibility() { if (document.hidden) end(); }

  const listeners = [
    ['pointerdown', secondPress], ['blur', blur], ['visibilitychange', visibility],
    ...(takesEscape || key ? [['keydown', keyDown]] as const : []),
    ...(pointer ? [['pointermove', pointerMove], ['pointerup', pointerUp], ['pointercancel', pointerCancel],
      ['lostpointercapture', pointerCancel]] as const : [['keyup', keyUp]] as const),
  ] as const;
  hands.set(window, hand);
  for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true);
  if (pointer) on.setPointerCapture?.(pointer.pointerId);
  return hand;
}

export function holdPointer(on: HTMLElement, press: PointerEvent, move: (event: PointerEvent) => void, finish: Finish<PointerEvent>,
  { escape = true }: { escape?: boolean } = {}) {
  return takeHand(on, press, event => finish(event as PointerEvent | undefined), move, undefined, escape);
}

export function holdKey(on: HTMLElement, press: KeyboardEvent, repeat: (event: KeyboardEvent) => void, finish: Finish<KeyboardEvent>,
  { escape = true }: { escape?: boolean } = {}) {
  if (press.repeat) return;
  return takeHand(on, press, event => finish(event as KeyboardEvent | undefined), undefined, repeat, escape);
}
