const returns = new WeakMap<Document, number>();

function startReturn(doc: Document) {
  returns.set(doc, (returns.get(doc) ?? 0) + 1);
  return () => {
    const remaining = (returns.get(doc) ?? 1) - 1;
    if (remaining) returns.set(doc, remaining);
    else returns.delete(doc);
  };
}

/** Mark focus restored by a closing overlay, including a custom return destination. */
export function withOverlayFocusReturn<T>(doc: Document, run: () => T): T {
  const end = startReturn(doc);
  try { return run(); } finally { end(); }
}

export function markCloseAutofocus(doc: Document) {
  // Radix runs the consumer callback, then its trigger/fallback focus, in the same turn.
  queueMicrotask(startReturn(doc));
}

export const isOverlayFocusReturn = (doc: Document) => returns.has(doc);
