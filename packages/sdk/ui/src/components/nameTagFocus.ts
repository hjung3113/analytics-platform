const navigationKeys = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
const focusByDocument = new WeakMap<Document, { moving: boolean }>();

export function trackNameTagFocus(doc: Document) {
  if (focusByDocument.has(doc)) return;
  const state = { moving: false };
  focusByDocument.set(doc, state);
  (doc.defaultView ?? doc).addEventListener('keydown', event => {
    state.moving = navigationKeys.has((event as KeyboardEvent).key);
  }, true);
  // React's onFocus reads the intent before the focus move reaches the document.
  doc.addEventListener('focusin', () => { state.moving = false; });
}

export function shouldOpenNameTagOnFocus(element: HTMLElement) {
  return focusByDocument.get(element.ownerDocument)?.moving === true && element.matches(':focus-visible');
}
