// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, type MenuEntry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ColumnFilter, type ColumnFilterSpec } from '@ap/contracts';
import { useTableUrlState, TableUrlWarning } from '../tableUrlWarning';
import type { LegacyFilterKey, TableFilterOption } from '../tableFilterUrl';
import type { TableUrlState } from '../PlatformDataTable';

afterEach(cleanup);

const menu: MenuEntry = {
  id: 'home', path: '/list', primary: true, group: groupId('overview'), label: { ko: '목록', en: 'List' }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management',
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: ['sort', 'page', 'q', 'filter', 'status', 'maker'], repeatedPageKeys: ['filter'], hiddenPageKeys: ['filter'],
};
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }], menus: [menu] });
const session = testSession(['platform:view']);

const specs: Record<string, ColumnFilterSpec> = {
  name: { kind: 'text' },
  size: { kind: 'number' },
  status: { kind: 'enum', options: [{ value: 'active', label: '사용' }, { value: 'retired', label: '폐기' }] },
  maker: { kind: 'text' },
};
const legacy: LegacyFilterKey[] = [
  { key: 'status', toFilter: raw => raw === 'active' || raw === 'retired' ? { id: 'status', op: 'in', value: [raw] } : null },
  { key: 'maker', toFilter: raw => raw === '' ? null : { id: 'maker', op: 'equals', value: raw } },
];
const filtersOption = { key: 'filter', specs, labels: { name: '이름', size: '크기', status: '상태', maker: '제조사' }, legacy };

let latest: ReturnType<typeof useTableUrlState> | null = null;
let pagesSeen: string[] = [];
let latestPlatform: ReturnType<typeof usePlatform> | null = null;
function Capture() { latestPlatform = usePlatform(); return null; }
function Probe({ withFilters = true, option = filtersOption }: { withFilters?: boolean; option?: TableFilterOption }) {
  latest = useTableUrlState(['name', 'size'], withFilters ? { filters: option } : undefined);
  const { pageParams } = latestPlatform!;
  pagesSeen = pageParams('filter');
  return latest.invalid ? <TableUrlWarning sentences={latest.sentences} recoverKeys={latest.recoverKeys} cause={latest.cause} /> : <span data-testid="state">{latest.urlState ? 'controlled' : 'none'}</span>;
}

function mount(search: string, withFilters = true, state: unknown = null, option: TableFilterOption = filtersOption) {
  window.history.replaceState(state, '', `/list${search}`);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Capture /><Probe withFilters={withFilters} option={option} /></PlatformProvider></I18nProvider>);
}
const params = () => new URLSearchParams(window.location.search);
type Change = Parameters<NonNullable<TableUrlState['onChange']>>[0];
const change = (next: Change, reason: 'user' | 'reset' | 'clamp' = 'user') => act(() => latest!.urlState!.onChange(next, reason));

describe('useTableUrlState filters option (ADR-0105)', () => {
  it('reads the repeated hidden key through the codec and exposes the filters', () => {
    mount('?v=1&sort=size:desc&page=3', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:한글:콤마'], ['filter', 'size:between:1~5']] } });
    expect(latest!.urlState!.filters).toEqual<ColumnFilter[]>([{ id: 'name', op: 'contains', value: '한글:콤마' }, { id: 'size', op: 'between', value: [1, 5] }]);
    expect(latest!.urlState).toMatchObject({ page: 3, sorting: [{ id: 'size', desc: true }] });
    expect(latest!.invalid).toBe(false);
  });

  it('a filter change is one setPage: encoded conditions (one value each) and page reset, sort kept, one history entry', () => {
    mount('?v=1&sort=size:desc&page=3&q=x');
    const before = window.history.length;
    change({ page: null, sorting: [{ id: 'size', desc: true }], filters: [{ id: 'name', op: 'contains', value: 'a:b,c~d' }, { id: 'size', op: 'isNotEmpty' }] });
    expect(window.history.length - before).toBe(1);
    expect(pagesSeen).toEqual(['name:contains:a:b,c~d', 'size:isNotEmpty']);
    expect(latest!.urlState!.filters).toEqual([{ id: 'name', op: 'contains', value: 'a:b,c~d' }, { id: 'size', op: 'isNotEmpty' }]);
    expect(params().get('page')).toBeNull();
    expect(params().get('sort')).toBe('size:desc');
    expect(params().get('q')).toBe('x');
    expect(params().has('filter')).toBe(false); // hidden: not in the address
  });

  it('an empty list removes the key; sort/page/clamp writes without filters leave the conditions alone', () => {
    mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:a']] } });
    change({ page: 2, sorting: [] });
    expect(pagesSeen).toEqual(['name:contains:a']);
    change({ page: null, sorting: [], filters: [] }, 'reset');
    expect(pagesSeen).toEqual([]);
    expect(latest!.urlState!.filters).toEqual([]);
  });

  it('rewrites present legacy keys into the filter key once, with replace, and removes them', () => {
    const before = window.history.length;
    mount('?v=1&status=active&maker=%EC%82%BC%EC%84%B1&q=x');
    expect(window.history.length).toBe(before);
    expect(params().has('status')).toBe(false);
    expect(params().has('maker')).toBe(false);
    expect(params().get('q')).toBe('x');
    expect(pagesSeen).toEqual(['status:in:active', 'maker:equals:삼성']);
    expect(latest!.urlState!.filters).toEqual([{ id: 'status', op: 'in', value: ['active'] }, { id: 'maker', op: 'equals', value: '삼성' }]);
  });

  it('merges a legacy key after existing conditions', () => {
    mount('?v=1&status=retired', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:a']] } });
    expect(pagesSeen).toEqual(['name:contains:a', 'status:in:retired']);
  });

  describe('invalid state', () => {
    it.each([
      ['malformed condition', '?v=1', [['filter', 'name']], ['“name”']],
      ['undeclared field', '?v=1', [['filter', 'ghost:contains:x']], ['ghost 조건 “ghost:contains:x”']],
      ['op not allowed for the kind', '?v=1', [['filter', 'name:gt:3']], ['이름 조건 “name:gt:3”']],
      ['two conditions on one field', '?v=1', [['filter', 'name:contains:a'], ['filter', 'name:equals:b']], ['이름 조건 “name:equals:b”']],
      ['unconvertible legacy value', '?v=1&status=nope', [], ['상태 조건 “nope”']],
      ['legacy key against a condition on the same field', '?v=1&maker=x', [['filter', 'maker:contains:y']], ['제조사 조건 “x”']],
    ])('%s: urlState undefined, one ADR-0034 sentence, no key=value', (_name, search, pairs, fragments) => {
      mount(search, true, pairs.length ? { apHidden: { v: 1, pairs } } : null);
      expect(latest!.urlState).toBeUndefined();
      expect(latest!.invalid).toBe(true);
      expect(latest!.sentences).toHaveLength(1);
      for (const fragment of fragments) expect(latest!.sentences[0]).toContain(fragment);
      expect(latest!.sentences[0]).toContain('쓸 수 없는 필터입니다');
      expect(latest!.sentences[0]).not.toMatch(/filter=|status=|maker=/);
      expect(screen.getByRole('alert')).toBeTruthy();
    });

    it('names the generic field for a cap', () => {
      const pairs = Array.from({ length: 21 }, (_, i) => ['filter', `name${i}:contains:x`]);
      mount('?v=1', true, { apHidden: { v: 1, pairs } });
      expect(latest!.sentences).toEqual([expect.stringMatching(/^필터 조건 “name20:contains:x”/)]);
    });

    it.each(['constructor', '__proto__', 'toString'])('uses the typed field name for prototype key %s while declared labels still apply', field => {
      mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', `${field}:contains:x`]] } });
      expect(latest!.invalid).toBe(true);
      expect(latest!.sentences).toEqual([expect.stringMatching(new RegExp(`^${field} 조건 “${field}:contains:x”`))]);
      expect(latest!.sentences[0]).not.toMatch(/function |\[object Object\]/);
      cleanup();
      mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', 'name:gt:3']] } });
      expect(latest!.sentences).toEqual([expect.stringMatching(/^이름 조건 “name:gt:3”/)]);
    });

    it('Reset clears only the filter key and the legacy keys: sort, page and q stay', () => {
      mount('?v=1&sort=size:desc&page=2&q=x&maker=', true, { apHidden: { v: 1, pairs: [['filter', 'ghost:contains:x']] } });
      expect(latest!.recoverKeys).toEqual(['filter', 'status', 'maker']);
      const before = window.history.length;
      fireEvent.click(screen.getByRole('button', { name: '초기화' }));
      expect(window.history.length - before).toBeLessThanOrEqual(1);
      expect(pagesSeen).toEqual([]);
      expect(params().has('maker')).toBe(false);
      expect(params().get('sort')).toBe('size:desc');
      expect(params().get('page')).toBe('2');
      expect(params().get('q')).toBe('x');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a bad sort alone keeps the conditions; both bad shows both sentences and clears all bad keys', () => {
      mount('?v=1&sort=nope&page=2', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:a']] } });
      expect(latest!.recoverKeys).toEqual(['sort', 'page']);
      fireEvent.click(screen.getByRole('button', { name: '초기화' }));
      expect(pagesSeen).toEqual(['name:contains:a']);
      cleanup();
      mount('?v=1&sort=nope', true, { apHidden: { v: 1, pairs: [['filter', 'ghost:contains:a']] } });
      expect(latest!.sentences).toHaveLength(2);
      expect(latest!.recoverKeys).toEqual(['sort', 'page', 'filter', 'status', 'maker']);
      fireEvent.click(screen.getByRole('button', { name: '초기화' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(pagesSeen).toEqual([]);
    });
  });

  describe('values the Kernel address guard would refuse if the codec wrote them raw (backslash, #, //, control characters)', () => {
    const HOSTILE = ['a\\b', 'a#b', 'a//b', 'http://x/y', 'a~b', '100%', '%7E', 'tab\there\u0001', '한글 \\ # // ~ %'];
    it.each(HOSTILE)('writes and reads back the text value %j through the real provider, one history entry, then a page change keeps it', value => {
      mount('?v=1&sort=size:desc&page=3');
      const before = window.history.length;
      const filters: ColumnFilter[] = [{ id: 'name', op: 'contains', value }, { id: 'status', op: 'in', value: [value, `x${value}`] }, { id: 'size', op: 'gte', value: 2 }];
      change({ page: null, sorting: [{ id: 'size', desc: true }], filters });
      expect(window.history.length - before).toBe(1);
      expect(latest!.invalid).toBe(false);
      expect(latest!.urlState!.filters).toEqual(filters);
      change({ page: 2, sorting: [{ id: 'size', desc: true }] });
      expect(params().get('page')).toBe('2');
      expect(latest!.urlState!.filters).toEqual(filters);
    });

    it('a legacy rewrite whose value needs an escape lands in the filter key', () => {
      mount('?v=1&maker=' + encodeURIComponent('a\\b#c//d~e'));
      expect(params().has('maker')).toBe(false);
      expect(latest!.urlState!.filters).toEqual([{ id: 'maker', op: 'equals', value: 'a\\b#c//d~e' }]);
    });
  });

  describe('requires is judged on the merged set (legacy aliases included)', () => {
    const specs2: Record<string, ColumnFilterSpec> = {
      name: { kind: 'text' },
      maker: { kind: 'text', requires: ['name'] },
      child: { kind: 'text', requires: ['maker'] },
    };
    const option2: TableFilterOption = { key: 'filter', specs: specs2, legacy: [{ key: 'maker', toFilter: raw => ({ id: 'maker', op: 'equals', value: raw }) }] };

    it('a new condition whose dependency is supplied by a legacy key is accepted', () => {
      mount('?v=1&maker=p', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:n'], ['filter', 'child:contains:x']] } }, option2);
      expect(latest!.invalid).toBe(false);
      expect(latest!.urlState!.filters!.map(f => f.id)).toEqual(['name', 'child', 'maker']);
    });

    it('a legacy condition whose dependency is a new condition is accepted', () => {
      mount('?v=1&maker=p', true, { apHidden: { v: 1, pairs: [['filter', 'name:contains:n']] } }, option2);
      expect(latest!.invalid).toBe(false);
      expect(latest!.urlState!.filters!.map(f => f.id)).toEqual(['name', 'maker']);
    });

    it('still refuses a dependency nobody supplies, naming the offending raw value', () => {
      mount('?v=1&maker=p', true, null, option2);
      expect(latest!.invalid).toBe(true);
      expect(latest!.filterRead).toEqual({ ok: false, problems: [{ reason: 'requires-unmet', field: 'maker', raw: 'p' }] });
      cleanup();
      mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', 'child:contains:x']] } }, option2);
      expect(latest!.filterRead).toEqual({ ok: false, problems: [{ reason: 'requires-unmet', field: 'child', raw: 'child:contains:x' }] });
    });
  });

  describe('rejection names the cause', () => {
    it.each([
      ['malformed', '?v=1', [['filter', 'name']], '조건을 읽을 수 없습니다'],
      ['undeclared-field', '?v=1', [['filter', 'ghost:contains:x']], '이 화면에 없는 항목입니다'],
      ['op-not-allowed', '?v=1', [['filter', 'name:gt:3']], '쓸 수 없는 조건 방식입니다'],
      ['bad-value', '?v=1', [['filter', 'size:gt:abc']], '값의 형식이 맞지 않습니다'],
      ['duplicate-field', '?v=1', [['filter', 'name:contains:a'], ['filter', 'name:equals:b']], '조건이 둘 이상 있습니다'],
      ['legacy-invalid', '?v=1&status=nope', [], '바꿀 수 없습니다'],
      ['too-many-conditions', '?v=1', Array.from({ length: 21 }, (_, i) => ['filter', `name${i}:contains:x`]), '조건은 20개까지'],
    ])('%s: the sentence keeps the recovery and adds the cause', (_reason, search, pairs, cause) => {
      mount(search, true, pairs.length ? { apHidden: { v: 1, pairs } } : null);
      expect(latest!.sentences).toHaveLength(1);
      expect(latest!.sentences[0]).toContain(cause);
      expect(latest!.sentences[0]).toContain('조건을 초기화하세요');
      expect(latest!.sentences[0]).not.toMatch(/requires-unmet|bad-value|op-not-allowed|malformed|undeclared/);
    });
  });

  describe('without the option (opt-out)', () => {
    it('adds no filters to urlState, no filterRead, the same sort/page patch and the default recovery', () => {
      mount('?v=1&sort=size:desc&page=2&q=x&status=active', false, { apHidden: { v: 1, pairs: [['filter', 'ghost:contains:x']] } });
      expect(latest!.urlState).toEqual({ page: 2, sorting: [{ id: 'size', desc: true }], onChange: expect.any(Function) });
      expect(latest!.filterRead).toBeNull();
      expect(latest!.recoverKeys).toEqual(['sort', 'page']);
      change({ page: 3, sorting: [] });
      expect(params().get('page')).toBe('3');
      expect(params().get('status')).toBe('active'); // legacy keys are not read or rewritten
      expect(pagesSeen).toEqual(['ghost:contains:x']);
    });

    it('a filters field on onChange is ignored without the option', () => {
      mount('?v=1', false);
      change({ page: null, sorting: [], filters: [{ id: 'name', op: 'contains', value: 'a' }] });
      expect(pagesSeen).toEqual([]);
    });
  });
});

describe('warning title names the actual cause (#1217 UX-2)', () => {
  it.each([
    ['only a filter', '?v=1', [['filter', 'ghost:contains:x']], 'filter', '필터 값이 올바르지 않습니다'],
    ['only sort/page', '?v=1&sort=nope', [], 'sortPage', '정렬·페이지 값이 올바르지 않습니다'],
    ['both', '?v=1&page=0', [['filter', 'ghost:contains:x']], 'both', '정렬·페이지·필터 값이 올바르지 않습니다'],
  ])('%s', (_name, search, pairs, cause, title) => {
    mount(search, true, pairs.length ? { apHidden: { v: 1, pairs } } : null);
    expect(latest!.cause).toBe(cause);
    const heading = screen.getByRole('alert').textContent!;
    expect(heading).toContain(title);
    if (cause === 'filter') expect(heading).not.toContain('정렬·페이지');
    if (cause === 'sortPage') expect(heading).not.toContain('필터 값이');
  });
});

describe('legacy keys that are the two ends of one range field', () => {
  const at: ColumnFilterSpec = { kind: 'instant', ops: ['between'] };
  const end = (key: string, side: 'from' | 'to'): LegacyFilterKey => ({ key, toFilter: raw => ({ id: 'at', op: 'between', value: { [side]: raw } }) });
  const option: TableFilterOption = { key: 'filter', specs: { at }, legacy: [end('status', 'from'), end('maker', 'to')] };
  const A = '2026-09-26T02:00:00.000Z';
  const B = '2026-09-26T03:00:00.000Z';

  it('merge into one condition and are rewritten away', () => {
    mount(`?v=1&status=${A}&maker=${B}`, true, null, option);
    expect(latest!.urlState!.filters).toEqual([{ id: 'at', op: 'between', value: { from: A, to: B } }]);
    expect(params().has('status')).toBe(false);
    expect(params().has('maker')).toBe(false);
  });

  it('one end alone stays an open range', () => {
    mount(`?v=1&maker=${B}`, true, null, option);
    expect(latest!.urlState!.filters).toEqual([{ id: 'at', op: 'between', value: { to: B } }]);
  });

  it('a clash with a new-key condition on the same field is still a problem', () => {
    mount(`?v=1&status=${A}`, true, { apHidden: { v: 1, pairs: [['filter', `at:between:${A}~`]] } }, option);
    expect(latest!.invalid).toBe(true);
  });
});

describe('useTableUrlState filters: range order and the page value check', () => {
  const withRange: TableFilterOption = { ...filtersOption, specs: { ...specs, at: { kind: 'instant' }, day: { kind: 'date' } }, labels: { at: '시각', day: '날짜' } };
  const A = '2026-09-26T02:00:00.000Z';
  const B = '2026-09-26T03:00:00.000Z';
  it.each([
    ['a reversed instant window', `at:between:${B}~${A}`],
    ['an equal instant window', `at:between:${A}~${A}`],
    ['an equal date window', 'day:between:2026-01-05~2026-01-05'],
    ['a reversed date window', 'day:between:2026-01-06~2026-01-05'],
    ['a reversed number range', 'size:between:5~1'],
  ])('%s is a filter problem', (_name, raw) => {
    mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', raw]] } }, withRange);
    expect(latest!.invalid).toBe(true);
    expect(latest!.urlState).toBeUndefined();
  });

  it('keeps a forward window and one-ended windows', () => {
    mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', `at:between:${A}~${B}`], ['filter', 'day:between:2026-01-05~']] } }, withRange);
    expect(latest!.invalid).toBe(false);
  });

  it('a legacy window whose two old keys are reversed is a problem, not a repair', () => {
    const option: TableFilterOption = { ...withRange, legacy: [
      { key: 'status', toFilter: raw => ({ id: 'at', op: 'between', value: { from: raw } }) },
      { key: 'maker', toFilter: raw => ({ id: 'at', op: 'between', value: { to: raw } }) },
    ] };
    mount(`?status=${B}&maker=${A}`, true, null, option);
    expect(latest!.invalid).toBe(true);
    expect(latest!.sentences.join(' ')).toContain('시각');
  });

  it('the page value check refuses a condition the codec accepts, with its field, raw value and reason', () => {
    const validate = (f: ColumnFilter) => (f.id === 'maker' && f.op === 'equals' && f.value.includes(' ') ? { ko: '공백 없이 쓰세요.', en: 'No spaces.' } : null);
    mount('?v=1', true, { apHidden: { v: 1, pairs: [['filter', 'maker:equals:a b']] } }, { ...filtersOption, validate });
    expect(latest!.invalid).toBe(true);
    expect(latest!.sentences.join(' ')).toContain('제조사');
    expect(latest!.sentences.join(' ')).toContain('a b');
    expect(latest!.sentences.join(' ')).toContain('공백 없이 쓰세요.');
    expect(latest!.recoverKeys).toEqual(expect.arrayContaining(['filter']));
  });

  it('exposes the check on urlState for the editor, and its absence leaves the codec unchanged', () => {
    const validate = () => null;
    mount('?v=1', true, null, { ...filtersOption, validate });
    expect(latest!.urlState!.validate).toBe(validate);
    cleanup();
    mount('?v=1', true, null, filtersOption);
    expect(latest!.urlState!.validate).toBeUndefined();
  });
});
