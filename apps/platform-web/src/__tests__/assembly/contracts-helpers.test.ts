import { describe, expect, it } from 'vitest';
import * as contracts from '@ap/contracts';
import { shortId, shortUuidsIn, disambiguateLabels, disambiguatePersonLabels, shortestUniqueIdSuffix, personFallbackLabel, personLabel, personLoginId, samePersonLoginId, NO_FEATURES, formatWallClock, betweenOrdered, filterRows, groupPage, validateFilters, type ColumnFilter, type ColumnFilterSpec, type GroupMember, RETURN_TO_KEY, carriesReturnTo, compareAuditEvents, contextCapabilities, isRecord, withoutReturnTo, type AuditEvent, type Capability, type ContextKey } from '@ap/contracts';

const UUID = 'ABCDEF12-3456-7890-ABCD-EF1234567890';

describe('shortId', () => {
  it.each([
    [UUID, 'ABCDEF12…'],
    ['legacy-identifier', 'legacy-identifier'],
    ['', ''],
    [`Layout ${UUID}`, `Layout ${UUID}`],
  ])('displays %j as %j', (value, expected) => {
    expect(shortId(value)).toBe(expected);
  });

  it.each([[UUID, 'ABCDEF12'], ['legacy-identifier', 'legacy-i']])('displays the bare prefix of %j', (value, expected) => {
    expect(shortId(value, { style: 'prefix' })).toBe(expected);
  });
});

describe('shortUuidsIn', () => {
  it.each([
    [UUID, 'ABCDEF12…'],
    ['legacy-identifier', 'legacy-identifier'],
    ['', ''],
    [`${UUID} / layout/${UUID.toLowerCase()}, legacy-id`, 'ABCDEF12… / layout/abcdef12…, legacy-id'],
  ])('displays %j as %j', (value, expected) => {
    expect(shortUuidsIn(value)).toBe(expected);
  });
});

describe('shared VF item label qualification', () => {
  const ITEM_A = '12345678-0000-4000-8000-000000000001';
  const ITEM_B = '12345678-1000-4000-8000-000000000001';

  it('uses the shortest unique UUID prefix and leaves non-UUID IDs complete', () => {
    expect(shortestUniqueIdSuffix(ITEM_A, [ITEM_A, ITEM_B])).toBe('12345678-0…');
    expect(shortestUniqueIdSuffix(ITEM_B, [ITEM_A, ITEM_B])).toBe('12345678-1…');
    expect(shortestUniqueIdSuffix('signal-a', ['signal-a', 'signal-b'])).toBe('signal-a');
  });

  it('uses a configured suffix only for collisions and keeps the default full-ID behavior', () => {
    expect(disambiguateLabels([
      { id: ITEM_A, text: 'Valve timing' },
      { id: ITEM_B, text: 'Valve timing' },
      { id: 'legacy', text: 'Other item' },
    ], { suffix: shortestUniqueIdSuffix })).toEqual([
      'Valve timing · 12345678-0…',
      'Valve timing · 12345678-1…',
      'Other item',
    ]);
    expect(disambiguateLabels([
      { id: 'first', text: 'Shared name' },
      { id: 'second', text: 'Shared name' },
    ])).toEqual(['Shared name · first', 'Shared name · second']);
  });

  it('reserves an authored alias even when it belongs to the same item on another request', () => {
    const entries = [
      { id: 'signal-a', text: 'Seal' },
      { id: 'signal-a', text: 'Seal · signal-a' },
      { id: 'signal-b', text: 'Seal' },
    ];
    const options = { suffix: shortestUniqueIdSuffix };
    const names = ['Seal · signal-a · 2', 'Seal · signal-a', 'Seal · signal-b'];
    expect(disambiguateLabels(entries, options)).toEqual(names);
    expect(disambiguateLabels([...entries].reverse(), options).reverse()).toEqual(names);
  });

  it('prevents a numbered alias from taking another alias of the same item', () => {
    const entries = [
      { id: '3', text: 'Seal' },
      { id: '3', text: 'Seal · 3' },
      { id: 'signal-b', text: 'Seal' },
      { id: 'signal-c', text: 'Seal · 3' },
      { id: '3', text: 'Seal · 3 · 2' },
    ];
    const options = { suffix: shortestUniqueIdSuffix };
    const names = [
      'Seal · 3 · 4', 'Seal · 3 · 3', 'Seal · signal-b', 'Seal · 3 · signal-c', 'Seal · 3 · 2',
    ];
    expect(disambiguateLabels(entries, options)).toEqual(names);
    expect(disambiguateLabels([...entries].reverse(), options).reverse()).toEqual(names);
  });

  it('reserves legacy names while allocating candidate and counter collisions in stable identity order', () => {
    const firstCandidate = 'Valve timing · 12345678-0…';
    const entries = [
      { id: ITEM_A, text: 'Valve timing' },
      { id: ITEM_B, text: 'Valve timing' },
      { id: 'legacy', text: firstCandidate, qualify: false },
      { id: 'legacy-counter', text: `${firstCandidate} · 2`, qualify: false },
    ];
    const suffix = (id: string, groupIds: readonly string[]) => shortestUniqueIdSuffix(id, groupIds);
    const shouldSuffix = (id: string, text: string) =>
      entries.some(entry => entry.id === id && entry.text === text && entry.qualify !== false);
    const labels = disambiguateLabels(entries, {
      suffix,
      shouldSuffix: entry => shouldSuffix(entry.id, entry.text),
    });
    expect(labels).toEqual([
      `${firstCandidate} · 3`,
      'Valve timing · 12345678-1…',
      firstCandidate,
      `${firstCandidate} · 2`,
    ]);
    expect(disambiguateLabels([...entries].reverse(), {
      suffix,
      shouldSuffix: entry => shouldSuffix(entry.id, entry.text),
    }).reverse()).toEqual(labels);
  });
});

// #673: shared @ap/contracts helpers — the manifest defaults every menu index and the gen-menu scaffold share (06 §5), `isRecord`, and the `returnTo` rule (#851).
const ALL_UNSUPPORTED: Record<ContextKey, Capability> = {
  time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
  lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
};

describe('contextCapabilities', () => {
  it('marks every Context key unsupported by default, Line/PRC included (#552)', () => {
    expect(contextCapabilities()).toEqual(ALL_UNSUPPORTED);
    expect(Object.keys(contextCapabilities())).toEqual(Object.keys(ALL_UNSUPPORTED));
  });

  it('overrides only the declared keys and keeps the key order', () => {
    const context = contextCapabilities({ metric: 'apply', time: 'reference', lot: 'unsupported' });
    expect(context).toEqual({ ...ALL_UNSUPPORTED, metric: 'apply', time: 'reference' });
    expect(Object.keys(context)).toEqual(Object.keys(ALL_UNSUPPORTED));
  });

  it('returns a new object per call', () => {
    const a = contextCapabilities();
    const b = contextCapabilities();
    expect(a).not.toBe(b);
    a.time = 'apply';
    expect(b.time).toBe('unsupported');
    expect(contextCapabilities().time).toBe('unsupported');
  });
});

describe('NO_FEATURES', () => {
  it('turns the base flags off and leaves savedView and board undeclared', () => {
    expect(NO_FEATURES).toEqual({ export: false, annotate: false, compare: false });
  });

  it('spreads into a manifest features record that turns one flag on', () => {
    expect({ ...NO_FEATURES, export: true, board: true }).toEqual({ export: true, annotate: false, compare: false, board: true });
  });
});

describe('isRecord', () => {
  it('accepts non-null, non-array objects', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    expect(isRecord(new Date(0))).toBe(true); // no prototype check
  });

  it.each([null, undefined, [], [1], 'x', 1, true, () => {}])('rejects %s', value => {
    expect(isRecord(value)).toBe(false);
  });
});

describe('returnTo is navigation state (#851, ADR-0081 UX-10)', () => {
  it('names the page key once', () => {
    expect(RETURN_TO_KEY).toBe('returnTo');
  });

  it('withoutReturnTo drops every returnTo pair and keeps the rest in order', () => {
    const pairs: [string, string][] = [['tab', 'a'], ['returnTo', '/x'], ['focus', 'f'], ['returnTo', '/y']];
    expect(withoutReturnTo(pairs)).toEqual([['tab', 'a'], ['focus', 'f']]);
    expect(pairs).toHaveLength(4);
  });

  it('carriesReturnTo is true only for a carry set that lists returnTo', () => {
    expect(carriesReturnTo({ pageKeys: ['managedSystem', 'returnTo'] })).toBe(true);
    expect(carriesReturnTo({ pageKeys: ['managedSystem'] })).toBe(false);
    expect(carriesReturnTo({ pageKeys: [] })).toBe(false);
    expect(carriesReturnTo(null)).toBe(false);
    expect(carriesReturnTo(undefined)).toBe(false);
  });
});

describe('compareAuditEvents', () => {
  const event = (id: string, at: string): AuditEvent => ({ id, at, actor: 'u', action: 'update', source: 'user', target: { type: 'equipment', id: 'e1', scopeId: null } });

  it('puts the later instant first and breaks an equal instant by id ascending, across Z and +09:00 (ADR-0085)', () => {
    // 11:00+09:00 equals 02:00Z, so 'b' ties with 'a' (id ascending) and sits after 'c' (03:00Z); a string compare would put it first.
    const events = [event('b', '2026-09-26T11:00:00+09:00'), event('c', '2026-09-26T03:00:00Z'), event('a', '2026-09-26T02:00:00.000Z'), event('d', '2026-09-26T01:30:00Z')];
    expect([...events].sort(compareAuditEvents).map(e => e.id)).toEqual(['c', 'a', 'b', 'd']);
  });
});

describe('filterRows (column filters, ADR-0104)', () => {
  type R = { name: string | null; n: number | null; d: string | null; s: string };
  const rows: R[] = [
    { name: 'Alpha', n: 1, d: '2026-01-05T09:00:00', s: 'a' },
    { name: 'beta', n: 5, d: '2026-01-06', s: 'b' },
    { name: 'GAMMA', n: 10, d: '2026-01-07T23:59:59', s: 'c' },
    { name: null, n: null, d: null, s: 'a' },
  ];
  const ids = (f: ColumnFilter[] | undefined) => filterRows(rows, f).map(r => r.name);

  it('empty or absent filters keep every row (a copy)', () => {
    expect(filterRows(rows, undefined)).toEqual(rows);
    expect(filterRows(rows, [])).toEqual(rows);
    expect(filterRows(rows, [])).not.toBe(rows);
  });
  it('text contains/equals are case-insensitive', () => {
    expect(ids([{ id: 'name', op: 'contains', value: 'AL' }])).toEqual(['Alpha']);
    expect(ids([{ id: 'name', op: 'equals', value: 'BETA' }])).toEqual(['beta']);
    expect(ids([{ id: 'name', op: 'equals', value: 'bet' }])).toEqual([]);
  });
  it('number eq/gte/lte and inclusive between', () => {
    expect(ids([{ id: 'n', op: 'eq', value: 5 }])).toEqual(['beta']);
    expect(ids([{ id: 'n', op: 'gte', value: 5 }])).toEqual(['beta', 'GAMMA']);
    expect(ids([{ id: 'n', op: 'lte', value: 5 }])).toEqual(['Alpha', 'beta']);
    expect(ids([{ id: 'n', op: 'between', value: [1, 5] }])).toEqual(['Alpha', 'beta']);
  });
  it('date between: from inclusive, to exclusive, wall-clock strings, open ends', () => {
    expect(ids([{ id: 'd', op: 'between', value: { from: '2026-01-06', to: '2026-01-07' } }])).toEqual(['beta']);
    expect(ids([{ id: 'd', op: 'between', value: { from: '2026-01-05', to: '2026-01-06' } }])).toEqual(['Alpha']);
    expect(ids([{ id: 'd', op: 'between', value: { from: '2026-01-06' } }])).toEqual(['beta', 'GAMMA']);
    expect(ids([{ id: 'd', op: 'between', value: { to: '2026-01-06' } }])).toEqual(['Alpha']);
  });
  it('enum in matches listed values', () => {
    expect(ids([{ id: 's', op: 'in', value: ['b', 'c'] }])).toEqual(['beta', 'GAMMA']);
    expect(ids([{ id: 's', op: 'in', value: [] }])).toEqual([]);
  });
  it('filters AND together; a missing value matches nothing', () => {
    expect(ids([{ id: 's', op: 'in', value: ['a'] }, { id: 'n', op: 'gte', value: 0 }])).toEqual(['Alpha']);
  });
});

describe('filterRows vocabulary (ADR-0105)', () => {
  type R = { id: string; name: string | null; n: number | null; d: string | null; s: string | null; at: string | null };
  const rows: R[] = [
    { id: 'r1', name: 'Alpha', n: 1, d: '2026-01-05T09:00:00', s: 'a', at: '2026-01-05T00:30:00Z' },
    { id: 'r2', name: 'beta', n: 5, d: '2026-01-06', s: 'b', at: '2026-01-05T09:30:00+09:00' },
    { id: 'r3', name: 'GAMMA', n: 10, d: '2026-01-07T23:59:59', s: 'c', at: '2026-01-06T00:00:00Z' },
    { id: 'r4', name: null, n: null, d: null, s: null, at: null },
    { id: 'r5', name: '', n: 0, d: '', s: 'a', at: '' },
  ];
  const ids = (f: ColumnFilter[], specs?: Record<string, ColumnFilterSpec>) => filterRows(rows, f, undefined, specs ? { specs } : undefined).map(r => r.id);

  it.each<[ColumnFilter, string[]]>([
    [{ id: 'name', op: 'contains', value: 'AL' }, ['r1']],
    [{ id: 'name', op: 'notContains', value: 'a' }, []],
    [{ id: 'name', op: 'notContains', value: 'alp' }, ['r2', 'r3']],
    [{ id: 'name', op: 'startsWith', value: 'be' }, ['r2']],
    [{ id: 'name', op: 'endsWith', value: 'MA' }, ['r3']],
    [{ id: 'name', op: 'equals', value: 'BETA' }, ['r2']],
    [{ id: 'name', op: 'notEquals', value: 'beta' }, ['r1', 'r3']],
    [{ id: 'name', op: 'isEmpty' }, ['r4', 'r5']],
    [{ id: 'name', op: 'isNotEmpty' }, ['r1', 'r2', 'r3']],
  ])('text %j', (filter, expected) => expect(ids([filter])).toEqual(expected));

  it.each<[ColumnFilter, string[]]>([
    [{ id: 'n', op: 'eq', value: 0 }, ['r5']],
    [{ id: 'n', op: 'neq', value: 5 }, ['r1', 'r3', 'r5']],
    [{ id: 'n', op: 'gt', value: 5 }, ['r3']],
    [{ id: 'n', op: 'gte', value: 5 }, ['r2', 'r3']],
    [{ id: 'n', op: 'lt', value: 5 }, ['r1', 'r5']],
    [{ id: 'n', op: 'lte', value: 5 }, ['r1', 'r2', 'r5']],
    [{ id: 'n', op: 'between', value: [1, 5] }, ['r1', 'r2']],
    [{ id: 'n', op: 'isEmpty' }, ['r4']],
    [{ id: 'n', op: 'isNotEmpty' }, ['r1', 'r2', 'r3', 'r5']],
  ])('number %j (null excluded from every comparison, 0 is a value)', (filter, expected) => expect(ids([filter])).toEqual(expected));

  it.each<[ColumnFilter, string[]]>([
    [{ id: 'd', op: 'between', value: { from: '2026-01-06', to: '2026-01-07' } }, ['r2']],
    [{ id: 'd', op: 'before', value: '2026-01-06' }, ['r1']],
    [{ id: 'd', op: 'before', value: '2026-01-07' }, ['r1', 'r2']],
    [{ id: 'd', op: 'after', value: '2026-01-05' }, ['r2', 'r3']],
    [{ id: 'd', op: 'after', value: '2026-01-07' }, []],
    [{ id: 'd', op: 'isEmpty' }, ['r4']],
    [{ id: 'd', op: 'isNotEmpty' }, ['r1', 'r2', 'r3', 'r5']],
  ])('date %j (declared date kind: "" is a value; before is < day, after is >= next day)', (filter, expected) => {
    // r5 holds '' (a value for a date kind, see the blank test below), so the range cases read the other rows.
    const dated = filterRows(rows.filter(r => r.id !== 'r5' || filter.op === 'isEmpty' || filter.op === 'isNotEmpty'), [filter], undefined, { specs: { d: { kind: 'date' } } }).map(r => r.id);
    expect(dated).toEqual(expected);
  });

  it('date after crosses month and leap-year ends', () => {
    const r = [{ d: '2028-03-01T00:00:00' }, { d: '2028-02-29T23:00:00' }];
    expect(filterRows(r, [{ id: 'd', op: 'after', value: '2028-02-29' }]).length).toBe(1);
  });

  it.each<[ColumnFilter, string[]]>([
    [{ id: 's', op: 'in', value: ['a', 'c'] }, ['r1', 'r3', 'r5']],
    [{ id: 's', op: 'notIn', value: ['a'] }, ['r2', 'r3']],
    [{ id: 's', op: 'isEmpty' }, ['r4']],
    [{ id: 's', op: 'isNotEmpty' }, ['r1', 'r2', 'r3', 'r5']],
  ])('enum %j (negation excludes blank)', (filter, expected) => expect(ids([filter])).toEqual(expected));

  it('text caseSensitive from the spec compares exactly', () => {
    const specs: Record<string, ColumnFilterSpec> = { name: { kind: 'text', caseSensitive: true } };
    expect(ids([{ id: 'name', op: 'equals', value: 'BETA' }], specs)).toEqual([]);
    expect(ids([{ id: 'name', op: 'equals', value: 'beta' }], specs)).toEqual(['r2']);
    expect(ids([{ id: 'name', op: 'contains', value: 'Al' }], specs)).toEqual(['r1']);
    expect(ids([{ id: 'name', op: 'notContains', value: 'al' }], specs)).toEqual(['r1', 'r2', 'r3']);
  });

  it('instant between is half-open over real instants, not strings', () => {
    const specs: Record<string, ColumnFilterSpec> = { at: { kind: 'instant' } };
    // r2 (09:30+09:00) and r1 are the same instant, 00:30Z; as strings they would sort apart.
    expect(ids([{ id: 'at', op: 'between', value: { from: '2026-01-05T00:30:00Z', to: '2026-01-06T00:00:00Z' } }], specs)).toEqual(['r1', 'r2']);
    expect(ids([{ id: 'at', op: 'between', value: { to: '2026-01-05T00:30:00Z' } }], specs)).toEqual([]);
    expect(ids([{ id: 'at', op: 'isEmpty' }], specs)).toEqual(['r4']);
  });

  it('blank is "" only for text: with a non-text spec "" is a value', () => {
    expect(ids([{ id: 'd', op: 'isEmpty' }], { d: { kind: 'date' } })).toEqual(['r4']);
  });

  // Without specs the old ops keep their pre-vocabulary results: '' is a value for every op that is not a text op.
  it.each<[string, Record<string, unknown>[], ColumnFilter, number]>([
    ['number eq 0 keeps ""', [{ v: '' }], { id: 'v', op: 'eq', value: 0 }, 1],
    ['number neq 5 keeps ""', [{ v: '' }], { id: 'v', op: 'neq', value: 5 }, 1],
    ['number lte keeps ""', [{ v: '' }], { id: 'v', op: 'lte', value: 3 }, 1],
    ['number between keeps ""', [{ v: '' }], { id: 'v', op: 'between', value: [0, 3] }, 1],
    ['enum in [""] keeps ""', [{ v: '' }], { id: 'v', op: 'in', value: [''] }, 1],
    ['enum notIn [a] keeps ""', [{ v: '' }], { id: 'v', op: 'notIn', value: ['a'] }, 1],
    ['date before keeps ""', [{ v: '' }], { id: 'v', op: 'before', value: '2026-01-01' }, 1],
    ['date range from "" keeps ""', [{ v: '' }], { id: 'v', op: 'between', value: { to: '2026-01-01' } }, 1],
    ['text contains still drops ""', [{ v: '' }], { id: 'v', op: 'notContains', value: 'x' }, 0],
  ])('no specs: %s', (_name, data, filter, count) => {
    expect(filterRows(data, [filter]).length).toBe(count);
  });

  it('with specs the kind decides what "" is', () => {
    const data = [{ v: '' }];
    expect(filterRows(data, [{ id: 'v', op: 'in', value: [''] }], undefined, { specs: { v: { kind: 'enum', options: [{ value: '', label: '-' }] } } }).length).toBe(1);
    expect(filterRows(data, [{ id: 'v', op: 'isEmpty' }], undefined, { specs: { v: { kind: 'number' } } }).length).toBe(0);
    expect(filterRows(data, [{ id: 'v', op: 'isEmpty' }], undefined, { specs: { v: { kind: 'text' } } }).length).toBe(1);
  });
});

describe('filterRows array-valued enum cell (ADR-0105 amendment)', () => {
  const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }];
  const many: Record<string, ColumnFilterSpec> = { t: { kind: 'enum', options, cell: 'many' } };
  const rows: { id: string; t: unknown }[] = [
    { id: 'ab', t: ['a', 'b'] },
    { id: 'c', t: ['c'] },
    { id: 'empty', t: [] },
    { id: 'null', t: null },
    { id: 'undef', t: undefined },
    { id: 'bare', t: 'a' },
  ];
  const ids = (filter: ColumnFilter, specs?: Record<string, ColumnFilterSpec>) => filterRows(rows, [filter], undefined, specs ? { specs } : undefined).map(r => r.id);

  it.each<[string, ColumnFilter, string[]]>([
    ['in: any element matches', { id: 't', op: 'in', value: ['a'] }, ['ab', 'bare']],
    ['in: several values are OR', { id: 't', op: 'in', value: ['b', 'c'] }, ['ab', 'c']],
    ['in: no element matches', { id: 't', op: 'in', value: ['z'] }, []],
    ['notIn: none of the elements, blanks excluded', { id: 't', op: 'notIn', value: ['a'] }, ['c']],
    ['notIn: a row with one hit and one miss is out', { id: 't', op: 'notIn', value: ['b'] }, ['c', 'bare']],
    ['isEmpty: [] / null / undefined', { id: 't', op: 'isEmpty' }, ['empty', 'null', 'undef']],
    ['isNotEmpty: at least one element', { id: 't', op: 'isNotEmpty' }, ['ab', 'c', 'bare']],
  ])('many: %s', (_name, filter, expected) => {
    expect(ids(filter, many)).toEqual(expected);
  });

  it('scalar and an absent cell keep today: an array is stringified, not searched', () => {
    const scalar: Record<string, ColumnFilterSpec> = { t: { kind: 'enum', options, cell: 'scalar' } };
    const plain: Record<string, ColumnFilterSpec> = { t: { kind: 'enum', options } };
    const multi = [{ id: 'x', t: ['a', 'b'] }];
    const f: ColumnFilter = { id: 't', op: 'in', value: ['a'] };
    for (const specs of [scalar, plain, undefined]) expect(filterRows(multi, [f], undefined, specs ? { specs } : undefined)).toEqual([]);
    expect(ids({ id: 't', op: 'in', value: ['a'] }, plain)).toEqual(['bare']);
  });
});

describe('validateFilters (ADR-0105)', () => {
  const specs: Record<string, ColumnFilterSpec> = {
    name: { kind: 'text', ops: ['contains', 'equals'] },
    n: { kind: 'number' },
    d: { kind: 'date' },
    at: { kind: 'instant' },
    s: { kind: 'enum', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    one: { kind: 'enum', options: [{ value: 'a', label: 'A' }], multiple: false },
    targetId: { kind: 'text', requires: ['targetType'] },
    targetType: { kind: 'enum', options: [{ value: 't', label: 'T' }], multiple: false },
  };
  const reason = (f: ColumnFilter[]) => { const r = validateFilters(f, specs); return r.ok ? 'ok' : r.reason; };

  it('rejects a reversed or empty between for every ranged kind, and accepts forward and one-ended ranges (betweenOrdered)', () => {
    const A = '2026-09-26T02:00:00.000Z';
    const B = '2026-09-26T03:00:00.000Z';
    expect(reason([{ id: 'at', op: 'between', value: { from: B, to: A } }])).toBe('bad-value');
    expect(reason([{ id: 'at', op: 'between', value: { from: A, to: A } }])).toBe('bad-value');
    expect(reason([{ id: 'd', op: 'between', value: { from: '2026-01-05', to: '2026-01-05' } }])).toBe('bad-value');
    expect(reason([{ id: 'd', op: 'between', value: { from: '2026-01-06', to: '2026-01-05' } }])).toBe('bad-value');
    expect(reason([{ id: 'n', op: 'between', value: [5, 1] }])).toBe('bad-value');
    expect(reason([{ id: 'at', op: 'between', value: { from: A, to: B } }, { id: 'd', op: 'between', value: { from: '2026-01-05', to: '2026-01-06' } }, { id: 'n', op: 'between', value: [1, 5] }])).toBe('ok');
    expect(reason([{ id: 'n', op: 'between', value: [3, 3] }])).toBe('ok'); // number is inclusive: min = max is one value
    expect(reason([{ id: 'at', op: 'between', value: { from: B } }])).toBe('ok');
    expect(betweenOrdered('instant', { from: '2026-09-26T11:00:00+09:00', to: '2026-09-26T03:00:00Z' })).toBe(true);
  });

  it('accepts a valid mixed set and the empty set', () => {
    expect(validateFilters([], specs)).toEqual({ ok: true });
    expect(reason([{ id: 'name', op: 'contains', value: 'x' }, { id: 'n', op: 'between', value: [1, 2] }, { id: 'd', op: 'after', value: '2026-02-28' }, { id: 's', op: 'notIn', value: ['a'] }, { id: 'at', op: 'between', value: { from: '2026-01-01T00:00:00+09:00' } }])).toBe('ok');
  });
  it('returns the offending filter', () => {
    const bad: ColumnFilter = { id: 'nope', op: 'isEmpty' };
    expect(validateFilters([{ id: 'n', op: 'eq', value: 1 }, bad], specs)).toEqual({ ok: false, reason: 'undeclared-field', filter: bad });
  });
  it.each<[string, ColumnFilter[], string]>([
    ['undeclared field', [{ id: 'zzz', op: 'eq', value: 1 }], 'undeclared-field'],
    ['prototype key is not a field', [{ id: 'constructor', op: 'isEmpty' }], 'undeclared-field'],
    ['colon in id', [{ id: 'a:b', op: 'isEmpty' }], 'invalid-id'],
    ['two conditions on one field', [{ id: 'n', op: 'eq', value: 1 }, { id: 'n', op: 'gt', value: 0 }], 'duplicate-field'],
    ['op outside spec.ops', [{ id: 'name', op: 'startsWith', value: 'x' }], 'op-not-allowed'],
    ['op of another kind', [{ id: 'n', op: 'contains', value: 'x' }], 'op-not-allowed'],
    ['instant has no before', [{ id: 'at', op: 'before', value: '2026-01-01' }], 'op-not-allowed'],
    ['number value is a string', [{ id: 'n', op: 'eq', value: '1' as never }], 'bad-value'],
    ['number is NaN', [{ id: 'n', op: 'gt', value: Number.NaN }], 'bad-value'],
    ['between tuple length', [{ id: 'n', op: 'between', value: [1] as never }], 'bad-value'],
    ['date is not a calendar day', [{ id: 'd', op: 'before', value: '2026-02-30' }], 'bad-value'],
    ['date range empty', [{ id: 'd', op: 'between', value: {} }], 'bad-value'],
    ['date range with a date-time', [{ id: 'd', op: 'between', value: { from: '2026-01-01T00:00:00' } }], 'bad-value'],
    ['instant without offset', [{ id: 'at', op: 'between', value: { from: '2026-01-01T00:00:00' } }], 'bad-value'],
    ['instant impossible day (Feb 30)', [{ id: 'at', op: 'between', value: { from: '2026-02-30T00:00:00Z' } }], 'bad-value'],
    ['instant Feb 29 in a non-leap year', [{ id: 'at', op: 'between', value: { to: '2027-02-29T00:00:00+09:00' } }], 'bad-value'],
    ['instant hour 24', [{ id: 'at', op: 'between', value: { from: '2026-01-01T24:00:00Z' } }], 'bad-value'],
    ['instant minute 60', [{ id: 'at', op: 'between', value: { to: '2026-01-01T00:60:00Z' } }], 'bad-value'],
    ['instant month 13', [{ id: 'at', op: 'between', value: { to: '2026-13-01T00:00:00Z' } }], 'bad-value'],
    ['isEmpty with a value', [{ id: 'n', op: 'isEmpty', value: 1 } as unknown as ColumnFilter], 'bad-value'],
    ['in with an empty list', [{ id: 's', op: 'in', value: [] }], 'bad-value'],
    ['multiple:false with two values', [{ id: 'one', op: 'in', value: ['a', 'a'] }], 'multiple-not-allowed'],
    ['requires unmet', [{ id: 'targetId', op: 'equals', value: 'x' }], 'requires-unmet'],
  ])('rejects %s', (_label, filters, expected) => expect(reason(filters)).toBe(expected));
  it('requires met', () => {
    expect(reason([{ id: 'targetId', op: 'contains', value: 'x' }, { id: 'targetType', op: 'in', value: ['t'] }])).toBe('ok');
  });
});

describe('groupPage (row groups, ADR-0104)', () => {
  type R = { id: string; line: string | null; qty: number | null; cost: number; at: number };
  const rows: R[] = [
    { id: 'r1', line: 'B', qty: 2, cost: 10, at: 3 },
    { id: 'r2', line: 'A', qty: 5, cost: 20, at: 1 },
    { id: 'r3', line: null, qty: 7, cost: 30, at: 2 },
    { id: 'r4', line: 'A', qty: null, cost: 40, at: 2 },
    { id: 'r5', line: 'B', qty: 3, cost: 50, at: 1 },
    { id: 'r6', line: 'A', qty: 1, cost: 60, at: 2 },
  ];
  it('orders by group key (empty last), then by ALL sorting keys', () => {
    const out = groupPage(rows, { groupBy: 'line', sorting: [{ id: 'at', desc: false }, { id: 'cost', desc: true }] });
    expect(out.rows.map(r => r.id)).toEqual(['r2', 'r6', 'r4', 'r5', 'r1', 'r3']);
    expect(out.groups.map(g => g.key)).toEqual(['A', 'B', '']);
  });
  it('a null or empty key is the "" group labelled (값 없음)', () => {
    const out = groupPage([...rows, { id: 'r7', line: '', qty: 1, cost: 1, at: 1 }], { groupBy: 'line', sorting: [] });
    const empty = out.groups.find(g => g.key === '');
    expect(empty).toMatchObject({ label: '(값 없음)', count: 2 });
  });
  it('sums only the declared columns; no declared column gives no subtotals; a group without numbers gets null', () => {
    const out = groupPage(rows, { groupBy: 'line', sorting: [], subtotalColumns: ['qty'] });
    expect(out.groups.map(g => g.subtotals)).toEqual([{ qty: 6 }, { qty: 5 }, { qty: 7 }]);
    expect(groupPage(rows, { groupBy: 'line', sorting: [] }).groups.every(g => g.subtotals === undefined)).toBe(true);
    expect(groupPage([{ id: 'x', line: 'Z', qty: null, cost: 1, at: 1 }], { groupBy: 'line', sorting: [], subtotalColumns: ['qty'] }).groups[0].subtotals).toEqual({ qty: null });
  });
  it('groups describe the whole set while rows are a page slice, limited to groups on the page', () => {
    const out = groupPage(rows, { groupBy: 'line', sorting: [{ id: 'cost', desc: false }], subtotalColumns: ['cost'], page: 1, pageSize: 4 });
    expect(out.total).toBe(6);
    expect(out.rows.map(r => r.id)).toEqual(['r5', 'r3']);
    // page 1 holds the tail of B (continuing from page 0) and the empty group; A is not on this page
    expect(out.groups).toEqual([
      { key: 'B', label: 'B', count: 2, subtotals: { cost: 60 }, continued: true },
      { key: '', label: '(값 없음)', count: 1, subtotals: { cost: 30 } },
    ]);
  });
  it('continued is server-owned: a group starting exactly at the page boundary is not continued; a true continuation (also by direct entry to a later page) is', () => {
    const big: R[] = [
      ...[1, 2, 3, 4].map(i => ({ id: `a${i}`, line: 'A', qty: i, cost: i, at: i })),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map(i => ({ id: `b${i}`, line: 'B', qty: i, cost: i, at: i })),
    ];
    const opts = { groupBy: 'line', sorting: [{ id: 'at', desc: false }], pageSize: 4 };
    const p0 = groupPage(big, { ...opts, page: 0 });
    const p1 = groupPage(big, { ...opts, page: 1 }); // B starts exactly here although count 8 > 4 rows on the page
    const p2 = groupPage(big, { ...opts, page: 2 }); // direct entry: B started on page 1
    expect(p0.groups.map(g => g.continued)).toEqual([undefined]);
    expect(p1.groups).toMatchObject([{ key: 'B', count: 8 }]);
    expect(p1.groups[0].continued).toBeUndefined();
    expect(p2.groups).toMatchObject([{ key: 'B', count: 8, continued: true }]);
    expect(groupPage(big, { groupBy: 'line', sorting: [] }).groups.some(g => g.continued)).toBe(false); // no page slice
  });
  it('a page that starts inside the empty bucket marks it continued', () => {
    const e: R[] = [
      { id: 'a1', line: 'A', qty: 1, cost: 1, at: 1 },
      ...[2, 3, 4, 5].map(i => ({ id: `e${i}`, line: '', qty: i, cost: i, at: i })),
    ];
    const out = groupPage(e, { groupBy: 'line', sorting: [{ id: 'at', desc: false }], page: 1, pageSize: 2 });
    expect(out.groups).toMatchObject([{ key: '', count: 4, continued: true }]);
  });
  it('null, undefined and empty keys are one bucket: all sorting keys apply inside it and it sorts last', () => {
    type M = { id: string; line: string | null | undefined; at: number; cost: number };
    const mixed: M[] = [
      { id: 'n1', line: null, at: 3, cost: 1 }, { id: 'a1', line: 'A', at: 9, cost: 1 }, { id: 'e1', line: '', at: 1, cost: 2 },
      { id: 'u1', line: undefined, at: 2, cost: 1 }, { id: 'e2', line: '', at: 2, cost: 5 }, { id: 'n2', line: null, at: 1, cost: 1 },
    ];
    const out = groupPage(mixed, { groupBy: 'line', sorting: [{ id: 'at', desc: false }, { id: 'cost', desc: true }] });
    // bucket '' ordered by at asc then cost desc (ties at=1: e1 cost 2 before n2 cost 1; at=2: e2 cost 5 before u1 cost 1)
    expect(out.rows.map(r => r.id)).toEqual(['a1', 'e1', 'n2', 'e2', 'u1', 'n1']);
    expect(out.groups.map(g => [g.key, g.count])).toEqual([['A', 1], ['', 5]]);
    const desc = groupPage(mixed, { groupBy: 'line', sorting: [{ id: 'at', desc: true }] });
    expect(desc.rows.map(r => r.id).slice(1)).toEqual(['n1', 'u1', 'e2', 'e1', 'n2']); // stable among ties
  });
});


describe('formatWallClock (#2010)', () => {
  it.each([
    ['2026-09-26T09:08:07', undefined, '2026-09-26 09:08:07'],
    ['2026-09-26T09:08:07', 'second', '2026-09-26 09:08:07'],
    ['2026-09-26T09:08:07', 'minute', '2026-09-26 09:08'],
    ['2026-09-26T09:08', undefined, '2026-09-26 09:08'],
    ['2026-09-26T09:08', 'minute', '2026-09-26 09:08'],
    [null, undefined, ''],
    [null, 'minute', ''],
  ] as const)('formats %s at %s precision without a zone conversion', (value, precision, expected) => {
    expect(formatWallClock(value, precision)).toBe(expected);
  });
  it.each(['2026-02-30T09:00:00', '2026-09-26T24:00:00', '2026-09-26T09:00:00Z', '2026-09-26T09:00:00+09:00', '2026-09-26'])('rejects non-wall-clock values %s', value => {
    expect(() => formatWallClock(value)).toThrow(/time:/);
  });
});

describe('personLoginId and personFallbackLabel', () => {
  const PERSON_ID = '20000000-0000-4000-8000-000000000002';

  it.each([
    ['actor-one@example.com', 'actor-one'],
    ['  kildong.hong@corp.local  ', 'kildong.hong'],
    ['plain-login', 'plain-login'],
    ['', undefined],
    ['   ', undefined],
    ['@example.com', undefined],
    [null, undefined],
    [undefined, undefined],
    [`${PERSON_ID}@example.com`, undefined],
  ])('extracts login ID from %j as %j', (email, expected) => {
    expect(personLoginId(email)).toBe(expected);
  });

  it('prefers readable displayName, then login ID, then «이름 확인 불가» without any UUID fragment', () => {
    expect(personFallbackLabel({ id: PERSON_ID, displayName: '홍길동', email: 'kildong@example.com' })).toBe('홍길동');
    expect(personFallbackLabel({ id: PERSON_ID, displayName: '', email: 'kildong@example.com' })).toBe('kildong');
    expect(personFallbackLabel({ id: PERSON_ID, displayName: PERSON_ID, email: 'kildong@example.com' })).toBe('kildong');
    expect(personFallbackLabel({ id: PERSON_ID, displayName: '', email: '' })).toBe('이름 확인 불가');
    expect(personFallbackLabel({ id: PERSON_ID })).toBe('이름 확인 불가');
    expect(personFallbackLabel({ id: PERSON_ID, unavailableText: 'Name unavailable' })).toBe('Name unavailable');
  });

  it('shows the neutral placeholder «…» while pending and keeps an already-known display name', () => {
    expect(personFallbackLabel({ id: PERSON_ID, pending: true })).toBe('…');
    expect(personFallbackLabel({ id: PERSON_ID, displayName: '홍길동', pending: true })).toBe('홍길동');
  });

  it('keeps PERSON_NAME_UNAVAILABLE private and omits it from @ap/contracts exports', () => {
    expect('PERSON_NAME_UNAVAILABLE' in contracts).toBe(false);
  });

  it('compares usable login IDs case-insensitively without NFC or whitespace folding', () => {
    const nfc = '가';
    const nfd = nfc.normalize('NFD');
    expect(samePersonLoginId('Alice@corp-a.test', 'alice@corp-b.test')).toBe(true);
    expect(samePersonLoginId('  ALICE@corp-a.test  ', 'alice')).toBe(true);
    expect(samePersonLoginId(`${nfc}@corp-a.test`, `${nfd}@corp-b.test`)).toBe(false);
    expect(samePersonLoginId('a  b@corp-a.test', 'a b@corp-b.test')).toBe(false);
    expect(samePersonLoginId('', '')).toBe(false);
    expect(samePersonLoginId(undefined, undefined)).toBe(false);
    expect(samePersonLoginId(`${PERSON_ID}@corp-a.test`, `${PERSON_ID}@corp-b.test`)).toBe(false);
  });
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

describe('disambiguateLabels and personLabel', () => {
  it('appends IDs for equal choices and leaves a lone choice, distinct choices, or a repeated ID unchanged', () => {
    expect(disambiguateLabels([])).toEqual([]);
    expect(disambiguateLabels([{ id: 'a', text: 'Kim' }])).toEqual(['Kim']);
    expect(
      disambiguateLabels([
        { id: 'a', text: 'Kim' },
        { id: 'b', text: 'Lee' },
      ]),
    ).toEqual(['Kim', 'Lee']);
    expect(
      disambiguateLabels([
        { id: 'a', text: 'Kim' },
        { id: 'a', text: 'Kim' },
      ]),
    ).toEqual(['Kim', 'Kim']);
    expect(
      disambiguateLabels([
        { id: 'a', text: 'Kim' },
        { id: 'b', text: 'Kim' },
      ]),
    ).toEqual(['Kim · a', 'Kim · b']);
  });

  it('resolves a choice equal to an already extended text and a three-way equal group without extending anyone twice', () => {
    const extendedMatch = disambiguateLabels([
      { id: 'a', text: 'Kim' },
      { id: 'b', text: 'Kim' },
      { id: 'c', text: 'Kim · a' },
    ]);
    expect(extendedMatch).toEqual([
      'Kim · a',
      'Kim · b',
      'Kim · a · c',
    ]);
    expect(extendedMatch[0]).not.toBe('Kim · a · a');

    const threeWay = disambiguateLabels([
      { id: 'a', text: 'Kim' },
      { id: 'b', text: 'Kim' },
      { id: 'c', text: 'Kim' },
    ]);
    expect(threeWay).toEqual([
      'Kim · a',
      'Kim · b',
      'Kim · c',
    ]);
  });

  it('resolves a five-choice chain across multiple rounds and terminates on non-conforming IDs', () => {
    const chain = [
      { id: 'a', text: 'Kim' },
      { id: 'b', text: 'Kim' },
      { id: 'c', text: 'Kim · a' },
      { id: 'd', text: 'Kim · a · c' },
      { id: 'e', text: 'Kim · a · c · d' },
    ];
    const resolved = disambiguateLabels(chain);
    expect(resolved).toEqual([
      'Kim · a',
      'Kim · b',
      'Kim · a · c',
      'Kim · a · c · d',
      'Kim · a · c · d · e',
    ]);
    expect(new Set(resolved).size).toBe(5);

    // Bounded loop exits even when an ID contains the separator outside the documented precondition.
    const nonConforming = disambiguateLabels([
      { id: 'y', text: 'T · x' },
      { id: 'q', text: 'T · x' },
      { id: 'x · y', text: 'T' },
      { id: 'p', text: 'T' },
    ]);
    expect(nonConforming).toHaveLength(4);
  });

  it('returns the same label per entry for every input permutation', () => {
    const threeChoice = [
      { id: 'a', text: 'Kim' },
      { id: 'b', text: 'Kim' },
      { id: 'c', text: 'Kim · a' },
    ];
    const expectedThree = new Map(
      disambiguateLabels(threeChoice).map((text, index) => [threeChoice[index]!.id, text]),
    );
    for (const perm of permutations(threeChoice)) {
      const actual = disambiguateLabels(perm);
      expect(actual).toEqual(perm.map((entry) => expectedThree.get(entry.id)));
    }

    const fiveChain = [
      { id: 'a', text: 'Kim' },
      { id: 'b', text: 'Kim' },
      { id: 'c', text: 'Kim · a' },
      { id: 'd', text: 'Kim · a · c' },
      { id: 'e', text: 'Kim · a · c · d' },
    ];
    const expectedFive = new Map(
      disambiguateLabels(fiveChain).map((text, index) => [fiveChain[index]!.id, text]),
    );
    for (const perm of permutations(fiveChain)) {
      const actual = disambiguateLabels(perm);
      expect(actual).toEqual(perm.map((entry) => expectedFive.get(entry.id)));
    }
  });

  it('compares by NFC and collapsed whitespace without altering the shown base text or folding case', () => {
    const spaced = disambiguateLabels([
      { id: 'a', text: 'Kim  Lee' },
      { id: 'b', text: 'Kim Lee' },
    ]);
    expect(spaced).toEqual([
      'Kim  Lee · a',
      'Kim Lee · b',
    ]);

    const nfc = '김민수';
    const nfd = nfc.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    const unicode = disambiguateLabels([
      { id: 'a', text: nfc },
      { id: 'b', text: nfd },
    ]);
    expect(unicode).toEqual([
      `${nfc} · a`,
      `${nfd} · b`,
    ]);

    // No case folding.
    expect(
      disambiguateLabels([
        { id: 'a', text: 'Kim' },
        { id: 'b', text: 'kim' },
      ]),
    ).toEqual(['Kim', 'kim']);
  });

  it('preserves multiple texts for the same ID regardless of order and resolves collisions across different IDs', () => {
    const mixed = [
      { id: 'uA', text: 'Kim Lee' },
      { id: 'uB', text: 'Kim  Lee' },
      { id: 'uB', text: 'Kim Park' },
      { id: 'uC', text: 'Kim Lee · uA' },
    ];
    expect(disambiguateLabels(mixed)).toEqual([
      'Kim Lee · uA',
      'Kim  Lee · uB',
      'Kim Park',
      'Kim Lee · uA · uC',
    ]);
    const reversed = [...mixed].reverse();
    expect(disambiguateLabels(reversed)).toEqual([
      'Kim Lee · uA · uC',
      'Kim Park',
      'Kim  Lee · uB',
      'Kim Lee · uA',
    ]);
    // Same ID with equal comparison keys across different raw texts does not collide with itself.
    expect(
      disambiguateLabels([
        { id: 'uA', text: 'Kim  Lee' },
        { id: 'uA', text: 'Kim Lee' },
      ]),
    ).toEqual(['Kim  Lee', 'Kim Lee']);
  });

  it('keeps personLabel as a thin wrapper over disambiguateLabels', () => {
    const among = [
      { userId: 'u1', displayName: 'Old Name', affiliation: 'Fab1' },
      { userId: 'u2', displayName: 'Kim', affiliation: 'Fab1' },
      { userId: 'u3', displayName: 'Kim (Fab1) · u1', affiliation: '' },
    ];
    expect(personLabel({ userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' }, among)).toBe('Kim (Fab1) · u1');
    expect(personLabel(among[2], [{ userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' }, among[1], among[2]])).toBe(
      'Kim (Fab1) · u1 · u3',
    );
    expect(personLabel({ userId: 'u1', displayName: 'Unique', affiliation: 'Fab2' }, among)).toBe('Unique (Fab2)');
  });

  it('disambiguates person choices with case-insensitive login-ID matching and no NFC or whitespace login folding', () => {
    const nfc = '가';
    const nfd = nfc.normalize('NFD');
    expect(
      disambiguatePersonLabels([
        { id: 'u1', displayName: '김민수', email: `${nfc}@corp-a.test` },
        { id: 'u2', displayName: '김민수', email: `${nfd}@corp-b.test` },
      ]),
    ).toEqual([
      `김민수 · ${nfc} · u1`,
      `김민수 · ${nfd} · u2`,
    ]);

    expect(
      disambiguatePersonLabels([
        { id: 'u1', displayName: '김민수', email: 'Alice@corp-a.test' },
        { id: 'u2', displayName: '김민수', email: 'alice@corp-b.test' },
      ]),
    ).toEqual([
      '김민수 · Alice@corp-a.test',
      '김민수 · alice@corp-b.test',
    ]);

    expect(
      disambiguatePersonLabels([
        { id: 'u1', displayName: '', email: 'Alice@corp-a.test' },
        { id: 'u2', displayName: '', email: 'alice@corp-b.test' },
      ]),
    ).toEqual([
      'Alice@corp-a.test',
      'alice@corp-b.test',
    ]);
  });

  it('matches disambiguateLabels across distinct, colliding, whitespace/NFD, separator, extended-text, and absent-member lists', () => {
    const baseText = (member: GroupMember): string => {
      const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
      const affiliation = personFallbackLabel({
        id: member.userId,
        displayName: member.affiliation,
        unavailableText: '',
      });
      return affiliation ? `${name} (${affiliation})` : name;
    };
    const nfcName = '김민수';
    const nfdName = nfcName.normalize('NFD');
    const lists: readonly (readonly GroupMember[])[] = [
      // distinct
      [
        { userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Lee', affiliation: 'Fab2' },
        { userId: 'u3', displayName: 'Park', affiliation: '' },
      ],
      // two equal names
      [
        { userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u3', displayName: 'Lee', affiliation: 'Fab2' },
      ],
      // three-way
      [
        { userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u3', displayName: 'Kim', affiliation: 'Fab1' },
      ],
      // double space
      [
        { userId: 'u1', displayName: 'Kim  Lee', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Kim Lee', affiliation: 'Fab1' },
        { userId: 'u3', displayName: 'Park', affiliation: '' },
      ],
      // NFD
      [
        { userId: 'u1', displayName: nfcName, affiliation: 'Fab1' },
        { userId: 'u2', displayName: nfdName, affiliation: 'Fab1' },
      ],
      // a name containing ·
      [
        { userId: 'u1', displayName: 'Kim · Park', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Kim · Park', affiliation: 'Fab1' },
        { userId: 'u3', displayName: 'Lee · Choi', affiliation: '' },
      ],
      // a name equal to another's extended text
      [
        { userId: 'u1', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u2', displayName: 'Kim', affiliation: 'Fab1' },
        { userId: 'u3', displayName: 'Kim (Fab1) · u1', affiliation: '' },
        { userId: 'u4', displayName: 'Kim (Fab1) · u1 · u3', affiliation: '' },
      ],
    ];
    const absentMembers: readonly GroupMember[] = [
      { userId: 'u-absent-distinct', displayName: 'Choi', affiliation: 'Fab9' },
      { userId: 'u-absent-kim', displayName: 'Kim', affiliation: 'Fab1' },
      { userId: 'u-absent-nfd', displayName: nfdName, affiliation: 'Fab1' },
      { userId: 'u-absent-dot', displayName: 'Kim · Park', affiliation: 'Fab1' },
      { userId: 'u-absent-ext', displayName: 'Kim (Fab1) · u1', affiliation: '' },
    ];

    for (const list of lists) {
      for (const member of [...list, ...absentMembers]) {
        const resolved = disambiguateLabels([
          ...list.map(other => ({ id: other.userId, text: baseText(other) })),
          { id: member.userId, text: baseText(member) },
        ]);
        const expected = resolved[resolved.length - 1];
        expect(personLabel(member, list)).toBe(expected);
      }
    }
  });
});
