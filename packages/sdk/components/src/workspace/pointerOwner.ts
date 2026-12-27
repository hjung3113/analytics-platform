// Capture ownership and active press tracking are per dock.
const owners = new WeakMap<HTMLElement, () => void>();
const pressed = new WeakMap<HTMLElement, Map<number, string>>();

export function canStartPointerPress(event: Pick<PointerEvent, 'button' | 'isPrimary'>, root?: HTMLElement) {
  return event.button === 0 && event.isPrimary !== false && (!root || !owners.has(root));
}

export function holdPointer(root: HTMLElement) {
  const release = () => {
    if (owners.get(root) === release) owners.delete(root);
  };
  owners.set(root, release);
  return release;
}

function pointerIdOf(event: Event): number {
  return 'pointerId' in event && typeof event.pointerId === 'number' ? event.pointerId : 0;
}

function pointerTypeOf(event: Event): string {
  return 'pointerType' in event && typeof event.pointerType === 'string' ? event.pointerType : '';
}

/** Tracks active pointer presses inside `root` (mouse, touch, pen) until release, cancel, window blur or unmount. */
export function trackPointerPress(root: HTMLElement): () => void {
  const win = root.ownerDocument.defaultView;
  if (!win) return () => {};
  const ElementCtor = win.Element ?? Element;
  const active = new Map<number, string>();
  pressed.set(root, active);
  const onDown = (event: Event) => {
    const target = event.target;
    if (!(target instanceof ElementCtor) || target.closest('[data-dock-layout]') !== root) return;
    const id = pointerIdOf(event);
    const type = pointerTypeOf(event);
    // A primary touch or pen press means every earlier contact of that kind has ended.
    if ((type === 'touch' || type === 'pen') && (!('isPrimary' in event) || event.isPrimary !== false)) {
      for (const [existingId, existingType] of active) {
        if (existingType === type) active.delete(existingId);
      }
    }
    active.set(id, type);
  };
  const onEnd = (event: Event) => {
    active.delete(pointerIdOf(event));
  };
  const clear = () => { active.clear(); };
  const onWindowBlur = (event: Event) => {
    if (event.target === win) clear();
  };
  root.addEventListener('pointerdown', onDown, true);
  win.addEventListener('pointerup', onEnd, true);
  win.addEventListener('pointercancel', onEnd, true);
  win.addEventListener('blur', onWindowBlur);
  return () => {
    root.removeEventListener('pointerdown', onDown, true);
    win.removeEventListener('pointerup', onEnd, true);
    win.removeEventListener('pointercancel', onEnd, true);
    win.removeEventListener('blur', onWindowBlur);
    clear();
    if (pressed.get(root) === active) pressed.delete(root);
  };
}

export function hasPressedPointer(root: HTMLElement | null): boolean {
  return root !== null && (owners.has(root) || (pressed.get(root)?.size ?? 0) > 0);
}
