// Capture ownership is per dock, including while a press is waiting for its drag threshold.
const owners = new WeakMap<HTMLElement, () => void>();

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
