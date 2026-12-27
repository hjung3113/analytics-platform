import { describe, expect, it } from 'vitest';
import {
  applyFacetedRuleGesture,
  buildFacetedSetIndex,
  canonicalizeFacetedRule,
  collapseCompleteFacet,
  evaluateFacetedSet,
  outsideFixedIds,
  type FacetedRuleGesture,
  type FacetedSetFacet,
  type FacetedSetItem,
  type FacetedSetValue,
} from '../facetedSet';

const items = [
  { id: 'one', facets: { color: ['red', 'red'], size: 'S' } },
  { id: 'two', facets: { color: 'blue', size: 'S' } },
  { id: 'three', facets: { color: 'red', size: 'L' } },
];
describe('faceted sets', () => {
  it('treats an empty draft facet as none while excluding it from its own counts', () => {
    const result = evaluateFacetedSet(buildFacetedSetIndex(items), { color: [] });
    expect(result.matches).toEqual([]);
    expect([...result.counts.get('color')!]).toEqual([['red', 2], ['blue', 1]]);
    expect([...result.counts.get('size')!]).toEqual([['S', 0], ['L', 0]]);
  });
  it('ORs values, ANDs facets, excludes own picks from counts and retains zero values', () => {
    const index = buildFacetedSetIndex(items);
    const result = evaluateFacetedSet(index, { color: ['red', 'blue'], size: ['L'] });
    expect(result.matches).toEqual([2]);
    expect([...result.counts.get('color')!]).toEqual([['red', 1], ['blue', 0]]);
    expect([...result.counts.get('size')!]).toEqual([['S', 2], ['L', 1]]);
    expect(outsideFixedIds(index, result.matches, ['one', 'three', 'missing'])).toEqual(['one', 'missing']);
  });
});

it('handles multi-valued and missing facets, unknown picks and an unconstrained rule', () => {
  const index = buildFacetedSetIndex([
    { id: 'a', facets: { tag: ['x', 'y'] } },
    { id: 'b', facets: { tag: ['y'] } },
    { id: 'c', facets: {} },
  ]);
  expect(evaluateFacetedSet(index, {}).matches).toEqual([0, 1, 2]);
  expect(evaluateFacetedSet(index, { tag: ['x', 'y'] }).matches).toEqual([0, 1]);
  const unknown = evaluateFacetedSet(index, { tag: ['gone'] });
  expect(unknown.matches).toEqual([]);
  expect([...unknown.counts.get('tag')!]).toEqual([['x', 1], ['y', 2]]);
  expect(evaluateFacetedSet(index, { other: ['unknown'] }).counts.get('tag')?.get('x')).toBe(0);
});

it('keeps explicitly supplied facet values with zero members in the index', () => {
  const index = buildFacetedSetIndex([{ id: 'a', facets: {} }], [{ id: 'customGroup', label: 'Custom groups', values: ['empty-group'] }]);
  expect(evaluateFacetedSet(index, {}).counts.get('customGroup')?.get('empty-group')).toBe(0);
});

it('counts 30,000 items with an indexed cross-facet rule', () => {
  const items = Array.from({ length: 30_000 }, (_, i) => ({ id: String(i), facets: { a: String(i % 10), b: String(i % 3), tags: ['all', String(i % 2)] } }));
  const start = performance.now();
  const index = buildFacetedSetIndex(items);
  const indexed = performance.now();
  const result = evaluateFacetedSet(index, { a: ['0', '1'], b: ['0'] });
  const end = performance.now();
  expect(result.matches).toHaveLength(2000);
  expect(result.counts.get('a')?.get('9')).toBe(1000);
  expect(result.counts.get('b')?.get('2')).toBe(2000);
  expect(result.counts.get('tags')?.get('all')).toBe(2000);
  console.info(`30k index=${(indexed - start).toFixed(2)}ms evaluate=${(end - indexed).toFixed(2)}ms`);
});

describe('canonicalizeFacetedRule, collapseCompleteFacet and applyFacetedRuleGesture', () => {
  const i1Cases: readonly {
    label: string;
    items: readonly FacetedSetItem[];
    facets: readonly FacetedSetFacet[];
    rule: FacetedSetValue['rule'];
    expectedRule: FacetedSetValue['rule'];
    expectedMatches: readonly number[];
  }[] = [
    {
      label: 'full coverage',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: { line: 'L2' } }],
      facets: [{ id: 'line', label: 'Line' }],
      rule: { line: ['L1', 'L2'] },
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: 'unclassified item with single value',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: {} }],
      facets: [{ id: 'line', label: 'Line' }],
      rule: { line: ['L1'] },
      expectedRule: { line: ['L1'] },
      expectedMatches: [0],
    },
    {
      label: 'unclassified item with multi-value rule exhausting known values',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: { line: 'L2' } }, { id: 'E3', facets: {} }],
      facets: [{ id: 'line', label: 'Line' }],
      rule: { line: ['L1', 'L2'] },
      expectedRule: { line: ['L1', 'L2'] },
      expectedMatches: [0, 1],
    },
    {
      label: 'multi-valued membership covering all items',
      items: [{ id: 'E1', facets: { tag: ['x', 'y'] } }, { id: 'E2', facets: { tag: ['y'] } }],
      facets: [{ id: 'tag', label: 'Tag' }],
      rule: { tag: ['x', 'y'] },
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: 'multi-valued membership with unclassified item',
      items: [{ id: 'E1', facets: { tag: ['x', 'y'] } }, { id: 'E2', facets: { tag: ['y'] } }, { id: 'E3', facets: {} }],
      facets: [{ id: 'tag', label: 'Tag' }],
      rule: { tag: ['x', 'y'] },
      expectedRule: { tag: ['x', 'y'] },
      expectedMatches: [0, 1],
    },
    {
      label: 'preserved pick stays explicit even with full coverage',
      items: [{ id: 'E1', facets: { group: ['g1'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1'], preservePicks: ['g1'], defaultSelection: 'none' }],
      rule: { group: ['g1'] },
      expectedRule: { group: ['g1'] },
      expectedMatches: [0],
    },
    {
      label: 'declared value with zero members keeps subset explicit',
      items: [{ id: 'E1', facets: { group: ['g1'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'empty'] }],
      rule: { group: ['g1'] },
      expectedRule: { group: ['g1'] },
      expectedMatches: [0],
    },
    {
      label: 'declared value with zero members drops when all declared values cover every item',
      items: [{ id: 'E1', facets: { group: ['g1'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'empty'] }],
      rule: { group: ['g1', 'empty'] },
      expectedRule: {},
      expectedMatches: [0],
    },
    {
      label: 'empty dataset preserves explicit picks',
      items: [],
      facets: [{ id: 'line', label: 'Line', values: ['L1'] }],
      rule: { line: ['L1'] },
      expectedRule: { line: ['L1'] },
      expectedMatches: [],
    },
  ];

  it.each(i1Cases)('I1 canonical form matches identical rows ($label)', ({ items: fixture, facets, rule, expectedRule, expectedMatches }) => {
    const index = buildFacetedSetIndex(fixture, facets);
    const canonical = canonicalizeFacetedRule(index, rule);
    expect(canonical).toEqual(expectedRule);
    expect(evaluateFacetedSet(index, canonical).matches).toEqual(evaluateFacetedSet(index, rule).matches);
    expect(evaluateFacetedSet(index, canonical).matches).toEqual(expectedMatches);
  });

  it('I5 duplicate search add and unchanged collapseCompleteFacet return the exact same rule object', () => {
    const facets: readonly FacetedSetFacet[] = [{ id: 'line', label: 'Line' }];
    const index = buildFacetedSetIndex(
      [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: {} }],
      facets,
    );
    const explicit: FacetedSetValue['rule'] = { line: ['L1'] };
    const afterAdd = applyFacetedRuleGesture(index, facets, explicit, { type: 'add', facet: 'line', value: 'L1' });
    expect(afterAdd).toBe(explicit);
    const afterCollapse = collapseCompleteFacet(index, explicit, 'line', ['L1'], ['L1']);
    expect(afterCollapse).toBe(explicit);
    const afterOnly = applyFacetedRuleGesture(index, facets, explicit, { type: 'only', facet: 'line', value: 'L1' });
    expect(afterOnly).toBe(explicit);
    const afterSaved = applyFacetedRuleGesture(index, facets, explicit, { type: 'appendSaved', facet: 'line', value: 'L1' });
    expect(afterSaved).toBe(explicit);
  });

  it('I4 produces the same canonical rule and matches for «header twice, then name L1» and «name L1»', () => {
    const facets: readonly FacetedSetFacet[] = [{ id: 'line', label: 'Line' }];
    const index = buildFacetedSetIndex(
      [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: {} }],
      facets,
    );
    const run = (gestures: readonly FacetedRuleGesture[]) =>
      gestures.reduce<FacetedSetValue['rule']>((rule, gesture) => applyFacetedRuleGesture(index, facets, rule, gesture), {});
    const afterHeaderThenName = run([
      { type: 'header', facet: 'line' },
      { type: 'header', facet: 'line' },
      { type: 'only', facet: 'line', value: 'L1' },
    ]);
    const afterNameOnly = run([{ type: 'only', facet: 'line', value: 'L1' }]);
    expect(canonicalizeFacetedRule(index, afterHeaderThenName)).toEqual({ line: ['L1'] });
    expect(canonicalizeFacetedRule(index, afterHeaderThenName)).toEqual(canonicalizeFacetedRule(index, afterNameOnly));
    expect(evaluateFacetedSet(index, canonicalizeFacetedRule(index, afterHeaderThenName)).matches).toEqual([0]);
  });

  const i6Cases: readonly {
    label: string;
    items: readonly FacetedSetItem[];
    facets: readonly FacetedSetFacet[];
    initial: FacetedSetValue['rule'];
    gestures: readonly FacetedRuleGesture[];
    expectedRule: FacetedSetValue['rule'];
    expectedMatches: readonly number[];
  }[] = [
    {
      label: 'uncheck and recheck sole value with unclassified item returns All',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: {} }],
      facets: [{ id: 'line', label: 'Line' }],
      initial: { line: ['L1'] },
      gestures: [
        { type: 'toggle', facet: 'line', value: 'L1' },
        { type: 'toggle', facet: 'line', value: 'L1' },
      ],
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: 'header twice on sole-value explicit rule with unclassified item returns All',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: {} }],
      facets: [{ id: 'line', label: 'Line' }],
      initial: { line: ['L1'] },
      gestures: [
        { type: 'header', facet: 'line' },
        { type: 'header', facet: 'line' },
      ],
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: 'check last missing value with unclassified item returns All',
      items: [{ id: 'E1', facets: { line: 'L1' } }, { id: 'E2', facets: { line: 'L2' } }, { id: 'E3', facets: {} }],
      facets: [{ id: 'line', label: 'Line' }],
      initial: { line: ['L1'] },
      gestures: [{ type: 'toggle', facet: 'line', value: 'L2' }],
      expectedRule: {},
      expectedMatches: [0, 1, 2],
    },
    {
      label: 'default-none preserved facet header selects all then clears back to absent',
      items: [{ id: 'E1', facets: { group: ['g1'] } }, { id: 'E2', facets: { group: ['g2'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'g2'], preservePicks: ['g1', 'g2'], defaultSelection: 'none' }],
      initial: {},
      gestures: [{ type: 'header', facet: 'group' }],
      expectedRule: { group: ['g1', 'g2'] },
      expectedMatches: [0, 1],
    },
    {
      label: 'default-none preserved facet header twice returns absent',
      items: [{ id: 'E1', facets: { group: ['g1'] } }, { id: 'E2', facets: { group: ['g2'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'g2'], preservePicks: ['g1', 'g2'], defaultSelection: 'none' }],
      initial: {},
      gestures: [
        { type: 'header', facet: 'group' },
        { type: 'header', facet: 'group' },
      ],
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: 'default-none unpreserved facet header collapses to absent',
      items: [{ id: 'E1', facets: { group: ['g1'] } }, { id: 'E2', facets: {} }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'g2'], defaultSelection: 'none' }],
      initial: { group: ['g1'] },
      gestures: [{ type: 'header', facet: 'group' }],
      expectedRule: {},
      expectedMatches: [0, 1],
    },
    {
      label: '__proto__ facet id clears to none on first header click',
      items: [{ id: 'E1', facets: { ['__proto__']: 'x' } }, { id: 'E2', facets: {} }],
      facets: [{ id: '__proto__', label: 'Prototype' }],
      initial: {},
      gestures: [{ type: 'header', facet: '__proto__' }],
      expectedRule: Object.fromEntries([['__proto__', []]]),
      expectedMatches: [],
    },
    {
      label: '__proto__ facet id clears to none on first header click and restores All on second',
      items: [{ id: 'E1', facets: { ['__proto__']: 'x' } }, { id: 'E2', facets: {} }],
      facets: [{ id: '__proto__', label: 'Prototype' }],
      initial: {},
      gestures: [
        { type: 'header', facet: '__proto__' },
        { type: 'header', facet: '__proto__' },
      ],
      expectedRule: {},
      expectedMatches: [0, 1],
    },
  ];

  it.each(i6Cases)('I6 matches origin/main outcome ($label)', ({ items: fixture, facets, initial, gestures, expectedRule, expectedMatches }) => {
    const index = buildFacetedSetIndex(fixture, facets);
    const finalDraft = gestures.reduce<FacetedSetValue['rule']>(
      (rule, gesture) => applyFacetedRuleGesture(index, facets, rule, gesture),
      initial,
    );
    const canonical = canonicalizeFacetedRule(index, finalDraft);
    expect(canonical).toEqual(expectedRule);
    expect(Object.getPrototypeOf(canonical)).toBe(Object.prototype);
    expect(evaluateFacetedSet(index, canonical).matches).toEqual(expectedMatches);
  });

  const toggleUntickCases: readonly {
    label: string;
    items: readonly FacetedSetItem[];
    facets: readonly FacetedSetFacet[];
    initial: FacetedSetValue['rule'];
    gesture: FacetedRuleGesture;
    expectedRule: FacetedSetValue['rule'];
  }[] = [
    {
      label: 'default-none unticking the sole value removes the facet key',
      items: [{ id: 'E1', facets: { group: ['g1'] } }, { id: 'E2', facets: { group: ['g2'] } }],
      facets: [{ id: 'group', label: 'Group', values: ['g1', 'g2'], preservePicks: ['g1', 'g2'], defaultSelection: 'none' }],
      initial: { group: ['g1'] },
      gesture: { type: 'toggle', facet: 'group', value: 'g1' },
      expectedRule: {},
    },
    {
      label: 'default-none unticking the sole value leaves other facets untouched',
      items: [{ id: 'E1', facets: { line: 'L1', group: ['g1'] } }, { id: 'E2', facets: { line: 'L2', group: ['g2'] } }],
      facets: [
        { id: 'line', label: 'Line' },
        { id: 'group', label: 'Group', values: ['g1', 'g2'], preservePicks: ['g1', 'g2'], defaultSelection: 'none' },
      ],
      initial: { line: ['L1'], group: ['g1'] },
      gesture: { type: 'toggle', facet: 'group', value: 'g1' },
      expectedRule: { line: ['L1'] },
    },
    {
      label: 'default-none unticking one of two values keeps the remaining value and other facets',
      items: [{ id: 'E1', facets: { line: 'L1', group: ['g1'] } }, { id: 'E2', facets: { line: 'L2', group: ['g2'] } }],
      facets: [
        { id: 'line', label: 'Line' },
        { id: 'group', label: 'Group', values: ['g1', 'g2'], preservePicks: ['g1', 'g2'], defaultSelection: 'none' },
      ],
      initial: { line: ['L1'], group: ['g1', 'g2'] },
      gesture: { type: 'toggle', facet: 'group', value: 'g1' },
      expectedRule: { line: ['L1'], group: ['g2'] },
    },
    {
      label: 'default-all unticking the last value keeps the empty pick and other facets',
      items: [{ id: 'E1', facets: { line: 'L1', size: 'S' } }, { id: 'E2', facets: { line: 'L2', size: 'L' } }],
      facets: [{ id: 'line', label: 'Line', defaultSelection: 'all' }, { id: 'size', label: 'Size' }],
      initial: { line: ['L1'], size: ['S'] },
      gesture: { type: 'toggle', facet: 'line', value: 'L1' },
      expectedRule: { line: [], size: ['S'] },
    },
    {
      label: 'absent defaultSelection unticking the last value keeps the empty pick and other facets',
      items: [{ id: 'E1', facets: { line: 'L1', size: 'S' } }, { id: 'E2', facets: { line: 'L2', size: 'L' } }],
      facets: [{ id: 'line', label: 'Line' }, { id: 'size', label: 'Size' }],
      initial: { line: ['L1'], size: ['S'] },
      gesture: { type: 'toggle', facet: 'line', value: 'L1' },
      expectedRule: { line: [], size: ['S'] },
    },
  ];

  it.each(toggleUntickCases)('toggle untick follows defaultSelection ($label)', ({ items: fixture, facets, initial, gesture, expectedRule }) => {
    const index = buildFacetedSetIndex(fixture, facets);
    expect(applyFacetedRuleGesture(index, facets, initial, gesture)).toEqual(expectedRule);
  });
});
