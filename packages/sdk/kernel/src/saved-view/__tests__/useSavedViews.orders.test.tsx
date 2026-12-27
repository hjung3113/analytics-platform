import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { useHostPlatform, useMainTab, useSavedViews, useSavedViewTableState, useTabKey, type SavedViews } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

// What a live tab saves over (#4523, #4745), in generated orders of what the person, a colleague, the server and the host do. Three things hold in each:
// (i) nobody else's value is replaced unless this screen showed it or the person confirmed exactly that version; (ii) nobody conflicts with oneself, but for the cases below;
// (iii) a chart this person saved is not dropped by their own later save unless they confirmed that exact version. And every press ends as saved, as a conflict, as «still saving»
// (exactly while an overwrite of the same record has no answer), or as «list-unread» while waiting for a list read after a refusal. A conflict at the end is left by confirming that version. A write is two events: the store has it, then it is answered.
//
// Accepted for (ii). Nothing is lost in any of them, and the person sees the conflict. The press was made
// (a) while an own overwrite sent from another record of this place had no answer;
// (b) on a record that began while one had none, or after an own overwrite stored its write and lost its answer;
// (c) where the store has a new name the person gave, and its answer did not move the record: none came yet, or it came while hidden or in another visit or record, or
//     while an overwrite of the record ran, or for one of (b). It counts from when the store has it until the overwrite is stored;
// (d) on a record that came from another store.
// (b) to (d) end with a pick or a save that goes through (including a confirmed overwrite). For (d) confirmation ends nothing where the other store's number is the higher one: then only a pick does.
//
// Not judged by (i) and (iii): in a store that took the place of another, an overwrite at a number no higher than the one the record brought. The numbers of two
// stores say nothing of each other, and before #4523 it went through the same way. So does the copy that is handed to the screen again at such a number, by a return,
// a renewed session or another Scope. That no record is raised to a higher number of the new store in any other way is judged.
type Store = ReturnType<typeof createFakeSavedViewStore>;
const MENU = 'plain';
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: MENU })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: MENU, path: `/mars/${MENU}`, pageKeys: ['q'], group: groupId('g'), primary: true, label: { ko: MENU, en: MENU }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const,
    query: { mode: 'apply' as const }, pageType: 'analysis' as const,
    features: { export: false, savedView: true, annotate: false, compare: false, board: true },
  }],
});
const SUPPORT: SavedViewSupport = { menuId: MENU, menuSchemaVersion: 1, contextKeys: [], pageKeys: ['q'] };
const session = testSession(['platform:view']);
const groups = (label: string): TableViewState => ({ groups: { basis: 'b', items: [{ id: 'u:1', label, members: ['m'] }] } });
const chartInstance = (id: string, field = 'quantity'): MenuViewPanels['instances'][number] => ({
  id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field }] } }, inputs: [], outputs: [],
});
const charts = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => chartInstance(id)) });
const serializePanels = (panels: MenuViewPanels | null | undefined) => JSON.stringify(panels?.instances ?? []);
const viewOf = (name: string, q: string) => testSavedView<'menu-view'>({
  id: 'chart', name: 'chart', kind: 'menu-view', menuId: MENU, menuSchemaVersion: 1, context: {}, page: [['q', q]], chartOptions: {}, layout: null, panels: charts(name), tables: { rows: groups(name) },
});

let views: SavedViews, tabs: ReturnType<typeof useMainTab>, platform: ReturnType<typeof useHostPlatform>;
let shown: { panels: MenuViewPanels | null; make: (panels: MenuViewPanels | null) => void; regroup: (value: TableViewState) => void };
/** The person's own table settings outlive the screen, as the preferences do. */
let tableKept: TableViewState = {};
let outlet = true, redraw = () => {};
/** Separate steps for receiving (`onOpen`) and opening (applying to registered value) handed panels (#4523). */
let panelsWait = false, pendingPanels: (() => void) | null = null;
/** What the page has taken via `onOpen` (kept apart from what was handed, also while no page is registered). */
let takenByPage: string | null = null;
const listeners = new Set<() => void>();
const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });

function Page() {
  const [panels, make] = useState<MenuViewPanels | null>(null);
  const [table, setTable] = useState(tableKept);
  useSavedViewPanels({
    value: panels,
    onOpen: outcome => {
      if (outcome === 'unreadable') return;
      const open = () => { pendingPanels = null; takenByPage = serializePanels(outcome); make(outcome); };
      if (panelsWait) pendingPanels = open;
      else open();
    },
  });
  const rowsTable = useSavedViewTableState('rows', { personal: table, personalReady: true });
  tableKept = rowsTable.shown;
  shown = { panels, make, regroup: value => { if (!rowsTable.edit(value)) { tableKept = value; setTable(value); } } };
  return null;
}
function Frame() {
  platform = useHostPlatform();
  views = useSavedViews();
  tabs = useMainTab();
  const tab = useTabKey();
  useSavedViewSupport(SUPPORT);
  const [, again] = useState(0);
  redraw = () => again(n => n + 1);
  return outlet ? <Page key={tab} /> : null;
}
const tree = (store: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>;
const quiet = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done)); });
const move = async (go: () => void) => { act(go); await quiet(); };

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

type Part = 'q' | 'p' | 't' | 'c';
const stored = (store: Store): Record<Part, string> => {
  const row = store.rows.get('chart')!;
  if (row.kind !== 'menu-view') throw new Error('no menu view');
  return { q: new URLSearchParams(row.page as [string, string][]).get('q') ?? '', p: serializePanels(row.panels), t: JSON.stringify(row.tables ?? {}), c: row.savedScopeId?.startsWith('ELSEWHERE') ? row.savedScopeId : '' };
};
const madeIn = (panels: string) => (JSON.parse(panels) as MenuViewPanels['instances']).filter(({ id }) => id.startsWith('made')).map(({ id }) => id);

const ACTS = {
  shown: ['edit', 'editToStored', 'editBack', 'regroup', 'make', 'editChart', 'save', 'saveAs', 'confirm', 'refuse', 'openPrompt', 'answerPrompt', 'unmountPage', 'holdStart', 'saveHeld', 'leave', 'pick', 'renew', 'read', 'rename', 'scope'],
  hidden: ['return', 'returnFirst', 'close'],
  always: ['stored', 'answer', 'lose', 'page', 'deferPanels', 'applyPanels', 'theirCondition', 'theirSameCondition', 'theirOldCondition', 'theirPanels', 'theirGroups', 'theirNoGroups', 'theirOldGroups', 'theirElsewhere', 'store', 'storedLast', 'answerLast'],
} as const;
type Act = (typeof ACTS)[keyof typeof ACTS][number];
const EVERY: readonly Act[] = Object.values(ACTS).flat();

/** Plays one order and gives what went against the three. An act that cannot happen at its place is left out. */
async function play(order: readonly Act[]): Promise<string[]> {
  cleanup();
  listeners.clear();
  localStorage.clear();
  sessionStorage.clear();
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  tableKept = {};
  outlet = true;
  panelsWait = false;
  pendingPanels = null;
  takenByPage = null;
  let handedPanels: string | null = null;
  let handoverSeq = 0;
  let heldPrompt: { over: ReturnType<ReturnType<SavedViews['startSave']>['overwrite']>; version: number; handoverSeq: number; graph: string; record: number; visit: number } | null = null;
  let pickedAwaitingPanels: { theirs: number; copy: Record<Part, string> } | null = null;
  const wrong: string[] = [];
  /**
   * What each of the two stores holds that somebody else saved and this screen has not shown: single values, and a copy as a whole. `theirs` counts their saves:
   * `own` as of the last own one that went through, `known` as of the last pick or conflict the person saw. `cameWith`: the column groups the screen came with or
   * saved last, and `cameFrom` the whole copy. To have those back is no news to it. `renamed`: case (c). `swapped`: the store took the place of the other, and the record still has the number `at` of the store `from`.
   */
  const sideOf = (store: Store) => ({ store, write: store.update.bind(store), saveNew: store.save.bind(store), theirs: 0, own: 0, known: 0, cameWith: stored(store).t, cameFrom: '', unseen: [] as { part: Part; value: string }[], unshown: null as { groups: boolean } | null, entered: false, renamed: false, swapped: null as { at: number; from: Store; taken: boolean } | null });
  const sides = [sideOf(createFakeSavedViewStore([viewOf('one', '1')])), sideOf(createFakeSavedViewStore([viewOf('two', '5')]))] as const;
  let side: ReturnType<typeof sideOf> = sides[0];
  side.entered = true;
  /** What a store was sent and has not answered: `press` for an overwrite, `saveAs` for a new copy, none for a new name. */
  type Wrote = 'these' | 'other' | 'none';
  type Press = { panels: string; wrote: Wrote; known: number; record: number; visit: number; accepted: boolean; lost: boolean; confirmedVersion: number | null };
  type Sent = { of: typeof side; kind: 'overwrite' | 'saveAs' | 'rename'; press: Press | null; wrote: Wrote; panels: string; record: number; visit: number; sentAddress: string; store: () => Promise<void>; stored: boolean; went: boolean; done: () => void; fail: () => void };
  const waiting: Sent[] = [];
  const pressed: Press[] = [];
  /** The press that is being made, for the write it sends. */
  let making: Press | null = null;
  let heldStart: { start: ReturnType<SavedViews['startSave']>; graph: string; wrote: Wrote } | null = null;
  let last = '' as string;
  /** The own overwrites without an answer, from the record the screen has or from another one. */
  const running = (from: 'this record' | 'another') => waiting.filter(({ press }) => press !== null && (press.record === record) === (from === 'this record'));
  for (const of of sides) {
    of.store.save = draft => new Promise((done, reject) => {
      if (of !== side) wrong.push('sent Save As to a store that was replaced');
      const capturedPanels = draft.kind === 'menu-view' ? serializePanels(draft.panels) : '';
      const wrote: Wrote = draft.kind === 'menu-view' && outlet ? 'these' : 'none';
      let result: Awaited<ReturnType<Store['save']>>;
      const sent: Sent = {
        of, kind: 'saveAs', press: null, wrote, panels: capturedPanels, record, visit, sentAddress: window.location.pathname + window.location.search,
        stored: false, went: false, done: () => done(result), fail: () => reject(new Error('offline')),
        store: async () => { sent.stored = true; result = await of.saveNew(draft); sent.went = result.ok; },
      };
      waiting.push(sent);
    });
    of.store.update = (...args) => new Promise((done, reject) => {
      if (of !== side) wrong.push('sent to a store that was replaced');
      const [, patch, { expectedVersion }] = args, press = 'context' in patch ? making : null, { swapped } = of;
      if (press && running('this record').length > 0) wrong.push('sent while an overwrite of the record ran');
      if (press && waiting.some(other => other.press !== null && other.of === of && other.press.record === record)) wrong.push('two overwrites in flight for one record');
      const judged = !swapped || swapped.from === of.store || (expectedVersion > swapped.at && !swapped.taken);
      let result: Awaited<ReturnType<Store['update']>>;
      const sent: Sent = { of, kind: press ? 'overwrite' : 'rename', press, wrote: press ? ('panels' in patch ? press.wrote : 'none') : 'none', panels: press?.panels ?? '', record, visit, sentAddress: window.location.pathname + window.location.search, stored: false, went: false, done: () => { done(result); }, fail: () => { reject(new Error('offline')); }, store: async () => {
        sent.stored = true;
        const before = stored(of.store);
        const beforeVersion = of.store.rows.get('chart')!.version;
        result = await of.write(...args);
        sent.went = result.ok;
        if (!press) { if (result.ok) of.renamed = true; return; }
        if (of.renamed) press.accepted = true;
        if (!result.ok) return;
        const after = stored(of.store);
        const confirmedExact = press.confirmedVersion === beforeVersion;
        if (judged && !confirmedExact) {
          for (const { part, value } of of.unseen) if (before[part] === value && after[part] !== value) wrong.push(`(i) replaced unseen: ${part}`);
          if (of.unshown && 'panels' in patch && JSON.stringify(before) !== JSON.stringify(after)) wrong.push('(i) replaced a copy that was never shown as a whole');
          if (madeIn(before.p).some(id => !madeIn(after.p).includes(id))) wrong.push('(iii) dropped an own saved chart');
        }
        Object.assign(of, { unseen: confirmedExact ? [] : of.unseen.filter(({ part }) => before[part] === after[part]), unshown: null, own: of.theirs, ...(confirmedExact ? { known: of.theirs } : {}), cameWith: after.t, cameFrom: JSON.stringify(after), renamed: false, swapped: null });
      } };
      waiting.push(sent);
    });
  }

  let address = `/mars/${MENU}?v=1&q=1`, hidden = false, closed = false, count = 0, scope = false;
  /** Case (b), for the record the screen has. */
  let behind = false, record = 0, visit = 0;
  const begins = () => { if (running('this record').length + running('another').length > 0) behind = true; record += 1; };
  /** The view is handed to the screen again. In a store that took the place of another, at a number the record had reached, its copy counts as the open one. */
  const handedAgain = () => { const { swapped, store } = side; if (swapped && swapped.from !== store && store.rows.get('chart')!.version <= swapped.at) swapped.taken = true; };
  const conditions = ['1'];
  const q = () => new URLSearchParams((hidden ? address : window.location.search).split('?')[1]).get('q') ?? '';
  const edit = (value: string) => { conditions.push(value); return move(() => { platform.setPage({ q: value }); }); };
  const theirs = async (patch: Parameters<Store['update']>[1], part: Part) => {
    const was = stored(side.store)[part];
    await side.write('chart', patch, { expectedVersion: side.store.rows.get('chart')!.version });
    side.theirs += 1;
    const value = stored(side.store)[part];
    if (value === was) return;
    side.unshown = { groups: side.unshown?.groups === true || part === 't' };
    side.unseen = [...side.unseen.filter(other => other.part !== part), { part, value }];
  };
  const picked = (of: typeof side) => { Object.assign(of, { unseen: [], unshown: null, known: of.theirs, cameWith: stored(of.store).t, cameFrom: JSON.stringify(stored(of.store)) }); };
  /** The record's number is of another store, and this one has not reached it. */
  const numberIsHigher = (of: typeof side) => of.swapped !== null && of.swapped.at >= of.store.rows.get('chart')!.version;
  const land = async (sent: Sent) => {
    waiting.splice(waiting.indexOf(sent), 1);
    const beforeHolder = views.selected?.view.id ?? null;
    const beforeGraph = outlet ? serializePanels(shown.panels) : null;
    const beforeGuard = views.unsavedPanels;
    const saveAsMoved = sent.kind === 'saveAs' && (hidden || sent.visit !== visit || sent.of !== side || sent.sentAddress !== window.location.pathname + window.location.search);
    await act(async () => {
      if (!sent.stored) await sent.store();
      if (sent.kind === 'rename' && sent.went && !hidden && sent.visit === visit && sent.record === record && !behind && running('this record').length === 0) sent.of.renamed = false;
      sent.done();
    });
    await quiet();
    // Table B: a Save As answering after move, hide, return or store swap changes no holder, graph or guard.
    if (saveAsMoved) {
      if ((views.selected?.view.id ?? null) !== beforeHolder) wrong.push('moved Save As changed selected holder');
      if (outlet && serializePanels(shown.panels) !== beforeGraph) wrong.push('moved Save As changed graph');
      if (views.unsavedPanels !== beforeGuard) wrong.push('moved Save As changed unsavedPanels guard');
    }
  };
  const lose = async (sent: Sent) => {
    waiting.splice(waiting.indexOf(sent), 1);
    await act(async () => {
      if (!sent.stored) await sent.store();
      if (sent.press) {
        sent.press.lost = true;
        if (sent.went && (sent.press.record === record || sent.of === side)) behind = true;
      }
      sent.fail();
    });
    await quiet();
  };
  const comesBack = async (withPage: boolean) => {
    handedAgain();
    // The view hands out what is stored, which is not what a save on its way took, or the tab was closed and has no record.
    if (closed || running('this record').some(({ press }) => press!.panels !== stored(side.store).p)) begins();
    outlet = withPage;
    visit += 1;
    handedPanels = stored(side.store).p;
    takenByPage = null;
    await move(() => { tabs.activate('a', address); });
    hidden = false;
    closed = false;
  };
  const pageTookHanded = () => outlet && pendingPanels === null && (handedPanels === null || takenByPage === handedPanels || serializePanels(shown.panels) === handedPanels);
  const acts: Record<Act, () => unknown> = {
    edit: () => edit(`e${count}`),
    editToStored: () => edit(stored(side.store).q),
    editBack: () => edit(conditions.at(-2) ?? '1'),
    make: () => move(() => { shown.make({ version: 1, instances: [...(shown.panels?.instances ?? []), chartInstance(`made${count}`)] }); }),
    editChart: () => move(() => {
      const current = shown.panels?.instances ?? [];
      if (!current.length) return;
      const [first, ...rest] = current;
      shown.make({ version: 1, instances: [chartInstance(first!.id, `m${count}`), ...rest] });
    }),
    regroup: () => move(() => { shown.regroup(groups(`g${count}`)); }),
    save: () => {
      const of = side, handoverPending = outlet && handedPanels !== null && !pageTookHanded();
      const mine: Press = { panels: outlet ? serializePanels(shown.panels) : '', wrote: outlet ? 'these' : 'none', known: of.known, record, visit, accepted: behind || handoverPending || of.renamed || of.swapped !== null || running('another').length > 0, lost: false, confirmedVersion: null };
      const runs = running('this record').length > 0;
      pressed.push(mine);
      making = mine;
      return move(() => {
        const over = views.startSave().overwrite();
        const waitingList = over.waiting !== null;
        // The shell asks about the values of another Scope first, and the person agrees.
        of.unseen = of.unseen.filter(({ value }) => value !== over.loss?.crossScope?.savedScopeId);
        void over.save().then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
          if (mine.lost) { if (last !== 'unavailable') wrong.push(`a lost press ended as ${last}`); return; }
          if ((last === 'saving') !== runs || !['saved', 'conflict', 'saving', ...(waitingList ? ['list-unread'] : [])].includes(last)) wrong.push(`a press ended as ${last}`);
          const refused = last === 'conflict';
          if (refused && !mine.accepted && of.theirs === Math.max(mine.known, of.own)) wrong.push('(ii) conflicted with oneself');
          if (mine.record === record && result.ok) behind = running('another').length > 0;
          if (result.ok && mine.visit === visit) handedPanels = null;
        });
      }).finally(() => { making = null; });
    },
    saveAs: () => {
      // Sent with isCurrent: () => false so a cancelled Save As never hijacks the selection of the 'chart' record under test, while exercising Table B's cancelled/moved Save As cells.
      return move(() => { void views.saveAs({ name: `copy-${count}`, kind: 'menu-view', isCurrent: () => false }); });
    },
    confirm: async () => {
      const of = side;
      const runs = running('this record').length > 0;
      const startGraph = outlet ? serializePanels(shown.panels) : '';
      const startWrote: Wrote = outlet ? 'these' : 'none';
      let over = views.startSave().overwrite();
      if (over.waiting) {
        const next = await over.waiting;
        await quiet();
        over = next;
      }
      const ver = over.loss?.newerCopy?.version ?? null;
      if (ver === null) return;
      const mine: Press = { panels: startGraph, wrote: startWrote, known: of.known, record, visit, accepted: true, lost: false, confirmedVersion: ver };
      pressed.push(mine);
      making = mine;
      return move(() => {
        of.unseen = of.unseen.filter(({ value }) => value !== over.loss?.crossScope?.savedScopeId);
        void over.save({ confirmedVersion: ver }).then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
          if (mine.lost) { if (last !== 'unavailable') wrong.push(`a lost press ended as ${last}`); return; }
          if ((last === 'saving') !== runs || !['saved', 'conflict', 'saving', 'newer-copy', 'list-unread'].includes(last)) wrong.push(`a confirmed press ended as ${last}`);
          if (mine.record === record && result.ok) behind = running('another').length > 0;
          if (result.ok && mine.visit === visit) handedPanels = null;
        });
      }).finally(() => { making = null; });
    },
    refuse: () => {
      // Opens the question (if any) and declines it: nothing is sent.
      const over = views.startSave().overwrite();
      void over.loss;
    },
    openPrompt: async () => {
      const startGraph = outlet ? serializePanels(shown.panels) : '';
      let over = views.startSave().overwrite();
      if (over.waiting) {
        const next = await over.waiting;
        await quiet();
        over = next;
      }
      const ver = over.loss?.newerCopy?.version ?? null;
      if (ver === null) return;
      heldPrompt = { over, version: ver, handoverSeq, graph: startGraph, record, visit };
    },
    answerPrompt: async () => {
      if (!heldPrompt) return;
      const prompt = heldPrompt;
      heldPrompt = null;
      const of = side;
      const mine: Press = { panels: prompt.graph, wrote: prompt.graph ? 'these' : 'none', known: of.known, record: prompt.record, visit: prompt.visit, accepted: true, lost: false, confirmedVersion: prompt.version };
      pressed.push(mine);
      making = mine;
      const handoverReplaced = prompt.handoverSeq !== handoverSeq;
      return move(() => {
        void prompt.over.save({ confirmedVersion: prompt.version }).then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
          if (handoverReplaced && result.ok) wrong.push('accepted stale prompt after replacement handover');
          if (mine.record === record && result.ok) behind = running('another').length > 0;
          if (result.ok && mine.visit === visit) handedPanels = null;
        });
      }).finally(() => { making = null; });
    },
    unmountPage: () => { if (!outlet) return undefined; outlet = false; return move(() => { redraw(); }); },
    holdStart: () => { heldStart = { start: views.startSave(), graph: outlet ? serializePanels(shown.panels) : '', wrote: outlet ? 'these' : 'none' }; },
    saveHeld: () => {
      if (!heldStart) return undefined;
      const { start, graph, wrote } = heldStart;
      heldStart = null;
      const of = side, mine: Press = { panels: graph, wrote, known: of.known, record, visit, accepted: true, lost: false, confirmedVersion: null };
      pressed.push(mine);
      making = mine;
      return move(() => {
        const over = start.overwrite();
        void over.save().then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
          if (!['saved', 'conflict', 'saving', 'list-unread', 'unavailable'].includes(last)) wrong.push(`a held start ended as ${last}`);
          if (result.ok && mine.visit === visit) handedPanels = null;
        });
      }).finally(() => { making = null; });
    },
    stored: async () => { const next = waiting.find(sent => !sent.stored); if (next) await next.store(); },
    storedLast: async () => { const next = waiting.filter(sent => !sent.stored).at(-1); if (next) await next.store(); },
    answer: () => (waiting.length > 0 ? land(waiting[0]!) : undefined),
    answerLast: () => (waiting.length > 0 ? land(waiting.at(-1)!) : undefined),
    lose: () => (waiting.length > 0 ? lose(waiting[0]!) : undefined),
    leave: async () => { address = window.location.pathname + window.location.search; await move(() => { tabs.open('b', `/mars/${MENU}?v=1&q=zz`); }); hidden = true; },
    close: () => { act(() => { tabs.forget('a'); }); closed = true; },
    return: () => comesBack(true),
    returnFirst: () => comesBack(false),
    page: () => { if (outlet) return undefined; outlet = true; return move(() => { redraw(); }); },
    deferPanels: () => { panelsWait = true; },
    applyPanels: async () => {
      panelsWait = false;
      if (pendingPanels) await move(() => { pendingPanels?.(); });
      if (pickedAwaitingPanels && pageTookHanded()) {
        const { theirs: atPick, copy } = pickedAwaitingPanels;
        pickedAwaitingPanels = null;
        side.known = Math.max(side.known, atPick);
        side.cameWith = copy.t;
        if (side.theirs === atPick) picked(side);
      }
    },
    pick: async () => {
      const copy = stored(side.store);
      const atPick = side.theirs;
      handedPanels = copy.p;
      handoverSeq += 1;
      takenByPage = null;
      await move(() => { void views.select('chart'); });
      if (pageTookHanded()) { picked(side); pickedAwaitingPanels = null; }
      else pickedAwaitingPanels = { theirs: atPick, copy };
      Object.assign(side, { renamed: false, swapped: null });
      behind = false;
      begins();
    },
    renew: () => { handedAgain(); handedPanels = stored(side.store).p; handoverSeq += 1; takenByPage = null; begins(); return move(() => { listeners.forEach(listener => listener()); }); },
    scope: () => { handedAgain(); handedPanels = stored(side.store).p; handoverSeq += 1; takenByPage = null; begins(); scope = !scope; return move(() => { platform.setGlobal({ scopeId: scope ? 'MEM2' : 'MEM' }); }); },
    read: () => move(() => { views.refresh(); }),
    rename: async () => { act(() => { void views.update('chart', { name: `n${count}` }, { expectedVersion: side.store.rows.get('chart')!.version }); }); await quiet(); },
    theirCondition: () => theirs({ page: [['q', `c${count}`]] }, 'q'),
    theirSameCondition: () => theirs({ page: [['q', q()]] }, 'q'),
    theirOldCondition: () => theirs({ page: [['q', '1']] }, 'q'),
    theirPanels: () => theirs({ panels: charts(`c${count}`) }, 'p'),
    theirGroups: () => theirs({ tables: { rows: groups(`c${count}`) } }, 't'),
    theirNoGroups: () => theirs({ tables: {} }, 't'),
    theirOldGroups: () => theirs({ tables: { rows: groups('one') } }, 't'),
    theirElsewhere: () => theirs({ savedScopeId: `ELSEWHERE${count}`, context: { lineNames: ['L1'] } }, 'c'),
    store: async () => {
      const from = side, kept = Array.from({ length: sessionStorage.length }, (_, at) => sessionStorage.key(at)!).find(key => key.includes('open-version') && key.includes('"a"'));
      side = side === sides[0] ? sides[1] : sides[0];
      side.swapped = (from.swapped && { ...from.swapped, taken: false }) ?? { at: Number.parseInt(sessionStorage.getItem(kept!)!, 10), from: from.store, taken: false };
      Object.assign(side, { cameWith: from.cameWith, cameFrom: from.cameFrom });
      if (!side.entered) {
        const { q, p, t } = stored(side.store);
        Object.assign(side, { entered: true, theirs: side.theirs + 1, unseen: [{ part: 'q', value: q }, { part: 'p', value: p }, { part: 't', value: t }], unshown: { groups: true } });
      }
      record += 1;
      await move(() => { drawn.rerender(tree(side.store)); }); },
  };
  /** Takes what the screen shows now off what it has not shown. */
  const look = () => {
    side.unseen = side.unseen.filter(({ part, value }) => part !== 't' || value !== side.cameWith);
    if (JSON.stringify(stored(side.store)) === side.cameFrom) side.unshown = null;
    if (hidden) return;
    const now: Record<Part, string | null> = { q: q(), p: outlet ? serializePanels(shown.panels) : null, t: JSON.stringify({ rows: tableKept }), c: null }, held = stored(side.store);
    side.unseen = side.unseen.filter(({ part, value }) => now[part] !== value);
    if (side.unshown && now.q === held.q && now.p === held.p && (!side.unshown.groups || now.t === held.t || side.cameWith === held.t)) side.unshown = null;
  };
  const run = async (next: Act) => {
    if (hidden ? (ACTS.shown as readonly Act[]).includes(next) : (ACTS.hidden as readonly Act[]).includes(next)) return;
    if (!outlet && (next === 'make' || next === 'editChart' || next === 'regroup' || next === 'save')) return;
    count += 1;
    await acts[next]();
    look();
  };

  window.history.replaceState(null, '', address);
  const drawn = render(tree(side.store));
  await quiet();
  expect(views.status).toBe('ready');
  act(() => { tabs.setSeveral(true); });
  await run('pick');
  expect(views.selected?.view.id).toBe('chart');
  for (const next of order) await run(next);
  // The person comes back, everything is answered, and one more changed condition is saved.
  await run('return');
  await run('page');
  await run('applyPanels');
  while (waiting.length > 0) await run('answer');
  await run('edit');
  await run('save');
  while (waiting.length > 0) await run('answer');
  if ((last as string) === 'conflict') {
    await run('read');
    await run('confirm');
    while (waiting.length > 0) await run('answer');
    if (last !== 'saved' && !numberIsHigher(side)) wrong.push(`a conflict was followed by ${last}`);
  }
  if (pressed.length > 0) wrong.push('a press was never answered');
  return [...new Set(wrong)];
}
async function playAll(orders: Iterable<readonly Act[]>) {
  const failed: string[] = [];
  let played = 0;
  for (const order of orders) {
    const wrong = await play(order);
    played += 1;
    if (wrong.length > 0) failed.push(`${order.join(', ')}: ${wrong.join('; ')}`);
  }
  return { played, failed: failed.join('\n') };
}

/** The same numbers in each run. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}
function* drawnOrders(seed: number, count: number): Generator<readonly Act[]> {
  const below = numbers(seed);
  for (let i = 0; i < count; i++) yield Array.from({ length: 3 + below(6) }, () => EVERY[below(EVERY.length)]!);
}

type Small = 'make' | 'save' | 'answer' | 'leave' | 'return';
/**
 * Every order of the small set up to `steps`. Left out: what cannot happen (an answer without a save on its way, an act of a tab that is not shown), orders
 * without a save, two charts made in a row, and an order that `play` ends like a shorter one, since it lets the tab return and every save be answered.
 */
function smallOrders(steps: number): readonly (readonly Small[])[] {
  const found: (readonly Small[])[] = [];
  const grow = (order: readonly Small[], hidden: boolean, waiting: number) => {
    const last = order.at(-1);
    if (order.includes('save') && last !== 'return' && !(last === 'answer' && !hidden)) found.push(order);
    if (order.length === steps) return;
    if (waiting > 0) grow([...order, 'answer'], hidden, waiting - 1);
    if (hidden) { grow([...order, 'return'], false, waiting); return; }
    if (last !== 'make') grow([...order, 'make'], false, waiting);
    grow([...order, 'save'], false, waiting + 1);
    grow([...order, 'leave'], true, waiting);
  };
  grow([], false, 0);
  return found;
}

/**
 * Every order up to `steps` of a save whose storing and answer lie apart, with one other window's save in between: that one puts the first column groups back,
 * or changes only what another Scope has. The person can group the columns once, save twice, and leave the tab and come back once; the session or the Scope
 * can change once. Left out: orders without the other window's save after a stored one, or without a return after it, which take no copy.
 */
function splitOrders(steps: number): readonly (readonly Act[])[] {
  const found: (readonly Act[])[] = [];
  const grow = (order: readonly Act[]) => {
    const count = (...acts: readonly Act[]) => order.filter(act => acts.includes(act)).length;
    const their = order.findIndex(act => act === 'theirOldGroups' || act === 'theirElsewhere'), hidden = count('leave') > count('return');
    if (their > 0 && order.indexOf('return') > their) found.push(order);
    if (order.length === steps) return;
    const next: Act[] = [];
    if (!hidden) {
      if (count('regroup') === 0) next.push('regroup');
      if (count('save') < 2) next.push('save');
      if (count('leave') === 0 && count('save') > 0) next.push('leave');
      if (count('renew', 'scope') === 0 && count('save') > 0) next.push('renew', 'scope');
    } else next.push('return');
    if (count('stored', 'answer') < count('save')) { if (order.at(-1) !== 'stored') next.push('stored'); next.push('answer'); }
    if (their < 0 && count('stored', 'answer') > 0) next.push('theirOldGroups', 'theirElsewhere');
    for (const act of next) grow([...order, act]);
  };
  grow([]);
  return found;
}

/**
 * Every order of one save, stored and answered apart, one new name the person gives, stored and answered in any order with it, one other window that puts the
 * first condition or column groups back after the save is stored, and one leave.
 * Left out: an order that `play` ends like a shorter one, since it lets the tab return, answers what is left in turn and saves once more.
 */
function renameOrders(): readonly (readonly Act[])[] {
  const found: (readonly Act[])[] = [];
  for (const [change, back] of [['edit', 'theirOldCondition'], ['regroup', 'theirOldGroups']] as const) {
    const grow = (order: readonly Act[]) => {
      const has = (act: Act) => order.includes(act), waiting = (has('rename') ? 2 : 1) - order.filter(act => act === 'answer' || act === 'answerLast').length;
      if (has(back) && has('rename') && !(order.at(-1) === 'answer' && !has('leave'))) found.push(order);
      if (!has('stored') && !has('answer')) grow([...order, 'stored']);
      if (!has(back) && (has('stored') || has('answer'))) grow([...order, back]);
      if (!has('rename') && !has('leave')) grow([...order, 'rename']);
      if (waiting > 0 && !has('answer')) grow([...order, 'answer']);
      if (waiting === 2 && !has('answerLast')) grow([...order, 'answerLast']);
      if (!has('leave') && has('rename')) grow([...order, 'leave']);
    };
    grow([change, 'save']);
  }
  // Finding 1: a colleague changes the condition and puts the old one back before the own write reaches the store (or with no own write), and an overwrite that is stored and loses its answer.
  const starts: readonly (readonly Act[])[] = [
    ['edit', 'theirCondition', 'theirOldCondition'],
    ['edit', 'save', 'theirCondition', 'theirOldCondition'],
    ['edit', 'save', 'stored', 'theirOldCondition'],
  ];
  for (const start of starts) {
    const hasSave = start.includes('save'), loses = start.includes('stored');
    const grow = (order: readonly Act[]) => {
      const has = (act: Act) => order.includes(act);
      const answered = order.filter(act => act === 'answer' || act === 'answerLast' || act === 'lose').length;
      const waiting = (hasSave ? 1 : 0) + (has('rename') ? 1 : 0) - answered;
      if (has('rename') && has('leave') && (!loses || has('lose'))) found.push(order);
      if (!has('rename') && !has('leave')) grow([...order, 'rename']);
      if (!has('leave') && has('rename')) grow([...order, 'leave']);
      if (loses && has('rename') && !has('lose') && waiting > 0) grow([...order, 'lose']);
      if (!loses && waiting > 0 && !has('answer') && (hasSave || has('leave'))) grow([...order, 'answer']);
      if (waiting === 2 && !has('answerLast')) grow([...order, 'answerLast']);
    };
    grow(start);
  }
  return found;
}

/** A row takes a few seconds, and many times that beside every other suite. One that is cut off goes on playing into the next row. */
const LOADED = 180_000;

describe('an overwrite in generated orders (#4523)', () => {
  it('goes against none of the three in every order of make, save, answer, leave and return up to six steps', { timeout: LOADED }, async () => {
    const { played, failed } = await playAll(smallOrders(6));
    expect(failed).toBe('');
    expect(played).toBe(507);
  });

  it.each([0, 1, 2])('goes against none of the three in every order of a save that is stored before it is answered, up to seven steps (part %d of three)', { timeout: LOADED }, async part => {
    const { played, failed } = await playAll(splitOrders(7).filter((_, at) => at % 3 === part));
    expect(failed).toBe('');
    expect(played).toBe(410);
  });

  it('goes against none of the three in every order of a save, a new name and what another window puts back', { timeout: LOADED }, async () => {
    const { played, failed } = await playAll(renameOrders());
    expect(failed).toBe('');
    expect(played).toBe(250);
  });

  it.each([1000, 2000, 3000])('goes against none of the three in the orders drawn from %d', { timeout: LOADED }, async seed => {
    expect(await playAll(drawnOrders(seed, 200))).toEqual({ played: 200, failed: '' });
  });

  it('catches late-registration loss, pick-before-registration loss, and chart setting loss', { timeout: LOADED }, async () => {
    const targeted: readonly (readonly Act[])[] = [
      ['make', 'edit', 'save', 'stored', 'edit', 'leave', 'returnFirst', 'deferPanels', 'page', 'answer', 'save'],
      ['make', 'editChart', 'save', 'stored', 'edit', 'leave', 'returnFirst', 'deferPanels', 'page', 'answer', 'save'],
      ['leave', 'returnFirst', 'theirPanels', 'pick', 'deferPanels', 'page', 'save'],
      ['edit', 'save', 'leave', 'deferPanels', 'return', 'save'],
    ];
    expect(await playAll(targeted)).toEqual({ played: targeted.length, failed: '' });
  });

  it('an older start answered after a newer save does not drop the newer saved chart (C1)', { timeout: LOADED }, async () => {
    const orders: (readonly Act[])[] = [
      ['holdStart', 'make', 'save', 'answer', 'saveHeld', 'answer'],
      ['holdStart', 'make', 'save', 'answer', 'read', 'saveHeld', 'answer'],
      ['edit', 'holdStart', 'make', 'save', 'answer', 'saveHeld', 'answer'],
      ['holdStart', 'theirCondition', 'make', 'save', 'answer', 'read', 'confirm', 'answer', 'saveHeld', 'answer'],
      ['holdStart', 'rename', 'answer', 'saveHeld', 'answer'],
    ];
    expect(await playAll(orders)).toEqual({ played: orders.length, failed: '' });
  });
});
