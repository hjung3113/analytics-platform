/** Temporary presentation switch for the WP-8 owner review. */
export function readWriteLookVariant(): 'a' | 'b' | null {
  const variant = new URLSearchParams(globalThis.location?.search).get('variant');
  return variant === 'a' || variant === 'b' ? variant : null;
}
