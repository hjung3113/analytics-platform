import { afterEach, expect, it, vi } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { memoryStorage, testSavedView, testSession } from '../../testing';
import { createOpenRecords } from '../../saved-view/open-view';
import { mainSelectionKey, openVersionKey, writeSelected } from '../../saved-view/selection-storage';
import { createViewSlotStore, slotScreenKey } from '../../saved-view/table-slots';
import { createTabMemory, screenName, type Place, type TabEntry, type WorkPlace } from '../tab-memory';

import { placeKey } from '../tab-stamp';
import { createSideFocus } from '../side-focus';

type Address = { tab: string; menu: string; scope: string | null; first?: string; side?: { id: string; menu: string }; other?: { id: string; menu: string }; board?: true };
type Records = { work: string | undefined; display: boolean; recents: boolean; draft: boolean; history: boolean; selection: string | null; version: string | null; open: boolean; groups: boolean; slots: boolean };
const NONE: Records = { work: undefined, display: false, recents: false, draft: false, history: false, selection: null, version: null, open: false, groups: false, slots: false };
const session = testSession(['platform:view']);
const userId = session.user.id;
const owner = { session, place: 'generated' };
const saved = testSavedView({ id: 'view', kind: 'condition-set' });
const tagged = (menu: string, scopeId: string | null) => ({ screen: screenName(menu, {}), scopeId, destination: { global: { ...emptyGlobal, scopeId }, page: [] } });

function random(seed: number) {
  let n = seed;
  return (limit: number) => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0;
    return (n >>> 8) % limit;
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

it('follows the focused record across close, Back and Forward for seeded pane IDs', () => {
  for (let seed = 1; seed <= 9; seed++) {
    const below = random(seed);
    const id = `pane-${below(1000)}`;
    const base = { owner: 'owner', tab: 'tab', first: true, firstRoute: '/analysis' };
    const pair = { ...base, sides: [{ id, screen: { menuId: 'analysis', query: '', params: {} } }] };
    const promoted = { ...base, firstId: id, sides: [] };
    let focused = id;
    const focus = createSideFocus();
    focus.attach({ focusedPane: () => focused });
    focus.bind(pair);
    for (const [entry, history, role] of [[promoted, false, ''], [pair, true, id], [promoted, true, '']] as const) {
      focus.accept(entry, { history });
      expect(focus.get()).toEqual({ tab: 'tab', place: `side:${id}`, focus: 'give', follows: true });
      focus.end();
      focused = role;
    }
  }
});

it('retires the saved-view selection on Back to an entry without the place, even after reload', () => {
  const storage = memoryStorage();
  vi.stubGlobal('window', { sessionStorage: storage });
  const newMemory = (openRecords = createOpenRecords()) => {
    const generation = { user: userId, session: 'session', renewal: '0' };
    const controller = createTabMemory({ register: () => () => {}, recheck: () => {} });
    controller.enter(generation);
    return controller.of(generation, { userId, openRecords, slots: createViewSlotStore() });
  };
  const menu = tagged('analysis', null);
  const before: TabEntry = { kind: 'menu', tab: 'a', main: menu, sides: new Map() };
  const paired: TabEntry = { ...before, sides: new Map([['side:copy', menu]]) };
  const promoted: TabEntry = { ...before, first: 'copy' };
  const A = mainSelectionKey(userId, 'analysis', 'a');
  const B = mainSelectionKey(userId, 'analysis', 'a', 'side:copy');
  const openRecords = createOpenRecords();
  const memory = newMemory(openRecords);
  const opened = openRecords.begin({
    place: A, keptAt: openVersionKey(A), tab: 'a', scopeId: null, revision: 0, view: saved, version: 1, onlyVersion: false,
  });
  const pending = openRecords.run(opened, null, 0);
  writeSelected(A, null, 'view');
  memory.arrive(promoted);
  openRecords.finish(opened, pending, { ...saved, version: 2 });
  expect([storage.getItem(A), storage.getItem(openVersionKey(A)), openRecords.at(A)]).toEqual([null, null, null]);
  writeSelected(B, null, 'view');
  writeSelected(openVersionKey(B), null, '1:view');
  const reloaded = newMemory();
  reloaded.arrive(paired);
  expect([storage.getItem(A), storage.getItem(B), storage.getItem(openVersionKey(B))]).toEqual([null, 'view', '1:view']);
  reloaded.arrive(before);
  expect([storage.getItem(B), storage.getItem(openVersionKey(B))]).toEqual([null, null]);
});

it.each([false, true])('compares every place record after each seeded move (window list: %s)', (listed) => {
  for (let seed = 1; seed <= 9; seed++) {
    const storage = memoryStorage();
    vi.stubGlobal('window', { sessionStorage: storage });
    const below = random(seed);
    const main: Address = { tab: 'a', menu: 'analysis', scope: null };
    let shown: Address = main;
    const history: Address[] = [];
    const open = new Set(['a']), closed = new Set<string>();
    /** Every tab told since the document was opened. */
    const ever = new Set<string>();
    let lagging = false;
    const transitions = new Map<string, number>();
    let previousEvent: string | undefined;
    let earlierEvent: string | undefined;
    const held = new Map<string, { at: WorkPlace; records: Records }>();
    const readers = new Map<string, () => Records>();
    const unmount: (() => void)[] = [];
    const slots = new Map<string, ReturnType<ReturnType<typeof createViewSlotStore>['screen']>>();
    let late: (() => void) | undefined;
    let expectedLate: (() => void) | undefined;
    let serial = 0, revision = 0;
    function document() {
      const openRecords = createOpenRecords();
      const slotStore = createViewSlotStore();
      const generation = { user: userId, session: 'session', renewal: String(revision) };
      const controller = createTabMemory({ register: () => () => {}, recheck: () => {} });
      controller.enter(generation);
      return { controller, openRecords, slotStore, memory: controller.of(generation, { userId, openRecords, slots: slotStore }) };
    }
    let { controller, openRecords, slotStore, memory } = document();
    const hold = () => {
      if (!listed) return;
      for (const tab of [...open, ...closed]) ever.add(tab);
      memory.hold({ open, closed });
      // The rule: told before, in neither list now, and not showing a menu.
      for (const { at, records } of held.values()) if (ever.has(at.tab) && (shown.board || at.tab !== shown.tab) && !open.has(at.tab) && !closed.has(at.tab)) Object.assign(records, NONE);
    };
    /** The host tells its lists some time after they changed. */
    const tell = () => { if (!lagging || below(2) === 0) hold(); };
    function arrive(address: Address, handover?: Parameters<typeof memory.arrive>[1]) {
      shown = address;
      const places = new Map<Place, ReturnType<typeof tagged>>();
      for (const side of [address.side, address.other]) if (side) places.set(`side:${side.id}`, tagged(side.menu, null));
      const entry: TabEntry = address.board
        ? { kind: 'none', tab: address.tab }
        : { kind: 'menu', tab: address.tab, first: address.first, main: tagged(address.menu, address.scope), sides: places };
      memory.arrive(entry, handover);
      // The entry is told before React takes the old screens down.
      for (const release of unmount.splice(0)) release();
      // The board says nothing of the places of its tab, and does not list it.
      if (address.board) return;
      places.set(address.first === undefined ? 'main' : `side:${address.first}`, tagged(address.menu, address.scope));
      for (const { at, records } of held.values()) {
        if (at.tab !== address.tab) continue;
        if (!places.has(at.place)) Object.assign(records, NONE);
        else {
          const current = places.get(at.place)!;
          if (current.screen !== at.screen || current.scopeId !== at.scopeId) Object.assign(records, { work: undefined, display: false });
        }
      }
      // As the Shell does: lists that stay as they are are not told again.
      if (!listed || open.has(address.tab) && !closed.has(address.tab)) return;
      open.add(address.tab);
      closed.delete(address.tab);
      tell();
    }
    const write = (address: Address) => { history.push(address); arrive(address); };
    function keep(at: WorkPlace, menuId: string, isFirst = false) {
      const key = JSON.stringify(at), mount = {}, note = `work-${serial++}`;
      const retained = held.get(key)?.records ?? { ...NONE };
      held.set(key, { at, records: retained });
      const facts = { made: null, graph: null, lifetime: {}, heldBy: null };
      memory.work.put(at, mount, note, false, true, undefined, facts);
      memory.display.enter(at, mount);
      memory.display.put(at, mount, 'display', true);
      const recents = memory.recents.of(at.place, at.tab);
      recents.own(owner);
      recents.leave(owner, { id: 'row', step: '', conditions: '', global: emptyGlobal, page: [] });
      Object.assign(retained, { work: note, display: true, recents: true });
      let drawn = true;
      unmount.push(() => { drawn = false; memory.work.leave(at, mount); memory.display.leave(at, mount); });
      const capture = memory.work.capture(at)!;
      const apply = (answer: unknown) => memory.work.put(at, mount, String(answer), false, false, undefined, facts);
      memory.work.attach(at, apply);
      late = () => { capture.send('saved'); };
      expectedLate = () => { if (retained.work === note && !drawn) retained.work = 'saved'; };
      const instance = placeKey(at.tab, at.place);
      const selected = mainSelectionKey(userId, menuId, at.tab, at.place);
      const slotKey = slotScreenKey(menuId, at.scopeId, instance);
      if (isFirst) {
        const draft = memory.drafts.of(instance);
        draft.put({ identity: at.screen, session, address: '', addressGeneration: 0, draft: { global: emptyGlobal, page: [['q', 'draft']] },
          editRevision: 1, historyInitialized: true, pending: null });
        draft.history.put({ ...draft.history.get(), raw: [{ key: '1', id: 'row', query: '', schemaVersion: 1, lastAppliedAt: 0, count: 1 }] });
        openRecords.begin({ place: selected, keptAt: openVersionKey(selected), tab: instance, scopeId: at.scopeId, revision, view: saved, version: 1, onlyVersion: false });
        openRecords.openings.open(selected, { tab: instance, viewId: 'view', scopeId: at.scopeId, revision, source: {} });
        writeSelected(selected, null, 'view');
        slots.set(key, slotStore.screen(slotKey));
        Object.assign(retained, { draft: true, history: true, selection: 'view', version: '1:view', open: true, groups: true, slots: true });
      }
      readers.set(key, () => ({
        work: memory.work.read(at) as string | undefined,
        display: memory.display.read(at, 'display') === true,
        recents: memory.recents.of(at.place, at.tab).read(owner).length > 0,
        ...(isFirst ? {
          draft: memory.drafts.of(instance).get() !== null, history: memory.drafts.of(instance).history.get().raw.length > 0,
          selection: storage.getItem(selected), version: storage.getItem(openVersionKey(selected)),
          open: openRecords.at(selected) !== null, groups: openRecords.openings.at(selected) !== null,
          slots: slots.get(key) === slotStore.screen(slotKey),
        } : { draft: false, history: false, selection: null, version: null, open: false, groups: false, slots: false }),
      }));
    }
    function check(step: string) {
      for (const [key, { records }] of held) expect(readers.get(key)!(), `seed ${seed}, ${step}, ${key}`).toEqual(records);
    }
    function observe(event: string) {
      const pair = `${previousEvent}, ${event}`;
      transitions.set(pair, (transitions.get(pair) ?? 0) + 1);
      if (previousEvent === 'Back' && earlierEvent === 'close first' && event === 'Forward') {
        const roundTrip = 'close first, Forward';
        transitions.set(roundTrip, (transitions.get(roundTrip) ?? 0) + 1);
      }
      earlierEvent = previousEvent;
      previousEvent = event;
      check(event);
    }
    const putSide = (name = seed % 3 === 0 ? main.menu : 'compare') => {
      if (shown.board) return;
      write({ ...shown, side: { id: `p${serial++}`, menu: name } });
      const { tab, side } = shown;
      keep({ tab, place: `side:${side!.id}`, screen: screenName(name, {}), scopeId: null }, name);
    };
    const putFirst = () => {
      if (shown.board) return;
      const { tab, menu, scope, first } = shown;
      keep({ tab, place: first === undefined ? 'main' : `side:${first}`, screen: screenName(menu, {}), scopeId: scope }, menu, true);
    };
    function closeFirst() {
      const { tab, side, other } = shown;
      if (shown.board || !side) return;
      write({ tab, menu: side.menu, scope: null, first: side.id, side: other });
      observe('close first');
    }
    const close = () => {
      open.delete('a'); closed.add('a'); memory.close('a'); tell();
      for (const { at, records } of held.values()) if (at.tab === 'a') Object.assign(records, { display: false, recents: false, open: false, groups: false });
    };
    write(main);
    putFirst();
    observe('first conditions');
    putSide();
    observe('open beside');
    const extra = { id: `p${serial++}`, menu: seed % 3 === 0 ? main.menu : 'another' };
    write({ ...shown, other: extra });
    keep({ tab: shown.tab, place: `side:${extra.id}`, screen: screenName(extra.menu, {}), scopeId: null }, extra.menu);
    const paired = shown;
    closeFirst();
    const promoted = shown;
    putFirst();
    check('records written after promotion');
    arrive(paired);
    observe('Back');
    arrive(promoted);
    observe('Forward');
    closeFirst();
    arrive(promoted);
    observe('Back');
    arrive(paired);
    observe('Back');
    closeFirst();
    closeFirst();
    arrive(paired);
    putSide('replacement');
    observe('replace side');
    write({ ...main, board: true });
    observe('board');
    arrive(main);
    observe('jump');
    if (listed) {
      write({ ...main, tab: 'b' });
      observe('open tab');
      close();
      observe('close');
      arrive(main);
      observe('reopen');
      arrive(history.at(-1)!);
      observe('switch');
      close();
      observe('close');
      closed.delete('a'); hold();
      observe('evict');
      arrive(main);
      observe('jump');
      putFirst();
      write({ ...main, board: true });
      observe('board');
      write({ ...main, tab: 'b' });
      observe('open tab');
      close();
      arrive({ ...main, board: true });
      closed.delete('a'); hold();
      observe('evict under its board');
      arrive({ ...main, tab: 'b' });
      observe('leave the board');
    }
    lagging = true;
    for (let step = 0; step < 72; step++) {
      const at = shown, before = shown.board ? null : shown;
      const act = below(18);
      switch (act) {
        case 0: if (listed) write({ ...main, tab: 'b' }); break;
        case 1: if (before?.side) write({ ...before, side: undefined }); break;
        case 2: putSide(); break;
        case 3: write({ ...at, board: true }); break;
        case 4: arrive(history[below(history.length)]!); break;
        case 5: if (before) write({ ...before, menu: 'home' }); break;
        case 6: if (before?.side) write({ ...before, scope: before.scope === null ? 'S' : null }); break;
        case 7: if (before?.menu === main.menu && before.scope === null) putFirst(); break;
        case 8: if (before?.side) write({ ...before, side: { ...before.side } }); break;
        case 9: {
          const generation = { user: userId, session: 'session', renewal: String(++revision) };
          controller.enter(generation);
          memory = controller.of(generation, { userId, openRecords, slots: slotStore });
          for (const { records } of held.values()) records.work = undefined;
          late = undefined;
          expectedLate = undefined;
          break;
        }
        case 10: {
          ({ controller, openRecords, slotStore, memory } = document());
          ever.clear();
          for (const { records } of held.values()) Object.assign(records, { ...NONE, selection: records.selection, version: records.version });
          late = undefined;
          expectedLate = undefined;
          // Either effect can run first on mount.
          if (below(2) === 0) hold();
          arrive(at);
          break;
        }
        case 12: putSide('replacement'); break;
        case 13: if (listed && before?.tab === 'b' && open.has('a')) close(); break;
        case 14: if (listed && (before?.tab === 'b' || at.board) && closed.delete('a')) tell(); break;
        case 15: hold(); break;
        case 16: closeFirst(); break;
        case 17: if (before?.first && before.scope === null && before.menu === promoted.menu) putFirst(); break;
        case 11: expectedLate?.(); late?.(); break;
      }
      check(`step ${step}, event ${act}`);
    }
    const source = { ...main, tab: `source-${seed}` };
    const host = { ...main, tab: `host-${seed}` };
    const side = { id: `put-${serial++}`, menu: main.menu };
    const pairedByPut = { ...host, side };
    write(source);
    putFirst();
    observe('source prepared');
    write(host);
    putFirst();
    observe('host prepared');
    const from: WorkPlace = { tab: source.tab, place: 'main', screen: screenName(main.menu, {}), scopeId: null };
    const to: WorkPlace = { ...from, tab: host.tab, place: `side:${side.id}` };
    const sourceRecords = held.get(JSON.stringify(from))!.records;
    const moved = { ...NONE, work: sourceRecords.work, display: sourceRecords.display };
    Object.assign(sourceRecords, { work: undefined, display: false, recents: false });
    const targetKey = JSON.stringify(to);
    held.set(targetKey, { at: to, records: moved });
    const targetSelection = mainSelectionKey(userId, main.menu, to.tab, to.place);
    const targetDraft = memory.drafts.of(placeKey(to.tab, to.place));
    readers.set(targetKey, () => ({
      ...NONE,
      work: memory.work.read(to) as string | undefined,
      display: memory.display.read(to, 'display') === true,
      recents: memory.recents.of(to.place, to.tab).read(owner).length > 0,
      draft: targetDraft.get() !== null,
      history: targetDraft.history.get().raw.length > 0,
      selection: storage.getItem(targetSelection),
      version: storage.getItem(openVersionKey(targetSelection)),
      open: openRecords.at(targetSelection) !== null,
      groups: openRecords.openings.at(targetSelection) !== null,
    }));
    let workWhenEnding: unknown;
    vi.stubGlobal('window', { get sessionStorage() { workWhenEnding = memory.work.read(to); return storage; } });
    arrive(pairedByPut, { tab: source.tab, places: new Map([[to.place, from.place]]) });
    expect(workWhenEnding).toBe(moved.work);
    vi.stubGlobal('window', { sessionStorage: storage });
    observe('put');
    arrive(host);
    observe('Back past put');
    arrive(pairedByPut);
    observe('Forward to put');
    arrive(source);
    observe('reopen source');
    expect(transitions.get('board, jump')).toBeGreaterThan(0);
    for (const pair of ['close first, Back', 'close first, Forward', 'close first, close first']) expect(transitions.get(pair), pair).toBeGreaterThan(0);
    if (listed) for (const pair of ['evict, jump', 'evict under its board, leave the board']) expect(transitions.get(pair)).toBeGreaterThan(0);
  }
});
