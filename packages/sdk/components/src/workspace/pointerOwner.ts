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

/** Track presses that originate in this dock, including controls that never start a drag. */
export function trackPointerPress(root: HTMLElement, onPress: () => void, onRelease: () => void): () => void {
  const win = root.ownerDocument.defaultView;
  if (!win) return () => {};
  const ElementCtor = win.Element ?? Element;
  const active = new Map<number, string>();
  pressed.set(root, active);
  const onDown = (event: PointerEvent) => {
    const target = event.target;
    const type = event.pointerType ?? '';
    const held = active.size;
    if (event.isPrimary !== false) {
      for (const [existingId, existingType] of active) {
        if (existingType === type) active.delete(existingId);
      }
    }
    if (target instanceof ElementCtor && target.closest('[data-dock-layout]') === root) {
      active.set(event.pointerId ?? 0, type);
      onPress();
    } else if (held && !active.size) onRelease();
  };
  const onEnd = (event: PointerEvent) => {
    if (active.delete(event.pointerId ?? 0) && !active.size) onRelease();
  };
  const onMove = (event: PointerEvent) => {
    if (event.buttons === 0) onEnd(event);
  };
  const onWindowBlur = (event: Event) => {
    if (event.target !== win || !active.size) return;
    active.clear();
    onRelease();
  };
  win.addEventListener('pointerdown', onDown, true);
  win.addEventListener('pointerup', onEnd, true);
  win.addEventListener('pointercancel', onEnd, true);
  win.addEventListener('pointermove', onMove, true);
  win.addEventListener('blur', onWindowBlur);
  return () => {
    win.removeEventListener('pointerdown', onDown, true);
    win.removeEventListener('pointerup', onEnd, true);
    win.removeEventListener('pointercancel', onEnd, true);
    win.removeEventListener('pointermove', onMove, true);
    win.removeEventListener('blur', onWindowBlur);
    if (pressed.get(root) === active) pressed.delete(root);
  };
}

export function hasPressedPointer(root: HTMLElement | null): boolean {
  return root !== null && (pressed.get(root)?.size ?? 0) > 0;
}
