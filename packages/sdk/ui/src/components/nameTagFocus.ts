const navigationKeys = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
const focusByDocument = new WeakMap<Document, { key: Event | undefined }>();

/** Remembers the navigation key that is moving the focus now, for as long as that key can still move it. */
export function trackNameTagFocus(doc: Document) {
  if (focusByDocument.has(doc)) return;
  const state: { key: Event | undefined } = { key: undefined };
  focusByDocument.set(doc, state);
  (doc.defaultView ?? doc).addEventListener('keydown', event => {
    state.key = navigationKeys.has((event as KeyboardEvent).key) ? event : undefined;
    // A key moves the focus at once, or in a timer its handler starts (Radix roving focus).
    // The second timer runs after that one, so focus that code moves later opens nothing.
    if (state.key) setTimeout(() => setTimeout(() => {
      if (state.key === event) state.key = undefined;
    }));
  }, true);
}

export function forgetNameTagNavigationKey(doc: Document) {
  const state = focusByDocument.get(doc);
  if (state) state.key = undefined;
}

export function shouldOpenNameTagOnFocus(element: HTMLElement) {
  return focusByDocument.get(element.ownerDocument)?.key !== undefined && element.matches(':focus-visible');
}
