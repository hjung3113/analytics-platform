const resets = new WeakMap<HTMLElement, () => void>();

/** Lets the shell retire its scroll motion when Kernel resets the main scrollport at navigation. */
export function registerMainScrollReset(element: HTMLElement, reset: () => void): () => void {
  resets.set(element, reset);
  return () => {
    if (resets.get(element) === reset) resets.delete(element);
  };
}

export function scrollMain(): void {
  const main = document.getElementById('platform-main');
  if (!main) return;
  const reset = resets.get(main);
  if (reset) reset();
  else main.scrollTo({ top: 0 });
}
