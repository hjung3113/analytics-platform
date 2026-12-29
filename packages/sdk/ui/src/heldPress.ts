/**
 * Code gave the focus to `control`, and the key that pressed it before can still be held: its repeats press nothing there. Each of Enter
 * and Space counts again once it is released or pressed anew; both do once the focus leaves the control.
 */
export function ignoreHeldPress(control: HTMLElement) {
  const view = control.ownerDocument.defaultView;
  if (!view) return;
  const held = new Set(['Enter', ' ']);
  const stop = () => {
    view.removeEventListener('keydown', onKeyDown, true);
    view.removeEventListener('keyup', onKeyUp, true);
    control.removeEventListener('blur', stop);
  };
  const release = (key: string) => { if (held.delete(key) && !held.size) stop(); };
  function onKeyDown(event: KeyboardEvent) {
    // A control that was removed sends no blur.
    if (event.target !== control) { stop(); return; }
    if (!event.repeat) release(event.key);
    else if (held.has(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }
  function onKeyUp(event: KeyboardEvent) { release(event.key); }
  view.addEventListener('keydown', onKeyDown, true);
  view.addEventListener('keyup', onKeyUp, true);
  control.addEventListener('blur', stop);
}
