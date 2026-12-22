import { isVocTabAllowedForView } from './list-query.js';

// #868: one key table for VOC saved views — the /vocs route-search key and the
// stored filter key for every translatable pair. Both directions iterate this
// table, so a new saved-view key is a single edit here instead of two
// hand-written mappings (#849 had to keep them in sync by hand).

export const VOC_SAVED_VIEW_KEYS = [
  { search: 'managedSystem', filter: 'managed_system_id' },
  { search: 'tab', filter: 'tab' },
  { search: 'sort', filter: 'sort' },
  { search: 'q', filter: 'q' },
  { search: 'filter.severity', filter: 'filter.severity' },
  { search: 'filter.reporterStatus', filter: 'filter.reporter_facing_status' },
  { search: 'filter.owner', filter: 'filter.owner' },
  { search: 'filter.analytics_area', filter: 'filter.analytics_area' },
] as const;

/** The platform menu each stored `view` opens, and the page key of every route-search key that menu reads. The bridge
 * builds its routes from this table and the server reads it to convert stored rows, so neither keeps a copy. */
export const VOC_VIEW_MENUS = {
  inbox: {
    menuId: 'inbox',
    keys: {
      selected: 'focus', q: 'q', tab: 'tab', sort: 'sort', 'filter.severity': 'severity', 'filter.reporterStatus': 'reporterStatus',
      'filter.owner': 'owner', 'filter.analytics_area': 'area', managedSystem: 'managedSystem',
    },
  },
  triage: {
    menuId: 'triage',
    keys: { selected: 'focus', tab: 'tab', managedSystem: 'managedSystem', 'filter.analytics_area': 'area' },
  },
  my: { menuId: 'voc', keys: {} },
} as const;

/** /vocs route search → stored saved-view filter. `defaultView` comes from the
 * route layer (`VOC_DEFAULT_VIEW`) so this module does not import `routes/`. */
export function vocSearchToSavedViewFilter(
  search: Record<string, unknown>,
  defaultView: string,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  const view = search.view;
  filter.view = typeof view === 'string' && view !== '' ? view : defaultView;
  for (const { search: searchKey, filter: filterKey } of VOC_SAVED_VIEW_KEYS) {
    const value = search[searchKey];
    if (typeof value === 'string' && value !== '') filter[filterKey] = value;
  }
  return filter;
}

/** Stored saved-view filter → /vocs route search. `view` is copied as is. */
export function savedViewFilterToVocSearch(
  filter: Record<string, unknown>,
): Record<string, unknown> {
  const search: Record<string, unknown> = { view: filter.view };
  for (const { search: searchKey, filter: filterKey } of VOC_SAVED_VIEW_KEYS) {
    const value = filter[filterKey];
    if (typeof value === 'string') search[searchKey] = value;
  }
  return search;
}

/** The menu and page pairs that open the same address as the sidebar does for a stored filter, or why there are none. It never drops a key
 * or a value: what the sidebar would drop or clear is a reason. */
export function savedViewFilterToMenuPage(
  { view, ...filter }: Record<string, unknown> & { view: keyof typeof VOC_VIEW_MENUS },
): { menuId: string; page: [string, string][] } | { reason: 'tab-not-in-view' | 'key-not-mapped' | 'key-not-in-menu' | 'value-cleared' } {
  if (!isVocTabAllowedForView(view, filter.tab)) return { reason: 'tab-not-in-view' };
  const { menuId, keys }: { menuId: string; keys: Readonly<Record<string, string>> } = VOC_VIEW_MENUS[view];
  const page: [string, string][] = [];
  for (const [key, value] of Object.entries(filter)) {
    const search = VOC_SAVED_VIEW_KEYS.find((entry) => entry.filter === key)?.search;
    if (search === undefined || typeof value !== 'string') return { reason: 'key-not-mapped' };
    if (value === '') return { reason: 'value-cleared' };
    const pageKey = keys[search];
    if (pageKey === undefined) return { reason: 'key-not-in-menu' };
    if (search === 'managedSystem' && value === 'all') return { reason: 'value-cleared' };
    page.push([pageKey, value]);
  }
  return { menuId, page };
}
