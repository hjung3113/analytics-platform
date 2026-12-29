/**
 * Whether nobody holds the keyboard focus, so code that gives focus back may take it. Ask this in place of comparing
 * `document.activeElement` with the body: it is the one definition, and lint refuses the direct comparison.
 */
export function isFocusUnclaimed(doc: Document = document): boolean {
  return doc.activeElement === null || doc.activeElement === doc.body;
}
