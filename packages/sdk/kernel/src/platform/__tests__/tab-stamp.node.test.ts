import { describe, expect, it } from 'vitest';
import { isRecord } from '@ap/contracts';
import { enterPane } from '../../links/detail-expansion';
import { readPaneScreen } from '../../host';
import type { PaneScreen } from '../PaneProviders';
import { applySideEdit, besideOf, cellOf, newSideId, normalizeSides, readTabStamp, sameSide, sidesChange, withTabStamp, type SideScreen, type TabStamp } from '../tab-stamp';

const s = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const first = s('first', '?v=1&q=a');
const second = s('second', '?v=1&q=b');
const third = s('third', '?v=1&q=c');
const entry = (side: unknown[]) => ({ apIdx: 1, apTab: { v: 1, owner: 'owner-1', tab: 'tab-a', side, step: 'e1' } });

// Frozen copy of the old reader and writer at git HEAD before #4523 side-screen ids (section 3).
const oldIsSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string'
  && typeof value.query === 'string' && (value.query === '' || value.query.startsWith('?'))
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

function oldReadScreen(stored: PaneScreen): PaneScreen {
  const screen = { ...stored, query: enterPane(stored.query) };
  if (screen.carried === undefined) return screen;
  const { carried, ...rest } = screen as Omit<PaneScreen, 'carried'> & { carried: unknown };
  const before = isRecord(carried) && isRecord(carried.before) ? carried.before : null;
  const isEnd = (end: unknown): end is string | null => end === null || typeof end === 'string';
  return isRecord(carried) && typeof carried.menuId === 'string' && before && isEnd(before.from) && isEnd(before.to)
    ? { ...rest, carried: { menuId: carried.menuId, before: { from: before.from, to: before.to } } } : rest;
}

type OldTabStamp = { owner: string; tab: string; side: readonly PaneScreen[]; step?: string };

function oldReadTabStamp(state: unknown): OldTabStamp | undefined {
  if (!isRecord(state)) return;
  const field = state.apTab;
  if (!isRecord(field) || field.v !== 1 || typeof field.owner !== 'string' || typeof field.tab !== 'string' || field.tab === '') return;
  if (!Array.isArray(field.side)) return;
  const side: unknown[] = [...field.side];
  if (!side.every(oldIsSideScreen)) return;
  return { owner: field.owner, tab: field.tab, side: side.map(oldReadScreen), ...(typeof field.step === 'string' && field.step !== '' && { step: field.step }) };
}

const oldBesideOf = (stamp: OldTabStamp | undefined): PaneScreen | null => stamp?.side[0] ?? null;

function oldStampFor(shown: OldTabStamp | undefined, { tab, side = tab?.side }: { tab?: OldTabStamp; side?: readonly PaneScreen[] }, hasMenu: boolean): OldTabStamp | undefined {
  const base = tab ?? shown;
  const stamp = base && side ? { ...base, side: side.map(screen => ({ ...screen, query: enterPane(screen.query) })) } : base;
  return !stamp || hasMenu || stamp.side.length === 0 ? stamp : { ...stamp, side: [] };
}

describe('tab-stamp side screen ids (2.8)', () => {
  it('round trips a promoted legacy side id and reserves it when opening another side', () => {
    const stamp = { ...readTabStamp(entry([]))!, first: 'side' };
    const side = applySideEdit(stamp.side, { do: 'open', id: 'new', over: null, screen: second }, stamp.first);
    expect(side).not.toBe('refused');
    expect(readTabStamp(withTabStamp(null, { ...stamp, side: side as SideScreen[] }))).toEqual({ ...stamp, side });
  });

  it('reserves the first id when normalizing fallback side ids', () => {
    const state = entry([{ ...first, id: 'explicit' }, second, third]);
    expect(readTabStamp({ ...state, apTab: { ...state.apTab, first: 'side-2' } })).toMatchObject({
      first: 'side-2', side: [{ id: 'explicit' }, { id: 'side' }, { id: 'side-3' }],
    });
  });

  it.each([123, '', 'side', 'explicit'])('drops invalid or conflicting first field %s alone', invalid => {
    const state = entry([first, { ...second, id: 'explicit' }]);
    expect(readTabStamp({ ...state, apTab: { ...state.apTab, first: invalid } })).toEqual(readTabStamp(state));
  });
  it.each<{ name: string; raw: unknown[]; ids: string[] }>([
    { name: 'one without id', raw: [first], ids: ['side'] },
    { name: 'two without id', raw: [first, second], ids: ['side', 'side-2'] },
    { name: 'position name taken by earlier item', raw: [{ ...first, id: 'side-2' }, second], ids: ['side-2', 'side'] },
    { name: 'repeated position name', raw: [{ ...first, id: 'side-2' }, { ...second, id: 'side-2' }], ids: ['side-2', 'side'] },
    { name: 'repeated default name', raw: [{ ...first, id: 'side' }, { ...second, id: 'side' }], ids: ['side', 'side-2'] },
    { name: 'missing before explicit side', raw: [first, { ...second, id: 'side' }], ids: ['side', 'side-2'] },
    { name: 'explicit side at a later position', raw: [{ ...first, id: 'x' }, { ...second, id: 'side' }], ids: ['x', 'side'] },
    { name: 'empty, non-string, null and repeated ids', raw: [
      { ...first, id: '' }, { ...second, id: 123 }, { ...third, id: null }, { ...first, id: 'x' }, { ...second, id: 'x' },
    ], ids: ['side', 'side-2', 'side-3', 'x', 'side-4'] },
  ])('assigns deterministic unique ids for $name and preserves them on round-trip', ({ raw, ids }) => {
    const read = readTabStamp(entry(raw));
    expect(read?.side.map(item => item.id)).toEqual(ids);
    for (const item of read!.side) expect('id' in item.screen).toBe(false);
    // Reading the same input again yields the same ids.
    expect(readTabStamp(entry(raw))?.side.map(item => item.id)).toEqual(ids);
    // Writing then reading back preserves every id.
    const written = withTabStamp({ apIdx: 1 }, read);
    expect(readTabStamp(written)).toEqual(read);
  });

  it('writes id "side" when it is at a later position so it does not read back as side-2', () => {
    const stamp: TabStamp = { owner: 'owner-1', tab: 'tab-a', side: [{ id: 'side-2', screen: first }, { id: 'side', screen: second }], step: 'e1' };
    const written = withTabStamp({}, stamp) as { apTab: { side: Record<string, unknown>[] } };
    expect(written.apTab.side[0]).toEqual({ ...first, id: 'side-2' });
    expect(written.apTab.side[1]).toEqual({ ...second, id: 'side' });
    expect(readTabStamp(written)?.side).toEqual(stamp.side);
  });

  it('drops the whole stamp for a malformed screen or another version, never for a bad id', () => {
    expect(readTabStamp(entry([first, { menuId: 42 }]))).toBeUndefined();
    expect(readTabStamp({ apTab: { v: 2, owner: 'owner-1', tab: 'tab-a', side: [first] } })).toBeUndefined();
    expect(readTabStamp(entry([{ ...first, id: { bad: true } }]))?.side).toEqual([{ id: 'side', screen: first }]);
  });

  it('compares ids in order in sameSide, keeps besideOf as the first screen, and names what changed by id', () => {
    const a: SideScreen[] = [{ id: 'side', screen: first }, { id: 'b', screen: second }];
    const b: SideScreen[] = [{ id: 'side', screen: first }, { id: 'c', screen: second }];
    const reordered: SideScreen[] = [{ id: 'b', screen: second }, { id: 'side', screen: first }];
    expect(sameSide(a, [{ id: 'side', screen: { ...first } }, { id: 'b', screen: { ...second } }])).toBe(true);
    expect(sameSide(a, b)).toBe(false);
    expect(sameSide(a, reordered)).toBe(false);
    const stampA: TabStamp = { owner: 'o', tab: 'a', side: a };
    const stampB: TabStamp = { owner: 'o', tab: 'a', side: b };
    expect(besideOf(stampA)).toEqual(first);
    expect(besideOf(undefined)).toBeNull();
    expect(sidesChange(stampA, stampA)).toBeUndefined();
    expect(sidesChange(stampA, { ...stampA, side: reordered })).toBeUndefined();
    expect(sidesChange(stampA, stampB)).toEqual([{ id: 'b', from: second, to: null }, { id: 'c', from: null, to: second }]);
  });

  it('normalizes mixed PaneScreen and { id?, screen } lists with unique ids', () => {
    expect(normalizeSides([first, { id: 'side', screen: second }, { id: '', screen: third }, { id: 'k', screen: first }])).toEqual([
      { id: 'side', screen: first },
      { id: 'side-2', screen: second },
      { id: 'side-3', screen: third },
      { id: 'k', screen: first },
    ]);
  });
});

describe('compatibility baseline and frozen old reader/writer (section 3)', () => {
  it('writes the exact bytes of today for a one-screen entry with id side', () => {
    const today = { apIdx: 1, apTab: { v: 1, owner: 'owner-1', tab: 'tab-a', side: [first], step: 'e1' } };
    const stamp: TabStamp = { owner: 'owner-1', tab: 'tab-a', side: [{ id: 'side', screen: first }], step: 'e1' };
    const written = withTabStamp({ apIdx: 1 }, stamp);
    expect(JSON.stringify(written)).toBe(JSON.stringify(today));
  });

  it('lets the frozen old reader read a three-screen entry as its first screen and matches section 3 for old writes', () => {
    const three: TabStamp = {
      owner: 'owner-1', tab: 'tab-a', step: 'e1',
      side: [{ id: 'side', screen: first }, { id: 'x', screen: second }, { id: 'y', screen: third }],
    };
    const encoded = withTabStamp({ apIdx: 1 }, three);

    // Old reader sees the first screen.
    const oldRead = oldReadTabStamp(encoded);
    expect(oldRead).toBeDefined();
    expect(oldBesideOf(oldRead)).toEqual(first);

    // Old code writes the first screen: keeps the whole list with ids.
    const afterFirstScreen = oldStampFor(oldRead, {}, true);
    const reEncodedFirst = { apTab: { v: 1, ...afterFirstScreen } };
    expect(readTabStamp(reEncodedFirst)?.side).toEqual(three.side);

    // Old code writes the side screen: drops others and loses the written screen's custom id (becomes 'side').
    const edited = s('second', '?v=1&q=edited');
    const afterSideWrite = oldStampFor(oldRead, { side: [edited] }, true);
    expect(readTabStamp({ apTab: { v: 1, ...afterSideWrite } })?.side).toEqual([{ id: 'side', screen: edited }]);

    // Old code closes the side screen: all screens go.
    const afterClose = oldStampFor(oldRead, { side: [] }, true);
    expect(readTabStamp({ apTab: { v: 1, ...afterClose } })?.side).toEqual([]);

    // Old code returns by a tab card: one screen without id.
    const afterTabReturn = oldStampFor(oldRead, { tab: { owner: 'owner-1', tab: 'tab-b', side: [first] } }, true);
    expect(readTabStamp({ apTab: { v: 1, ...afterTabReturn } })?.side).toEqual([{ id: 'side', screen: first }]);
  });
});

it.each([{ tab: 'origin', side: 'chart' }, { tab: 'origin', side: 7 }])('keeps a stored side screen when a development build included a record pointer', home => {
  expect(readTabStamp(entry([{ ...first, home }]))?.side).toEqual([{ id: 'side', screen: first }]);
});

it('reads stored screens with the public unary callback and drops every home', () => {
  const home = { tab: 'callback-source', side: null };
  const screens = [{ ...first, home }, { ...second, home }];
  expect(screens.map(readPaneScreen)).toEqual([first, second]);
});

describe('the cell in the id of a side screen', () => {
  const open = (sides: readonly SideScreen[], id: string, over: string | null, screen = third) => applySideEdit(sides, { do: 'open', id, over, screen }) as SideScreen[];
  const ids = (sides: readonly SideScreen[]) => sides.map(({ id }) => id);
  const pair: SideScreen[] = [{ id: 'side~s1', screen: first }, { id: 's2', screen: second }];

  it('is taken over by a screen opened there, and is a new one beside others', () => {
    expect(ids(open(pair, 's9', 'side~s1'))).toEqual(['side~s9', 's2']);
    expect(ids(open(pair, 's9', 's2'))).toEqual(['side~s1', 's2~s9']);
    // The same menu at the same path values stays the screen it is.
    expect(ids(open(pair, 's9', 's2', { ...second, query: '?v=1' }))).toEqual(['side~s1', 's2']);
    expect(ids(open(pair, 's9', null))).toEqual(['side~s1', 's2', 's9']);
    expect(ids(open(pair, 's9', 'gone'))).toEqual(['side~s1', 's2', 's9']);
    expect(ids(open([], 's9', null))).toEqual(['side~s9']);
    expect(ids(open([], 's9', 'gone'))).toEqual(['side~s9']);
  });

  it('does not make the id longer, however often a screen is opened there', () => {
    let sides: readonly SideScreen[] = pair;
    for (let i = 10; i < 60; i += 1) sides = open(sides, `s${i}`, sides[1]!.id, i % 2 ? first : third);
    expect(ids(sides)).toEqual(['side~s1', 's2~s59']);
  });

  it('is never shared by two screens of a list, whatever is opened and closed', () => {
    let seed = 7;
    const next = (below: number) => { seed = (seed * 16807) % 2147483647; return seed % below; };
    let sides: SideScreen[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const at = sides[next(Math.max(sides.length, 1))]?.id ?? null;
      const [does, screen] = [next(3), [first, second, third][next(3)]!];
      if (does === 0 && at !== null) sides = applySideEdit(sides, { do: 'close', id: at }) as SideScreen[];
      else if (does === 1 || sides.length < 7) sides = open(sides, newSideId(), does === 1 ? at : null, screen);
      expect(new Set(ids(sides).map(cellOf)).size).toBe(sides.length);
    }
  });

  it.each<[string, unknown[], string[]]>([
    ['two of one cell', ['side~a', 'side~b', 'side'], ['side~a', 'side-2', 'side-3']],
    ['no name of a cell, or nothing after it', ['~a', '~b', 'x~', 'x'], ['~a', 'side', 'x~', 'side-2']],
    ['more than one mark', ['x~a~b', 'y~~', 'toString'], ['x~a~b', 'y~~', 'toString']],
    ['no id', [undefined, 'side~a', '', 4], ['side', 'side-2', 'side-3', 'side-4']],
  ])('keeps every screen in its order for ids from outside: %s', (_name, given, expected) => {
    const screens = given.map((_, i) => s(`m${i}`));
    const read = readTabStamp(entry(screens.map((screen, i) => ({ ...screen, id: given[i] }))))!.side;
    expect([ids(read), read.map(({ screen }) => screen)]).toEqual([expected, screens]);
    expect(normalizeSides(screens.map((screen, i) => ({ id: given[i] as string, screen })))).toEqual(read);
  });

  // Frozen from v0.69.1: how the released version gives the screens of an entry their ids.
  const releasedIds = (raws: readonly unknown[]) => {
    const taken = new Set<string>();
    return raws.map(raw => {
      let id = typeof raw === 'string' && raw !== '' && !taken.has(raw) ? raw : 'side';
      for (let i = 2; taken.has(id); i += 1) id = `side-${i}`;
      taken.add(id);
      return id;
    });
  };
  it('reads the entries of the released version as they are, which reads the new ones so too', () => {
    const released = ['side', 's4k2', 'side-2'];
    expect(ids(readTabStamp(entry([first, { ...second, id: 's4k2' }, { ...third, id: 'side-2' }]))!.side)).toEqual(released);
    const written = withTabStamp({}, { owner: 'owner-1', tab: 'tab-a', side: open(pair, 's9', 's2') }) as { apTab: { side: { id?: unknown }[] } };
    expect(releasedIds(written.apTab.side.map(({ id }) => id))).toEqual(['side~s1', 's2~s9']);
  });
});
