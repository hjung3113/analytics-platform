import { afterEach, expect, it, vi } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { memoryStorage, testSavedView, testSession } from '../../testing';
import { createOpenRecords } from '../../saved-view/open-view';
import { mainSelectionKey, openVersionKey, writeSelected } from '../../saved-view/selection-storage';
import { createViewSlotStore, slotScreenKey } from '../../saved-view/table-slots';
import { createTabMemory, screenName, type Place, type TabEntry, type WorkPlace } from '../tab-memory';

type Address = { tab: string; menu: string; scope: string | null; side?: { id: string; menu: string } };
type Location = Address | null;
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

it.each([false, true])('compares every place record after each seeded move (window list: %s)', (listed) => {
  for (let seed = 1; seed <= 9; seed++) {
    const storage = memoryStorage();
    vi.stubGlobal('window', { sessionStorage: storage });
    const below = random(seed);
    const main: Address = { tab: 'a', menu: 'analysis', scope: null };
    let shown: Location = main;
    const history: Location[] = [];
    const open = new Set(['a']), closed = new Set<string>();
    const transitions = new Map<string, number>();
    let previousEvent: string | undefined;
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
      const generation = { session: 'session', renewal: String(revision) };
      const controller = createTabMemory({ register: () => () => {}, recheck: () => {} });
      controller.enter(generation);
      return { controller, openRecords, slotStore, memory: controller.of(generation, { userId, openRecords, slots: slotStore }) };
    }
    let { controller, openRecords, slotStore, memory } = document();
    const hold = () => {
      if (!listed) return;
      memory.hold({ open, closed });
      for (const { at, records } of held.values()) {
        if (at.tab !== shown?.tab && !open.has(at.tab) && !closed.has(at.tab)) Object.assign(records, NONE);
      }
    };
    function arrive(address: Location) {
      for (const release of unmount.splice(0)) release();
      shown = address;
      const places = new Map<Place, ReturnType<typeof tagged>>();
      if (address?.side) places.set(`side:${address.side.id}`, tagged(address.side.menu, null));
      const entry: TabEntry = address
        ? { kind: 'menu', tab: address.tab, main: tagged(address.menu, address.scope), sides: places }
        : { kind: 'none', tab: 'a' };
      memory.arrive(entry);
      if (!address) return;
      for (const { at, records } of held.values()) {
        if (at.tab !== address.tab) continue;
        if (at.place !== 'main' && !places.has(at.place)) Object.assign(records, NONE);
        else {
          const current = at.place === 'main' ? tagged(address.menu, address.scope) : places.get(at.place)!;
          if (current.screen !== at.screen || current.scopeId !== at.scopeId) Object.assign(records, { work: undefined, display: false });
        }
      }
      if (listed) { open.add(address.tab); closed.delete(address.tab); hold(); }
    }
    const write = (address: Location) => { history.push(address); arrive(address); };
    function keep(at: WorkPlace, menuId: string) {
      const key = JSON.stringify(at), mount = {}, note = `work-${serial++}`;
      const retained = held.get(key)?.records ?? { ...NONE };
      held.set(key, { at, records: retained });
      memory.work.put(at, mount, note, false, true);
      memory.display.enter(at, mount);
      memory.display.put(at, mount, 'display', true);
      const recents = memory.recents.of(at.place, at.tab);
      recents.own(owner);
      recents.leave(owner, { id: 'row', step: '', conditions: '', global: emptyGlobal, page: [] });
      Object.assign(retained, { work: note, display: true, recents: true });
      unmount.push(() => { memory.work.leave(at, mount); memory.display.leave(at, mount); });
      const capture = memory.work.capture(at)!;
      const apply = (answer: unknown) => memory.work.put(at, mount, String(answer), false, false);
      memory.work.attach(at, apply);
      late = () => { capture.send('saved'); };
      expectedLate = () => { if (retained.work === note && unmount.length === 0) retained.work = 'saved'; };
      const selected = mainSelectionKey(userId, menuId, at.tab);
      const slotKey = slotScreenKey(menuId, at.scopeId, at.tab);
      if (at.place === 'main') {
        const draft = memory.drafts.of(at.tab);
        draft.put({ identity: at.screen, session, address: '', addressGeneration: 0, draft: { global: emptyGlobal, page: [['q', 'draft']] },
          editRevision: 1, historyInitialized: true, pending: null });
        draft.history.put({ ...draft.history.get(), rows: [{ id: 'row', lastAppliedAt: 0, count: 1, status: 'ready', candidate: { global: emptyGlobal, page: [] } }] });
        openRecords.begin({ place: selected, keptAt: openVersionKey(selected), tab: at.tab, scopeId: at.scopeId, revision, view: saved, version: 1, onlyVersion: false });
        openRecords.openings.open(selected, { tab: at.tab, viewId: 'view', scopeId: at.scopeId, revision, source: {} });
        writeSelected(selected, null, 'view');
        slots.set(key, slotStore.screen(slotKey));
        Object.assign(retained, { draft: true, history: true, selection: 'view', version: '1:view', open: true, groups: true, slots: true });
      }
      readers.set(key, () => ({
        work: memory.work.read(at) as string | undefined,
        display: memory.display.read(at, 'display') === true,
        recents: memory.recents.of(at.place, at.tab).read(owner).length > 0,
        ...(at.place === 'main' ? {
          draft: memory.drafts.of(at.tab).get() !== null, history: memory.drafts.of(at.tab).history.get().rows.length > 0,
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
      previousEvent = event;
      check(event);
    }
    const putSide = (name = seed % 3 === 0 ? main.menu : 'compare') => {
      if (!shown) return;
      write({ ...shown, side: { id: `p${serial++}`, menu: name } });
      const { tab, side } = shown!;
      keep({ tab, place: `side:${side!.id}`, screen: screenName(name, {}), scopeId: null }, name);
    };
    const putFirst = () => {
      if (!shown) return;
      const { tab, menu, scope } = shown;
      keep({ tab, place: 'main', screen: screenName(menu, {}), scopeId: scope }, menu);
    };
    const close = () => {
      open.delete('a'); closed.add('a'); memory.close('a'); hold();
      for (const { at, records } of held.values()) if (at.tab === 'a') Object.assign(records, { display: false, recents: false, open: false, groups: false });
    };
    write(main);
    putFirst();
    observe('first conditions');
    putSide();
    observe('open beside');
    putSide('replacement');
    observe('replace side');
    write(null);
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
    }
    for (let step = 0; step < 72; step++) {
      const before = shown;
      const act = below(15);
      switch (act) {
        case 0: if (listed) write({ ...main, tab: 'b' }); break;
        case 1: if (before?.side) write({ ...before, side: undefined }); break;
        case 2: putSide(); break;
        case 3: write(null); break;
        case 4: arrive(history[below(history.length)]!); break;
        case 5: if (before) write({ ...before, menu: 'home' }); break;
        case 6: if (before?.side) write({ ...before, scope: before.scope === null ? 'S' : null }); break;
        case 7: if (before?.menu === main.menu && before.scope === null) putFirst(); break;
        case 8: if (before?.side) write({ ...before, side: { ...before.side } }); break;
        case 9: {
          controller.enter({ session: 'session', renewal: String(++revision) });
          memory = controller.of({ session: 'session', renewal: String(revision) }, { userId, openRecords, slots: slotStore });
          for (const { records } of held.values()) records.work = undefined;
          late = undefined;
          expectedLate = undefined;
          break;
        }
        case 10: {
          ({ controller, openRecords, slotStore, memory } = document());
          for (const { records } of held.values()) Object.assign(records, { ...NONE, selection: records.selection, version: records.version });
          late = undefined;
          expectedLate = undefined;
          arrive(before);
          break;
        }
        case 12: putSide('replacement'); break;
        case 13: if (listed && before?.tab === 'b' && open.has('a')) close(); break;
        case 14: if (listed && before?.tab === 'b' && closed.delete('a')) hold(); break;
        case 11: expectedLate?.(); late?.(); break;
      }
      check(`step ${step}, event ${act}`);
    }
    expect(transitions.get('board, jump')).toBeGreaterThan(0);
    if (listed) expect(transitions.get('evict, jump')).toBeGreaterThan(0);
  }
});
