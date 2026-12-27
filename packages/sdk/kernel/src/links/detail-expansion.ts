/** Host presentation state; never a menu page key or part of an analysis address (ADR-0126). */
export const DETAIL_EXPAND_KEY = 'expand';
/** The settings window over the shown screen (ADR-0191). Its presence opens the window; the value may name a page. */
export const PERSONAL_SETTINGS_KEY = 'personal-settings';
/** Every key that says how a screen is presented and not what it shows. */
export const PRESENTATION_KEYS = [DETAIL_EXPAND_KEY, PERSONAL_SETTINGS_KEY] as const;

/** Remove only the platform's presentation keys, preserving the encoding/order of every other pair. */
export function stripDetailExpansion(url: string, keys: readonly string[] = PRESENTATION_KEYS): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const hash = url.indexOf('#', q);
  const kept = url.slice(q + 1, hash === -1 ? undefined : hash).split('&').filter(part => {
    const [raw = ''] = part.split('=');
    try { return !keys.includes(decodeURIComponent(raw.replace(/\+/g, ' '))); } catch { return true; }
  });
  return url.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + (hash === -1 ? '' : url.slice(hash));
}
/** Each key's writer keeps the other one. */
function withPresentationKey(url: string, key: string, on: boolean): string {
  const clean = stripDetailExpansion(url, [key]);
  if (!on) return clean;
  const hash = clean.indexOf('#');
  const address = hash === -1 ? clean : clean.slice(0, hash);
  return address + (address.includes('?') ? '&' : '?') + key + '=1' + (hash === -1 ? '' : clean.slice(hash));
}
export const withDetailExpansion = (url: string, expanded: boolean): string => withPresentationKey(url, DETAIL_EXPAND_KEY, expanded);
export const withPersonalSettings = (url: string, open: boolean): string => withPresentationKey(url, PERSONAL_SETTINGS_KEY, open);
/** An address, or a query on its own, on its way into a pane: a board pane or the side screen has no settings window (ADR-0191), so it never holds the key. Every other byte stays. */
export const enterPane = (url: string): string => stripDetailExpansion(url, [PERSONAL_SETTINGS_KEY]);
/** Most addresses hold neither the key nor an escape that could spell it, and are not parsed. */
export const hasPersonalSettings = (url: string): boolean => (url.includes(PERSONAL_SETTINGS_KEY) || url.includes('%'))
  && stripDetailExpansion(url, [PERSONAL_SETTINGS_KEY]) !== url;
