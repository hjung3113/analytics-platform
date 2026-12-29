import { describe, expect, it, vi } from 'vitest';
import type { TableViewState } from '@ap/contracts';
import { createOpenRecords } from '../open-view';
import { createOpenings, deriveTableGroups, matchOpening, type Opening } from '../opening';

const groups = (basis: string, label: string, members: string[] = ['a']): TableViewState => ({
  groups: { basis, items: [{ id: 'G1', label, members }] },
});
const declared: TableViewState = {};

const base = {
  tab: 'tab-1',
  viewId: 'view-1',
  scopeId: 'scope-a',
  revision: 1,
  sourceVersion: 1,
  source: { t1: groups('B1', 'From View') },
};

describe('openings in OpenRecords (O1–O10)', () => {
  it('O1: open creates a fresh opening from the accepted view and notifies only that place', () => {
    const records = createOpenRecords();
    const onP1 = vi.fn();
    const onP2 = vi.fn();
    records.openings.subscribe('p1', onP1);
    records.openings.subscribe('p2', onP2);

    const first = records.openings.open('p1', base);
    expect(first).toEqual({
      viewId: 'view-1',
      scopeId: 'scope-a',
      revision: 1,
      sourceVersion: 1,
      source: { t1: groups('B1', 'From View') },
      edits: {},
      seeds: {},
      ended: false,
    });
    expect(onP1).toHaveBeenCalledTimes(1);
    expect(onP2).not.toHaveBeenCalled();

    // Editing then explicitly opening again (e.g. revert / reopen) replaces with a fresh opening.
    const edited = records.openings.edit('p1', first, 't1', groups('B1', 'Edited'))!;
    expect(edited).not.toBe(first);
    expect(first.edits).toEqual({});

    const reopened = records.openings.open('p1', base);
    expect(reopened.edits).toEqual({});
    expect(reopened.seeds).toEqual({});
    // A late edit from the previous opening is ignored.
    records.openings.edit('p1', first, 't1', groups('B1', 'Stale'));
    expect(records.openings.at('p1')).toBe(reopened);
  });

  it.each([
    { label: 'no existing opening', setup: () => {}, next: base },
    { label: 'different viewId', setup: (o: ReturnType<typeof createOpenings>) => { o.open('p1', base); }, next: { ...base, viewId: 'view-2' } },
    { label: 'different scopeId', setup: (o: ReturnType<typeof createOpenings>) => { o.open('p1', base); }, next: { ...base, scopeId: 'scope-b' } },
    { label: 'renewed session revision', setup: (o: ReturnType<typeof createOpenings>) => { o.open('p1', base); }, next: { ...base, revision: 2 } },
  ])('O2: reenter creates a new opening when $label', ({ setup, next }) => {
    const openings = createOpenings();
    setup(openings);
    const before = openings.at('p1');
    if (before) openings.edit('p1', before, 't1', groups('B1', 'Old Edit'));

    const fresh = openings.reenter('p1', { ...next, source: { t1: groups('B1', 'Ready Row') } });
    expect(fresh.viewId).toBe(next.viewId);
    expect(fresh.scopeId).toBe(next.scopeId);
    expect(fresh.revision).toBe(next.revision);
    expect(fresh.source).toEqual({ t1: groups('B1', 'Ready Row') });
    expect(fresh.edits).toEqual({});
    expect(fresh.seeds).toEqual({});
    expect(fresh.ended).toBe(false);
  });

  it('O3: reenter keeps the exact same opening when place, view, Scope and revision match and it is not ended', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', base);
    const edited = openings.edit('p1', opened, 't1', groups('B1', 'Kept Edit'))!;
    const onP1 = vi.fn();
    openings.subscribe('p1', onP1);

    const kept = openings.reenter('p1', { ...base, source: { t1: groups('B1', 'Refreshed Row') } });
    expect(kept).toBe(edited);
    expect(kept.edits).toEqual({ t1: groups('B1', 'Kept Edit') });
    expect(kept.source).toEqual({ t1: groups('B1', 'From View') });
    expect(onP1).not.toHaveBeenCalled();
  });

  it('O4: store replacement for the same person copies openings immutably so the old writer cannot reach the copy', () => {
    const oldRecords = createOpenRecords();
    const opened = oldRecords.openings.open('p1', base);
    const edited = oldRecords.openings.edit('p1', opened, 't1', groups('B1', 'My Edit'))!;

    const newRecords = createOpenRecords(oldRecords.all(), oldRecords.openings);
    expect(newRecords.openings.at('p1')).toBe(edited);

    // Mutations on the old store do not affect the new store.
    oldRecords.openings.edit('p1', edited, 't1', groups('B1', 'Old Store Late Edit'));
    oldRecords.openings.drop('p1');
    expect(oldRecords.openings.at('p1')).toBeNull();
    expect(newRecords.openings.at('p1')).toEqual(edited);
  });

  it('O5: overwrite answer replaces source, drops edits equal to what was sent, and keeps a later edit', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', { ...base, source: { t1: groups('B1', 'V0'), t2: groups('B2', 'V0') } });
    const sentT1 = groups('B1', 'Sent T1');
    const sentT2 = groups('B2', 'Sent T2');
    const laterT2 = groups('B2', 'Later T2');

    openings.edit('p1', opened, 't1', sentT1);
    openings.edit('p1', opened, 't2', sentT2);
    // While overwrite is in flight, user makes a later edit on t2.
    openings.edit('p1', opened, 't2', laterT2);

    const after = openings.updateSource(
      'p1',
      opened,
      { t1: sentT1, t2: sentT2 },
      { version: 2, sent: { t1: sentT1, t2: sentT2 } },
    )!;
    expect(after.sourceVersion).toBe(2);
    expect(after.source).toEqual({ t1: sentT1, t2: sentT2 });
    expect(after.edits).toEqual({ t2: laterT2 });
    expect('t1' in after.edits).toBe(false);
  });

  it('O5/C2: a late older-version answer or an answer from a replaced opening changes neither source nor edits', () => {
    const openings = createOpenings();
    const first = openings.open('p1', { ...base, sourceVersion: 1, source: { t1: groups('B1', 'V1') } });
    const edited = groups('B1', 'My Edit');
    openings.edit('p1', first, 't1', edited);
    // Adopted v3 inside the same opening raises sourceVersion to 3.
    const v3Source = { t1: groups('B1', 'V3') };
    const adopted = openings.updateSource('p1', first, v3Source, { version: 3 })!;
    expect(adopted.sourceVersion).toBe(3);
    // Late v2 answer from the same opening changes neither source nor edits.
    const afterLate = openings.updateSource('p1', first, { t1: groups('B1', 'V2') }, { version: 2, sent: { t1: edited } })!;
    expect(afterLate).toBe(adopted);
    expect(afterLate.source).toEqual(v3Source);
    expect(afterLate.edits).toEqual({ t1: edited });

    // Replaced opening (different token) ignores an answer captured from `first` even with a higher version.
    const replacement = openings.open('p1', { ...base, sourceVersion: 3, source: v3Source });
    openings.edit('p1', replacement, 't1', edited);
    const ignored = openings.updateSource('p1', first, { t1: groups('B1', 'V4') }, { version: 4, sent: { t1: edited } })!;
    expect(ignored.source).toEqual(v3Source);
    expect(ignored.edits).toEqual({ t1: edited });
  });

  it('O6: adopting a newer copy replaces source and keeps all edits', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', base);
    const myEdit = groups('B1', 'Unsaved');
    openings.edit('p1', opened, 't1', myEdit);

    const newerSource = { t1: groups('B1', 'Adopted Copy'), t2: groups('B2', 'Added') };
    const after = openings.updateSource('p1', opened, newerSource, { version: 2 })!;
    expect(after.sourceVersion).toBe(2);
    expect(after.source).toEqual(newerSource);
    expect(after.edits).toEqual({ t1: myEdit });
  });

  it('O7: save as new takes source from the returned view, carries over differing edits from the captured opening, and carries none from P or a replaced opening', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', base);
    const sentT1 = groups('B1', 'Sent T1');
    const laterT2 = groups('B2', 'Later T2');
    const replayedT1 = groups('B1', 'Replayed Newer T1');

    openings.edit('p1', opened, 't1', sentT1);
    openings.edit('p1', opened, 't2', laterT2);

    const fromOpening = openings.carryOver('p1', {
      tab: 'tab-1',
      viewId: 'view-new',
      scopeId: 'scope-a',
      revision: 1,
      sourceVersion: 2,
      source: { t1: replayedT1 },
      from: opened,
      sent: { t1: sentT1 },
    });
    expect(fromOpening.viewId).toBe('view-new');
    expect(fromOpening.sourceVersion).toBe(2);
    expect(fromOpening.source).toEqual({ t1: replayedT1 });
    expect(fromOpening.edits).toEqual({ t2: laterT2 });
    expect('t1' in fromOpening.edits).toBe(false);
    expect(fromOpening.seeds).toEqual({});

    // From P (no opening when save-as-new started): no edits carried over.
    openings.drop('p2');
    const fromP = openings.carryOver('p2', {
      tab: 'tab-1',
      viewId: 'view-from-p',
      scopeId: 'scope-a',
      revision: 1,
      sourceVersion: 1,
      source: { t1: replayedT1 },
      from: null,
      sent: { t1: sentT1 },
    });
    expect(fromP.source).toEqual({ t1: replayedT1 });
    expect(fromP.edits).toEqual({});
  });

  it('C1: forScreen / matchOpening gates by Scope, revision and optional viewId, keeping ended openings on their own screen', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', base);
    expect(openings.forScreen('p1', { scopeId: 'scope-a', revision: 1 })).toBe(opened);
    expect(openings.forScreen('p1', { scopeId: 'scope-a', revision: 1, viewId: 'view-1' })).toBe(opened);
    expect(openings.forScreen('p1', { scopeId: 'scope-b', revision: 1 })).toBeNull();
    expect(openings.forScreen('p1', { scopeId: 'scope-a', revision: 2 })).toBeNull();
    expect(openings.forScreen('p1', { scopeId: 'scope-a', revision: 1, viewId: 'view-2' })).toBeNull();
    openings.endView('view-1');
    const ended = openings.forScreen('p1', { scopeId: 'scope-a', revision: 1, viewId: 'view-1' });
    expect(ended?.ended).toBe(true);
    expect(matchOpening(ended, { scopeId: 'scope-b', revision: 1 })).toBeNull();
  });

  it('O9: delete ends every opening of that view across tabs, clears edits/seeds, keeps source, and prevents reuse on re-entry', () => {
    const openings = createOpenings();
    const active = openings.open('tab1:menu', { ...base, tab: 'tab-1' });
    const hidden = openings.open('tab2:menu', { ...base, tab: 'tab-2' });
    const otherView = openings.open('tab3:menu', { ...base, tab: 'tab-3', viewId: 'view-other' });

    openings.edit('tab1:menu', active, 't1', groups('B1', 'Active Edit'));
    openings.edit('tab2:menu', hidden, 't1', groups('B1', 'Hidden Edit'));
    openings.seed('tab2:menu', hidden, 't2', groups('B2', 'Hidden Seed'));

    openings.endView('view-1');

    for (const place of ['tab1:menu', 'tab2:menu']) {
      const ended = openings.at(place)!;
      expect(ended.ended).toBe(true);
      expect(ended.edits).toEqual({});
      expect(ended.seeds).toEqual({});
      expect(ended.source).toEqual({ t1: groups('B1', 'From View') });
    }
    expect(openings.at('tab3:menu')).toBe(otherView);

    // Even after undo, when the hidden tab comes back with the same viewId/scopeId/revision, it is never reused: a new opening is made from the row.
    const renamedRow = { t1: groups('B1', 'Renamed Before Delete') };
    const afterReturn = openings.reenter('tab2:menu', { ...base, tab: 'tab-2', source: renamedRow });
    expect(afterReturn.ended).toBe(false);
    expect(afterReturn.source).toEqual(renamedRow);
    expect(afterReturn.edits).toEqual({});
  });

  it('O10: drop, close(tab), and person change return places to P (null)', () => {
    const records = createOpenRecords();
    records.openings.open('p1', { ...base, tab: 'tab-1' });
    records.openings.open('p2', { ...base, tab: 'tab-2' });
    const onP1 = vi.fn();
    const onP2 = vi.fn();
    records.openings.subscribe('p1', onP1);
    records.openings.subscribe('p2', onP2);

    records.openings.drop('p1');
    expect(records.openings.at('p1')).toBeNull();
    expect(onP1).toHaveBeenCalledTimes(1);
    expect(records.openings.at('p2')).not.toBeNull();

    records.end(tab => tab === 'tab-2', true);
    expect(records.openings.at('p2')).toBeNull();
    expect(onP2).toHaveBeenCalledTimes(1);

    // Person changed: new OpenRecords without beforeOpenings starts in P.
    records.openings.open('p3', base);
    const otherPerson = createOpenRecords();
    expect(otherPerson.openings.at('p3')).toBeNull();
  });

  it('seed is taken at most once per key on an opening', () => {
    const openings = createOpenings();
    const opened = openings.open('p1', { ...base, source: {} });
    const firstSeed = groups('B1', 'Personal 1');
    const secondSeed = groups('B1', 'Personal 2');

    const seeded = openings.seed('p1', opened, 't1', firstSeed)!;
    expect(seeded.seeds).toEqual({ t1: firstSeed });

    const ignored = openings.seed('p1', opened, 't1', secondSeed)!;
    expect(ignored).toBe(seeded);
    expect(ignored.seeds).toEqual({ t1: firstSeed });
  });
});

describe('deriveTableGroups («One table shows»)', () => {
  const makeOpening = (over: Partial<Opening> = {}): Opening => ({
    viewId: 'v1',
    scopeId: 's1',
    revision: 1,
    sourceVersion: 1,
    source: {},
    edits: {},
    seeds: {},
    ended: false,
    ...over,
  });

  it.each([
    { label: 'personal ready', personal: groups('B1', 'Personal'), personalReady: true, expectedSaveable: true },
    { label: 'personal loading', personal: declared, personalReady: false, expectedSaveable: false },
  ])('line 1: no opening (P) shows personal groups ($label)', ({ personal, personalReady, expectedSaveable }) => {
    expect(deriveTableGroups(null, 't1', { basis: 'B1', personal, personalReady })).toEqual({
      shown: personal,
      saveable: expectedSaveable,
      modified: false,
      needsSeed: false,
    });
  });

  it.each([
    {
      label: 'differs from fitting projected source',
      opening: makeOpening({ source: { t1: groups('B1', 'View', ['a', 'gone']) }, edits: { t1: groups('B1', 'Edited', ['a']) } }),
      project: (entry: TableViewState): TableViewState => ({
        ...(entry.groups && { groups: { ...entry.groups, items: entry.groups.items.map(i => ({ ...i, members: i.members.filter(m => m !== 'gone') })) } }),
      }),
      expectedModified: true,
    },
    {
      label: 'equals fitting projected source -> not modified',
      opening: makeOpening({ source: { t1: groups('B1', 'View', ['a', 'gone']) }, edits: { t1: groups('B1', 'View', ['a']) } }),
      project: (entry: TableViewState): TableViewState => ({
        ...(entry.groups && { groups: { ...entry.groups, items: entry.groups.items.map(i => ({ ...i, members: i.members.filter(m => m !== 'gone') })) } }),
      }),
      expectedModified: false,
    },
    {
      label: 'no fitting source, differs from seed -> modified',
      opening: makeOpening({ source: { t1: groups('OLD_BASIS', 'Stale') }, seeds: { t1: groups('B1', 'Personal') }, edits: { t1: groups('B1', 'Edited') } }),
      project: undefined,
      expectedModified: true,
    },
    {
      label: 'no fitting source, equals seed -> not modified',
      opening: makeOpening({ source: {}, seeds: { t1: groups('B1', 'Personal') }, edits: { t1: groups('B1', 'Personal') } }),
      project: undefined,
      expectedModified: false,
    },
    {
      label: 'reset to declared ({}) differs from source -> modified',
      opening: makeOpening({ source: { t1: groups('B1', 'View') }, edits: { t1: declared } }),
      project: undefined,
      expectedModified: true,
    },
  ])('line 2: edits[key] wins ($label)', ({ opening, project, expectedModified }) => {
    const res = deriveTableGroups(opening, 't1', {
      basis: 'B1',
      project,
      personal: groups('B1', 'Personal'),
      personalReady: true,
    });
    expect(res.shown).toEqual(opening.edits.t1);
    expect(res.saveable).toBe(true);
    expect(res.modified).toBe(expectedModified);
  });

  it('line 3: fitting source[key] is projected to known columns, saveable, and not modified', () => {
    const opening = makeOpening({ source: { t1: groups('B1', 'View', ['a', 'removed']) } });
    const project = (entry: TableViewState): TableViewState => ({
      ...(entry.groups && {
        groups: {
          ...entry.groups,
          items: entry.groups.items.map(i => ({ ...i, members: i.members.filter(m => m !== 'removed') })),
        },
      }),
    });
    expect(deriveTableGroups(opening, 't1', {
      basis: 'B1',
      project,
      personal: groups('B1', 'Personal'),
      personalReady: false,
    })).toEqual({
      shown: groups('B1', 'View', ['a']),
      saveable: true,
      modified: false,
      needsSeed: false,
    });

    // `{}` in source means declared groups and always fits.
    expect(deriveTableGroups(makeOpening({ source: { t1: declared } }), 't1', {
      basis: 'B1',
      personal: groups('B1', 'Personal'),
      personalReady: false,
    })).toEqual({
      shown: declared,
      saveable: true,
      modified: false,
      needsSeed: false,
    });
  });

  it.each<{ label: string; source: Record<string, TableViewState> }>([
    { label: 'missing source entry', source: {} },
    { label: 'non-fitting basis', source: { t1: groups('OTHER', 'Old') } },
  ])('line 4: without a fitting source ($label), uses seed once taken, personal when ready to seed, or declared+unsaved while reading', ({ source }) => {
    const personal = groups('B1', 'Personal');
    const seed = groups('B1', 'Seeded Once');

    // While preferences are still being read: declared groups, no value for a save, not modified.
    expect(deriveTableGroups(makeOpening({ source }), 't1', {
      basis: 'B1',
      personal: declared,
      personalReady: false,
    })).toEqual({
      shown: declared,
      saveable: false,
      modified: false,
      needsSeed: false,
    });

    // Once preferences are read and before seed is stored: shows personal, saveable, not modified, requests seed.
    expect(deriveTableGroups(makeOpening({ source }), 't1', {
      basis: 'B1',
      personal,
      personalReady: true,
    })).toEqual({
      shown: personal,
      saveable: true,
      modified: false,
      needsSeed: true,
    });

    // Once seed is stored: shows seed even if personal changes later; not modified; does not re-seed.
    expect(deriveTableGroups(makeOpening({ source, seeds: { t1: seed } }), 't1', {
      basis: 'B1',
      personal: groups('B1', 'Later Personal'),
      personalReady: true,
    })).toEqual({
      shown: seed,
      saveable: true,
      modified: false,
      needsSeed: false,
    });
  });
});
