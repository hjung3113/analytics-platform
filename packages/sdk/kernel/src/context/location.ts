import { isAppRelativePath, isWellFormedText } from '@ap/contracts';

/** Browser boundary. All inputs and non-null reads are base-free app-relative URLs. */
export type PlatformLocation = {
  /** null means the browser pathname is outside this deployment. */
  read: () => string | null;
  /** Browser fragment, including '#', read separately from the app-relative URL. */
  readFragment?: () => string;
  /** `state` is the new entry's `history.state`; absent = null, as before hidden page keys (ADR-0105). `keepFragment`: the new entry shows the same arrival, so it keeps the address-bar `#fragment`. */
  push: (url: string, state?: unknown, options?: { keepFragment?: boolean }) => void;
  /** `keepFragment`: a kernel rewrite of the same arrival (alias redirect, default materialization) keeps the address-bar `#fragment`; the write stays one history call. `state`: as for `push`. */
  replace: (url: string, options?: { keepFragment?: boolean; state?: unknown }) => void;
  /** The current entry's `history.state`. A boundary without it carries no hidden page keys. */
  readState?: () => unknown;
  /** Moves through the session history by `delta` entries (`history.go`). A boundary without it cannot compensate a blocked Back/Forward, so the navigation guard lets that traversal through (ADR-0115). */
  go?: (delta: number) => void;
  href: (url: string) => string;
  absoluteUrl: (url: string) => string;
};

/** Default boundary preserves the existing pathname/search and history writes byte for byte. */
export function createBrowserLocation(): PlatformLocation {
  return {
    read: () => window.location.pathname + window.location.search,
    readFragment: () => window.location.hash,
    push: (url, state, options) => window.history.pushState(state ?? null, '', options?.keepFragment ? url + window.location.hash : url),
    replace: (url, options) => window.history.replaceState(options?.state ?? null, '', options?.keepFragment ? url + window.location.hash : url),
    readState: () => window.history.state,
    go: delta => window.history.go(delta),
    href: url => url,
    absoluteUrl: url => window.location.origin + url,
  };
}

/** A deployment prefix belongs only to the browser boundary, never to Registry or stored URLs. */
export function createBasePathLocation(basePath: string): PlatformLocation {
  if (basePath === '/') return createBrowserLocation();
  if (!basePath.startsWith('/') || basePath.startsWith('//') || /[?#\\]/.test(basePath)
    || basePath.includes('//') || /[\u0000-\u0020\u007F]/.test(basePath)
    || basePath.split('/').some(isDotSegment)) {
    throw new Error('basePath must be an absolute deployment pathname');
  }
  const normalized = new URL(basePath, 'http://app.invalid').pathname;
  const base = normalized.endsWith('/') ? normalized : normalized + '/';
  // App-relative URLs resolve at a virtual app root so raw or encoded dot segments can never leave the base.
  const href = (url: string) => {
    const resolved = new URL(url, 'http://app.invalid');
    return base.slice(0, -1) + resolved.pathname + resolved.search;
  };
  return {
    read: () => window.location.pathname.startsWith(base)
      ? '/' + window.location.pathname.slice(base.length) + window.location.search
      : null,
    readFragment: () => window.location.hash,
    push: (url, state, options) => window.history.pushState(state ?? null, '', href(url) + (options?.keepFragment ? window.location.hash : '')),
    replace: (url, options) => window.history.replaceState(options?.state ?? null, '', href(url) + (options?.keepFragment ? window.location.hash : '')),
    readState: () => window.history.state,
    go: delta => window.history.go(delta),
    href,
    absoluteUrl: url => window.location.origin + href(url),
  };
}

/**
 * Raw or percent-encoded '.'/'..' segments (`%2e`, `%2E`, `.%2e`), after one decode: folding them would move a URL
 * boundary. An invalid percent escape counts as a dot segment (fail-closed): this is a security boundary, and a
 * segment that cannot be decoded cannot be shown to stay put.
 */
export function isDotSegment(segment: string): boolean {
  let decoded: string;
  try { decoded = decodeURIComponent(segment); } catch { return true; }
  return decoded === '.' || decoded === '..';
}

/**
 * Kernel-internal check of a destination the Kernel writes into the address (`commit`, pane `go`): the open-redirect guard covers the PATH only.
 * The query is codec-encoded (`#`, `\`, `//` in a value arrive percent-encoded), so it is not a redirect risk; a `returnTo` value is checked
 * where it is read (`safeReturnTo`). A raw `#` or control character anywhere is still refused: the codec never writes one (#1875).
 */
export function isAppPath(href: string): boolean {
  if (/[#\u0000-\u001F\u007F]/.test(href)) return false;
  const [path = ''] = href.split('?');
  if (!path.startsWith('/') || path.includes('//') || path.includes('\\')) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return false; }
  return !decoded.startsWith('//') && !decoded.startsWith('/\\');
}

/** Any path segment of `pathname` is a dot segment, by the {@link isDotSegment} rule. */
export function hasDotSegment(pathname: string): boolean {
  return pathname.split('/').some(isDotSegment);
}

/** Validates a stored app address without applying pathname rules to encoded query values. */
export function storedAppAddress(href: string): { pathname: string; search: string } | null {
  if (/[#\\\u0000-\u001F\u007F]/.test(href) || !isWellFormedText(href)) return null;
  // A malformed escape would otherwise be repaired by URLSearchParams.
  try { decodeURIComponent(href); } catch { return null; }
  const q = href.indexOf('?');
  const pathname = q === -1 ? href : href.slice(0, q);
  if (!isAppRelativePath(pathname) || hasDotSegment(pathname)) return null;
  return { pathname, search: q === -1 ? '' : href.slice(q) };
}
