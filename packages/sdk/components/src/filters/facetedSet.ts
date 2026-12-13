import { itemAt } from '../itemAt';
export interface FacetedSetFacet { id: string; label: string; /** Values without current item membership remain visible at a zero count. */ values?: readonly string[]; /** Selected unresolved values survive all-values normalization. */ preservePicks?: readonly string[]; /** Starts with no values selected; absence still means no filter. */ defaultSelection?: 'all' | 'none' }
export interface FacetedSetItem { id: string; facets: Readonly<Record<string, string | readonly string[]>> }
export interface FacetedSetValue {
  rule: Readonly<Record<string, readonly string[]>>;
  fixed: readonly string[] | null;
}

export function facetValues(value: string | readonly string[] | undefined): readonly string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value : [];
}

export function rulePicks(rule: FacetedSetValue['rule'], facet: string): readonly string[] | undefined {
  return Object.hasOwn(rule, facet) ? rule[facet] : [];
}
export function requiredRulePicks(rule: FacetedSetValue['rule'], facet: string): readonly string[] {
  const picks = rulePicks(rule, facet);
  if (picks === undefined) throw new TypeError('Missing facet picks');
  return picks;
}

/** Posting sets deduplicate multi-valued membership; rebuild only when items identity changes. */
export function buildFacetedSetIndex(items: readonly FacetedSetItem[], declaredFacets: readonly FacetedSetFacet[] = []) {
  const facets = new Map<string, Map<string, Set<number>>>();
  const byId = new Map<string, number>();
  const preserved = new Map(declaredFacets.map(facet => [facet.id, new Set(facet.preservePicks ?? [])]));
  for (const { id, values = [] } of declaredFacets) {
    let index = facets.get(id);
    if (!index) { index = new Map(); facets.set(id, index); }
    for (const value of values) if (!index.has(value)) index.set(value, new Set());
  }
  items.forEach((item, index) => {
    byId.set(item.id, index);
    for (const [facet, raw] of Object.entries(item.facets)) {
      let values = facets.get(facet);
      if (!values) { values = new Map(); facets.set(facet, values); }
      for (const value of facetValues(raw)) {
        let members = values.get(value);
        if (!members) { members = new Set(); values.set(value, members); }
        members.add(index);
      }
    }
  });
  return { items, facets, byId, preserved };
}
type FacetedSetIndex = ReturnType<typeof buildFacetedSetIndex>;

export function facetUniverse(index: FacetedSetIndex, rule: FacetedSetValue['rule'], facet: string): readonly string[] {
  return [...new Set([...(index.facets.get(facet)?.keys() ?? []), ...requiredRulePicks(rule, facet)])];
}

/** All is an absent condition; explicit singletons can exclude items lacking the value. */
export function normalizeFacetedRule(
  index: FacetedSetIndex,
  rule: FacetedSetValue['rule'],
  allValuesFacets: ReadonlySet<string>,
): FacetedSetValue['rule'] {
  return Object.fromEntries(Object.entries(rule).flatMap(([facet, values]) => {
    const picks = new Set(values);
    const preservesPicked = [...(index.preserved.get(facet) ?? [])].some(value => picks.has(value));
    const singleton = picks.size === 1 ? picks.values().next().value : undefined;
    if (singleton !== undefined && !allValuesFacets.has(facet)
      && (index.facets.get(facet)?.get(singleton)?.size ?? 0) < index.items.length) return [[facet, [singleton]]];
    if (picks.size && !preservesPicked && facetUniverse(index, rule, facet).every(value => picks.has(value))) return [];
    return [[facet, [...picks]]];
  }));
}

export function sameFacetedRule(left: FacetedSetValue['rule'], right: FacetedSetValue['rule']): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(facet => {
    if (!Object.hasOwn(right, facet)) return false;
    const picks = new Set(right[facet]);
    const leftLengthPicks = left[facet];
    if (leftLengthPicks === undefined) throw new TypeError('Missing facet picks');
    if (picks.size !== leftLengthPicks.length) return false;
    const leftEveryPicks = left[facet];
    if (leftEveryPicks === undefined) throw new TypeError('Missing facet picks');
    return leftEveryPicks.every(value => picks.has(value));
  });
}

export function evaluateFacetedSet(index: FacetedSetIndex, rule: FacetedSetValue['rule']) {
  const selected = new Map<string, Set<number>>();
  for (const [facet, picks] of Object.entries(rule)) {
    const members = new Set<number>();
    for (const value of picks) {
      for (const member of index.facets.get(facet)?.get(value) ?? []) members.add(member);
    }
    selected.set(facet, members);
  }
  const failures = new Uint32Array(index.items.length);
  const matches: number[] = [];
  for (let item = 0; item < index.items.length; item++) {
    for (const members of selected.values()) if (!members.has(item)) { const count = failures[item]; if (count !== undefined) failures[item] = count + 1; }
    if (failures[item] === 0) matches.push(item);
  }
  const counts = new Map<string, Map<string, number>>();
  for (const [facet, values] of index.facets) {
    const own = selected.get(facet);
    const valueCounts = new Map<string, number>();
    for (const [value, members] of values) {
      let count = 0;
      for (const item of members) {
        if (failures[item] === 0 || (failures[item] === 1 && own && !own.has(item))) count++;
      }
      valueCounts.set(value, count);
    }
    counts.set(facet, valueCounts);
  }
  return { matches, counts };
}

export function outsideFixedIds(index: FacetedSetIndex, matches: readonly number[], fixed: readonly string[]) {
  const matching = new Set(matches);
  return fixed.filter(id => {
    const item = index.byId.get(id);
    return item === undefined || !matching.has(item);
  });
}
