import { incompleteMetricPair, isAppRelativePath, isWellFormedText, parseQuery, RETURN_TO_KEY, type ParsedQuery, type SpaceId } from '@ap/contracts';
import { hasDotSegment } from '../context/location';
import { stripDetailExpansion } from '../links/detail-expansion';
import { isImplementedMenu, withPagePreset, type Registry } from '../registry/registry';
import { sameParams } from './preferences';
import type { LinkOptions } from './types';

type StoredResumeDeps = {
  registry: Registry;
  canOpen: (menuId: string) => boolean;
  resolveEntryLink: (menuId: string, options?: LinkOptions) => { href: string };
};

type StoredResumeTarget = { spaceId: SpaceId } | { menuId: string };

/**
 * Rebuilds a stored menu address (space last-screen resume or a recent visit) with the current screen's global Context
 * and only the destination menu's own non-carry-set page state (06 §6.4, §9.1, #3504).
 * Stored globals, undeclared keys, carry-set keys, `returnTo` and `expand` are never restored.
 */
export function resolveStoredResume(
  stored: unknown,
  { registry, canOpen, resolveEntryLink }: StoredResumeDeps,
  target: StoredResumeTarget,
): { menuId: string; href: string } | null {
  // Raw-character checks cover the whole href; the path rules cover the path only, so an encoded `#`, `//` or `\` in a query value still resumes (#3286).
  if (typeof stored !== 'string' || /[#\\\u0000-\u001F\u007F]/.test(stored)) return null;
  // A lone surrogate, literal or percent-encoded, anywhere in the href: the query parser would turn a page value into U+FFFD and the path encoder would throw.
  if (!isWellFormedText(stored)) return null;
  try { decodeURIComponent(stored); } catch { return null; }
  const isRecent = 'menuId' in target;
  const clean = isRecent ? stripDetailExpansion(stored) : stored;
  const q = clean.indexOf('?');
  const path = q === -1 ? clean : clean.slice(0, q);
  if (!isAppRelativePath(path)) return null;
  const search = q === -1 ? '' : clean.slice(q);
  // A stored `..` (including `%2e%2e`) matches a param route, then the browser normalizes it to a different path.
  if (hasDotSegment(path)) return null;
  const matched = registry.matchRoute(path);
  if (!matched) return null;
  if (isRecent ? matched.menu.id !== target.menuId : registry.spaceOf(matched.menu)?.id !== target.spaceId) return null;
  if (!canOpen(matched.menu.id)) return null;
  // The rule that writes no visit and no space-last for a menu without a screen (#1944) holds when an older stored value is read (#3689).
  if (!isImplementedMenu(matched.menu)) return null;
  let parsed: ParsedQuery;
  try {
    // Recent follows Registry alias redirects. Space resume parses the query as read by readSpaceLast.
    const resumeSearch = isRecent ? withPagePreset(search, matched.aliasPage) : search;
    parsed = parseQuery(resumeSearch, matched.menu.pageKeys, { repeated: matched.menu.repeatedPageKeys });
  } catch { return null; }
  if (incompleteMetricPair(matched.menu, parsed.global.metricId, parsed.global.metricVersion)) return null;
  // Every pair of a repeated key stays, in order (a record would keep only the last).
  const page = Object.create(null) as Record<string, string | string[]>;
  // Entries start clean (06 §22): the stored screen's own page state comes back, `returnTo` and carry-set keys do not.
  const carried = registry.carrySetOf(matched.menu)?.pageKeys ?? [];
  for (const [key, value] of parsed.page) {
    if (key === RETURN_TO_KEY || carried.includes(key)) continue;
    const seen = page[key];
    if (seen === undefined) {
      page[key] = matched.menu.repeatedPageKeys?.includes(key) ? [value] : value;
    } else {
      const prior = Array.isArray(seen) ? seen : [seen];
      page[key] = [...prior, value];
    }
  }
  const href = resolveEntryLink(matched.menu.id, { params: matched.params, page }).href;
  let normalized: string;
  try { normalized = new URL(href, 'http://x').pathname; } catch { return null; }
  const again = registry.matchRoute(normalized);
  if (!again || again.menu.id !== matched.menu.id || !sameParams(again.params, matched.params)) return null;
  return { menuId: matched.menu.id, href };
}
