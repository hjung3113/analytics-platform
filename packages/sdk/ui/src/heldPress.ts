/**
 * The repeats of a held Enter or Space press nothing until the key is pressed anew. Call it as code moves the focus to a control that a
 * key still held would press.
 */
export function ignoreHeldPress(doc: Document) {
  const view = doc.defaultView;
  const ignoreRepeats = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); }
    else view?.removeEventListener('keydown', ignoreRepeats, true);
  };
  view?.addEventListener('keydown', ignoreRepeats, true);
}
