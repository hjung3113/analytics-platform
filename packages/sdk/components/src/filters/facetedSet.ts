export interface FacetedSetFacet { id: string; label: string; /** Values without current item membership remain visible at a zero count. */ values?: readonly string[]; /** Selected unresolved values survive all-values normalization. */ preservePicks?: readonly string[]; /** Starts with no values selected; absence still means no filter. */ defaultSelection?: 'all' | 'none' }
export interface FacetedSetItem { id: string; facets: Readonly<Record<string, string | readonly string[]>> }
export interface FacetedSetValue {
  rule: Readonly<Record<string, readonly string[]>>;
  fixed: readonly string[] | null;
}
export type FacetedRuleGesture =
  | { type: 'only'; facet: string; value: string }
  | { type: 'toggle'; facet: string; value: string }
  | { type: 'add'; facet: string; value: string }
  | { type: 'header'; facet: string }
  | { type: 'appendSaved'; facet: string; value: string };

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
export type FacetedSetIndex = ReturnType<typeof buildFacetedSetIndex>;

export function facetUniverse(index: FacetedSetIndex, rule: FacetedSetValue['rule'], facet: string): readonly string[] {
  return [...new Set([...(index.facets.get(facet)?.keys() ?? []), ...requiredRulePicks(rule, facet)])];
}

export function facetCheckedState(
  rule: FacetedSetValue['rule'],
  facet: string,
  defaultSelection: 'all' | 'none',
  universeSize: number,
): boolean | 'indeterminate' {
  if (!Object.hasOwn(rule, facet)) return defaultSelection === 'all';
  const picks = requiredRulePicks(rule, facet);
  if (!picks.length) return false;
  return new Set(picks).size === universeSize ? true : 'indeterminate';
}

function hasPreservedPick(index: FacetedSetIndex, facet: string, picks: ReadonlySet<string>): boolean {
  const preserved = index.preserved.get(facet);
  if (!preserved) return false;
  for (const value of preserved) if (picks.has(value)) return true;
  return false;
}

function coversAllItems(index: FacetedSetIndex, facet: string, picks: ReadonlySet<string>): boolean {
  const total = index.items.length;
  if (total === 0) return false;
  const postings = index.facets.get(facet);
  if (!postings) return false;
  let upperBound = 0;
  const sets: ReadonlySet<number>[] = [];
  for (const value of picks) {
    const members = postings.get(value);
    if (!members || members.size === 0) continue;
    if (members.size === total) return true;
    upperBound += members.size;
    sets.push(members);
  }
  if (upperBound < total) return false;
  const seen = new Uint8Array(total);
  let covered = 0;
  for (const members of sets) {
    for (const item of members) {
      if (seen[item] === 0) {
        seen[item] = 1;
        covered += 1;
        if (covered === total) return true;
      }
    }
  }
  return false;
}

function samePickSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function setFacetPicks(rule: FacetedSetValue['rule'], facet: string, picks: readonly string[]): FacetedSetValue['rule'] {
  return { ...rule, [facet]: picks };
}

function omitFacet(rule: FacetedSetValue['rule'], facet: string): FacetedSetValue['rule'] {
  if (!Object.hasOwn(rule, facet)) return rule;
  return Object.fromEntries(Object.entries(rule).filter(([key]) => key !== facet));
}

function effectiveFacetPicks(
  index: FacetedSetIndex,
  rule: FacetedSetValue['rule'],
  facet: string,
  defaultSelection: 'all' | 'none',
): readonly string[] {
  if (Object.hasOwn(rule, facet)) return requiredRulePicks(rule, facet);
  if (defaultSelection === 'none') return [];
  return facetUniverse(index, rule, facet);
}

/** Canonical read form: drops a facet only when its picks exhaust known values and cover every item without preserved picks. */
export function canonicalizeFacetedRule(index: FacetedSetIndex, rule: FacetedSetValue['rule']): FacetedSetValue['rule'] {
  return Object.fromEntries(Object.entries(rule).flatMap(([facet, values]) => {
    const picks = new Set(values);
    if (picks.size > 0 && !hasPreservedPick(index, facet, picks)
      && facetUniverse(index, rule, facet).every(value => picks.has(value))
      && coversAllItems(index, facet, picks)) return [];
    return [[facet, [...picks]]];
  }));
}

/** Completion collapse for set-building gestures: a changed pick set that exhausts the facet universe becomes All. */
export function collapseCompleteFacet(
  index: FacetedSetIndex,
  rule: FacetedSetValue['rule'],
  facet: string,
  previousPicks: readonly string[],
  nextPicks: readonly string[],
): FacetedSetValue['rule'] {
  const previous = new Set(previousPicks);
  const next = new Set(nextPicks);
  if (samePickSet(previous, next)) return rule;
  if (next.size > 0 && !hasPreservedPick(index, facet, next)
    && facetUniverse(index, rule, facet).every(value => next.has(value))) {
    return omitFacet(rule, facet);
  }
  return setFacetPicks(rule, facet, [...next]);
}

/** Pure gesture transitions over a draft rule; only checkbox, search add and facet header run completion collapse. */
export function applyFacetedRuleGesture(
  index: FacetedSetIndex,
  facets: readonly FacetedSetFacet[],
  rule: FacetedSetValue['rule'],
  gesture: FacetedRuleGesture,
): FacetedSetValue['rule'] {
  const defaultSelection = facets.find(item => item.id === gesture.facet)?.defaultSelection ?? 'all';
  switch (gesture.type) {
    case 'only': {
      if (Object.hasOwn(rule, gesture.facet)
        && samePickSet(new Set(requiredRulePicks(rule, gesture.facet)), new Set([gesture.value]))) {
        return rule;
      }
      return setFacetPicks(rule, gesture.facet, [gesture.value]);
    }
    case 'toggle': {
      const previousPicks = effectiveFacetPicks(index, rule, gesture.facet, defaultSelection);
      const nextPicks = previousPicks.includes(gesture.value)
        ? previousPicks.filter(value => value !== gesture.value)
        : [...previousPicks, gesture.value];
      if (nextPicks.length === 0 && defaultSelection === 'none') {
        return omitFacet(rule, gesture.facet);
      }
      return collapseCompleteFacet(index, rule, gesture.facet, previousPicks, nextPicks);
    }
    case 'add': {
      const previousPicks = requiredRulePicks(rule, gesture.facet);
      return collapseCompleteFacet(index, rule, gesture.facet, previousPicks, [...previousPicks, gesture.value]);
    }
    case 'header': {
      const canonical = canonicalizeFacetedRule(index, rule);
      const universe = facetUniverse(index, rule, gesture.facet);
      const checked = facetCheckedState(canonical, gesture.facet, defaultSelection, universe.length);
      if (checked === true) {
        return defaultSelection === 'none'
          ? omitFacet(rule, gesture.facet)
          : setFacetPicks(rule, gesture.facet, []);
      }
      if (universe.length === 0) return omitFacet(rule, gesture.facet);
      const previousPicks = Object.hasOwn(canonical, gesture.facet) ? requiredRulePicks(canonical, gesture.facet) : [];
      return collapseCompleteFacet(index, rule, gesture.facet, previousPicks, universe);
    }
    case 'appendSaved': {
      const previousPicks = requiredRulePicks(rule, gesture.facet);
      if (Object.hasOwn(rule, gesture.facet) && previousPicks.includes(gesture.value)) return rule;
      return setFacetPicks(rule, gesture.facet, [...new Set([...previousPicks, gesture.value])]);
    }
  }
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
