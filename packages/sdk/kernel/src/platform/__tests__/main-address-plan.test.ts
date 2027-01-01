import { act, renderHook } from '@testing-library/react';
import { House } from 'lucide-react';
import { expect, it, vi } from 'vitest';
import { groupId, type Pair } from '@ap/contracts';
import { withHiddenState } from '../../context/hiddenState';
import type { PlatformLocation } from '../../context/location';
import { createPageNavigation } from '../../context/pageNavigation';
import { createRegistry } from '../../registry/registry';
import { createMyMenuPick } from '../../saved-view/my-menus';
import { noContext, testSpace } from '../../testing';
import * as entryMemos from '../entry-memos';
import {
  isDropped, planPop, planPopArrival, planRewrite, planWrite, prepareWrite, settlePop,
  type BrowserPop, type Plan, type Traversal, type WriteRequest,
} from '../main-address-plan';
import { applySideEdit, withTabStamp, type SideScreen, type TabStamp } from '../tab-stamp';
import { useMainAddress, type MainAddressEntry } from '../main-address';
import { createNavigationGuard } from '../navigationGuard';
import { createOriginProofs, originPosition, type OriginRecord } from '../return-origin';

const group = groupId('address-plan');
const source = '/mars/source';
const detail = '/mars/detail';
const start = source + '?v=1';
const destination = detail + '?v=1';
const seg = 'active';
const idx = 3;
const destinationIndex = 1;
const hiddenKeys = ['privateKey'];
const hidden: Pair[] = [['privateKey', 'hidden']];
const menu = {
  group, icon: House, label: { ko: '메뉴', en: 'Menu' }, description: { ko: '', en: '' },
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, pageKeys: [],
  features: { export: false, savedView: false, annotate: false, compare: false },
};
const registry = createRegistry({
  groups: [{ id: group, label: { ko: '그룹', en: 'Group' }, icon: House, space: testSpace().id }],
  spaces: [testSpace({ homeMenuId: 'source' })],
  menus: [
    { ...menu, id: 'source', path: source, primary: true },
    { ...menu, id: 'detail', path: detail, pageKeys: ['returnTo', ...hiddenKeys], hiddenPageKeys: hiddenKeys },
  ],
});
const env = {
  registry,
  originProofs: createOriginProofs(registry, () => true),
  currentGeneration: true,
  gen: 'generation',
  generation: Symbol(),
  traversalFrom: () => ({ owner: {}, departureMenuId: 'source', departureScopeId: null }),
};
const initialGeneration = Symbol();
const entry: MainAddressEntry = { idx, seg, arrival: { url: start, hidden: [], rewrite: false, generation: initialGeneration, visitKey: initialGeneration } };
const state = { apIdx: destinationIndex, apSeg: seg, apHidden: { v: 1, pairs: hidden } };
const browser: BrowserPop = { idx: destinationIndex, seg, url: destination, state, hiddenKeys };
const record: OriginRecord = {
  returnTo: start, sourceMenuId: 'source', scopeId: null, carried: {},
  destination: { menuId: 'detail', params: {}, selectors: [] },
};

it('detects a dropped entry rewrite whose only difference is the first screen’s place', () => {
  const stamp = { owner: 'owner', tab: 'tab', side: [], step: 'same' };
  const before = { url: start, state: withTabStamp(state, stamp) };
  const asked = { url: start, state: withTabStamp(state, { ...stamp, first: 'promoted' }) };
  expect(isDropped('replace', before, asked, { ...before, state: structuredClone(before.state) })).toBe(true);
  expect(isDropped('replace', before, asked, { ...asked, state: structuredClone(asked.state) })).toBe(false);
});

it('resumes the recorded conditions when history changes only the first place', () => {
  const stamp = { owner: 'owner', tab: 'tab', side: [], step: 'same' };
  const from = { ...entry, stamp: { ...stamp, first: 'promoted' } };
  const result = planPopArrival(from, { ...browser, stamp }, entry.arrival, undefined, env);
  expect(result.move.kind).toBe('traversal');
  expect(result.entry.arrival).toMatchObject({ visitKey: env.generation, resumed: true, url: start });
});

it.each<{ name: string; position: Pick<BrowserPop, 'idx' | 'seg'>; tracker: Traversal; result: string }>([
  { name: 'compensating index in the same segment', position: entry, tracker: { kind: 'guarded', compensating: idx }, result: 'compensated' },
  { name: 'compensating index in another segment', position: { idx, seg: 'foreign' }, tracker: { kind: 'guarded', compensating: idx }, result: 'fresh' },
  { name: 'replaying index in the same segment', position: browser, tracker: { kind: 'guarded', replaying: destinationIndex }, result: 'replayed' },
  { name: 'replaying index in another segment', position: { idx: destinationIndex, seg: 'foreign' }, tracker: { kind: 'guarded', replaying: destinationIndex }, result: 'fresh' },
  { name: 'idle tracker', position: browser, tracker: { kind: 'idle' }, result: 'fresh' },
])('settles a pop with $name as $result', ({ position, tracker, result }) => {
  expect(settlePop(entry, position, tracker)).toBe(result);
});

const compensation = {
  kind: 'compensate',
  delta: destinationIndex - idx,
  originIndex: idx,
  destinationIndex,
  change: { from: start, to: destination, hiddenKeys },
  raw: destination,
  restoreHidden: hidden,
  focus: 'page',
} satisfies Plan;
const uncompensable = { kind: 'arrive', idx: destinationIndex, report: 'NavGuardUncompensable' } satisfies Plan;
it.each<{ name: string; at: BrowserPop; blocked: boolean; hasGo: boolean; expected: Plan }>([
  { name: 'unblocked', at: browser, blocked: false, hasGo: true, expected: { kind: 'arrive', idx: destinationIndex } },
  { name: 'blocked across menus', at: browser, blocked: true, hasGo: true, expected: compensation },
  { name: 'blocked within a menu', at: { ...browser, url: start + '&q=other', hiddenKeys: [] }, blocked: true, hasGo: true,
    expected: { ...compensation, raw: start + '&q=other', change: { ...compensation.change, to: start + '&q=other', hiddenKeys: [] },
      restoreHidden: [], focus: undefined } },
  { name: 'blocked with a null index', at: { ...browser, idx: null }, blocked: true, hasGo: true, expected: { ...uncompensable, idx: null } },
  { name: 'blocked in a foreign segment', at: { ...browser, seg: 'foreign' }, blocked: true, hasGo: true, expected: uncompensable },
  { name: 'blocked at the same index', at: { ...browser, idx }, blocked: true, hasGo: true, expected: { ...uncompensable, idx } },
  { name: 'blocked without go', at: browser, blocked: true, hasGo: false, expected: uncompensable },
])('plans a pop when $name', ({ at, blocked, hasGo, expected }) => {
  expect(planPop(entry, at, { blocked, hasGo })).toEqual(expected);
});

const arrived = { url: destination, hidden, rewrite: false };
it('restores an origin under the arrival owner in the same segment and Scope', () => {
  const acceptance = planPopArrival(entry, browser, arrived, record, env);
  expect(acceptance.entry.arrival.origin?.proofs).toBe(env.originProofs);
  expect(acceptance.entry.arrival.origin?.record).toBe(record);
  expect(acceptance.memos).toEqual([]);
});

it('arrives without an origin when there is no record', () => {
  expect(planPopArrival(entry, browser, arrived, undefined, env).entry.arrival.origin).toBeUndefined();
});

it('invalidates a segment boundary before restoring an origin', () => {
  const acceptance = planPopArrival(entry, { ...browser, seg: 'foreign' }, arrived, record, env);
  expect(acceptance.memos).toEqual([{ kind: 'invalidate', reason: 'boundary' }]);
  expect(acceptance.entry.arrival.origin).toBeUndefined();
});

it('invalidates a Scope change before restoring an origin', () => {
  const acceptance = planPopArrival(entry, browser, { ...arrived, url: destination + '&scopeId=S1' }, record, env);
  expect(acceptance.memos).toEqual([{ kind: 'invalidate', reason: 'scope' }]);
  expect(acceptance.entry.arrival.origin).toBeUndefined();
});

it('plans a failed replay push as a traversal without restoring an origin or focusing before the push', () => {
  const next = destination + '&returnTo=' + encodeURIComponent(start);
  const request: WriteRequest = { next, how: 'push', options: { kind: 'failed-pop', restoreHidden: hidden, focus: 'page' } };
  const target = prepareWrite(entry, request, next, {
    addressStateMode: false, hiddenKeysFor: () => hiddenKeys, menuFor: () => undefined,
  })!;
  const plan = planWrite(entry, request, {
    kind: 'admitted', target, browser: { url: start, state: { apIdx: idx, apSeg: seg } },
    here: idx, hereSeg: seg, stamping: true, newSegment: null,
  });
  expect(plan.kind).toBe('ready');
  if (plan.kind !== 'ready') throw new Error('Expected a write plan');
  expect(plan.focus).toBeUndefined();
  const acceptance = plan.nextEntry({ url: next, state: { apIdx: idx + 1, apSeg: seg } }, env);
  expect(acceptance.move.kind).toBe('traversal');
  expect(acceptance.entry.arrival.visitKey).toBe(env.generation);
  expect(acceptance.entry.arrival.visitKey).not.toBe(entry.arrival.visitKey);
  expect(acceptance.memos).toContainEqual({ kind: 'origin', step: originPosition(seg, idx + 1), index: idx + 1, origin: undefined });
});

it('mints a fresh visitKey for a same-menu failed replay push even when continuesVisit is true', () => {
  const next = start + '&page=2';
  const request: WriteRequest = { next, how: 'push', options: { kind: 'failed-pop' } };
  const target = prepareWrite(entry, request, next, {
    addressStateMode: false, hiddenKeysFor: () => [], menuFor: () => undefined,
  })!;
  const plan = planWrite(entry, request, {
    kind: 'admitted', target, browser: { url: start, state: { apIdx: idx, apSeg: seg } },
    here: idx, hereSeg: seg, stamping: true, newSegment: null,
  });
  expect(plan.kind).toBe('ready');
  if (plan.kind !== 'ready') throw new Error('Expected a write plan');
  const acceptance = plan.nextEntry({ url: next, state: { apIdx: idx + 1, apSeg: seg } }, env);
  expect(acceptance.move.kind).toBe('traversal');
  expect(acceptance.entry.arrival.visitKey).toBe(env.generation);
  expect(acceptance.entry.arrival.visitKey).not.toBe(entry.arrival.visitKey);
});

it('preserves the fragment only for opted-in replacements and existing arrival rewrites', () => {
  const optedIn = { keepFragment: true };
  const write = (how: WriteRequest['how'], options: WriteRequest['options']) => {
    const request: WriteRequest = { next: destination, how, options };
    const target = prepareWrite(entry, request, destination, {
      addressStateMode: true, hiddenKeysFor: () => [], menuFor: () => undefined,
    })!;
    const plan = planWrite(entry, request, {
      kind: 'admitted', target, browser: { url: start, state: { apIdx: idx, apSeg: seg } },
      here: idx, hereSeg: seg, stamping: true, newSegment: null,
    });
    if (plan.kind !== 'ready') throw new Error('Expected a write plan');
    return plan.calls;
  };
  expect(write('replace', { kind: 'navigate', ...optedIn })).toEqual([expect.objectContaining({ kind: 'replace', keepFragment: true })]);
  expect(write('replace', { kind: 'navigate' })).toEqual([expect.objectContaining({ kind: 'replace', keepFragment: false })]);
  expect(write('replace', { kind: 'redirect' })).toEqual([expect.objectContaining({ kind: 'replace', keepFragment: true })]);
  expect(write('push', { kind: 'navigate', ...optedIn })).toEqual([expect.objectContaining({ kind: 'push', url: destination })]);
});

it('knows a tab that was brought back until the person goes somewhere in it', () => {
  const stamped = (tab: string) => ({ owner: 'user', tab, side: [] });
  const write = (from: MainAddressEntry, next: string, how: WriteRequest['how'], options: WriteRequest['options']) => {
    const request: WriteRequest = { next, how, options };
    const target = prepareWrite(from, request, next, { addressStateMode: false, hiddenKeysFor: () => [], menuFor: () => undefined })!;
    const plan = planWrite(from, request, {
      kind: 'admitted', target, browser: { url: from.arrival.url, state: { apIdx: from.idx, apSeg: seg } },
      here: from.idx, hereSeg: seg, stamping: true, newSegment: null,
    });
    if (plan.kind !== 'ready') throw new Error('Expected a write plan');
    return plan.nextEntry({ url: next, state: { apIdx: from.idx! + (how === 'push' ? 1 : 0), apSeg: seg } }, env).entry;
  };
  const first: MainAddressEntry = { ...entry, stamp: stamped('a') };
  const back = write(first, destination, 'push', { kind: 'navigate', tab: stamped('b') });
  expect(back.arrival.resumed).toBe(true);
  // The address the menu fills in itself is still the same arrival.
  expect(write(back, destination, 'replace', { kind: 'address-open' }).arrival.resumed).toBe(true);
  expect(write(back, start, 'push', { kind: 'navigate' }).arrival.resumed).toBeUndefined();
  // To arrive in a tab by a link is an address of the person's own.
  expect(write(first, destination, 'push', { kind: 'navigate', tab: stamped('b'), arrives: true }).arrival.resumed).toBeUndefined();
});

it('tracks a sidebar arrival pick on the accepted address and clears it on a new address, Back/Forward, or another tab', () => {
  const stamped = (tab: string) => ({ owner: 'user', tab, side: [] });
  const write = (from: MainAddressEntry, next: string, how: WriteRequest['how'], options: WriteRequest['options']) => {
    const request: WriteRequest = { next, how, options };
    const target = prepareWrite(from, request, next, { addressStateMode: false, hiddenKeysFor: () => [], menuFor: () => undefined });
    if (target === null) throw new Error('Expected an admitted write');
    const plan = planWrite(from, request, {
      kind: 'admitted', target, browser: { url: from.arrival.url, state: { apIdx: from.idx, apSeg: seg } },
      here: from.idx, hereSeg: seg, stamping: true, newSegment: null,
    });
    if (plan.kind !== 'ready') throw new Error('Expected a write plan');
    return plan.nextEntry({ url: next, state: { apIdx: from.idx! + (how === 'push' ? 1 : 0), apSeg: seg } }, env).entry;
  };
  const first: MainAddressEntry = { ...entry, stamp: stamped('a') };
  const picked = write(first, destination, 'push', {
    kind: 'navigate',
    myMenuPick: createMyMenuPick({ menuId: 'm', viewId: 'y', kind: 'arrival', generation: () => true, isCurrent: () => true }),
  });
  expect(picked.arrival.picked).toBe(true);
  expect(write(picked, destination, 'replace', { kind: 'redirect' }).arrival.picked).toBe(true);
  expect(write(picked, destination, 'replace', { kind: 'materialize' }).arrival.picked).toBe(true);
  expect(write(picked, destination, 'replace', { kind: 'address-open' }).arrival.picked).toBe(true);
  // A new address on the same menu ends the picked arrival.
  expect(write(picked, `${destination}?filter=other`, 'push', { kind: 'navigate' }).arrival.picked).toBeUndefined();
  expect(write(picked, `${destination}?filter=other`, 'replace', { kind: 'navigate' }).arrival.picked).toBeUndefined();
  // Switching to another tab ends the picked arrival.
  expect(write(picked, destination, 'push', { kind: 'navigate', tab: stamped('b') }).arrival.picked).toBeUndefined();
  expect(write(picked, destination, 'push', { kind: 'navigate', tab: stamped('b'), arrives: true }).arrival.picked).toBeUndefined();
  // Back/Forward ends the picked arrival.
  const popped = planPopArrival(picked, { idx: 0, seg, stamp: stamped('a'), window: undefined, over: undefined }, { url: start, hidden: [], rewrite: false }, undefined, env);
  expect(popped.entry.arrival.picked).toBeUndefined();
});

it('discards a rewrite from a stale arrival', () => {
  expect(planRewrite(entry, { kind: 'rewrite-arrival', arrival: { ...entry.arrival } }, state)).toEqual({ kind: 'none' });
});

it('rewrites an arrival with its hidden state and redirect', () => {
  const arrival = { ...entry.arrival, hidden };
  const currentState = { apIdx: idx, apSeg: seg };
  expect(planRewrite({ ...entry, arrival }, { kind: 'rewrite-arrival', arrival }, currentState)).toEqual({
    kind: 'rewrite',
    call: { kind: 'replace', url: start, keepFragment: true, state: withHiddenState(currentState, hidden) },
    redirect: start,
    shows: 'same',
  });
});

it('rewrites a legacy arrival without redirecting or replacing its state', () => {
  expect(planRewrite(entry, { kind: 'rewrite-legacy', arrival: entry.arrival }, state)).toEqual({
    kind: 'rewrite',
    call: { kind: 'replace', url: start, keepFragment: true, state },
    shows: 'same',
  });
});

function mountAddress() {
  let url = start;
  let historyState: unknown = { apIdx: idx, apSeg: seg };
  const readState = vi.fn(() => historyState);
  const push = (next: string, state?: unknown) => { url = next; historyState = state; };
  const location: PlatformLocation = {
    read: () => url, readState, push, replace: (next, options) => push(next, options?.state),
    href: next => next, absoluteUrl: next => new URL(next, 'https://test.invalid').href,
  };
  const addressPolicy = { userId: 'user', canStore: () => true, samePath: (a: string, b: string) => a === b, isCurrent: () => true };
  const { result } = renderHook(() => useMainAddress({
    location, initialUrl: start, registry: env.registry, addressState: undefined, addressPolicy, arrive: raw => ({ url: raw, hidden: [], rewrite: false }),
  }));
  const [store] = result.current;
  const binding: Parameters<typeof store.bind>[0] = {
    ...env, canOpen: () => true, location, addressPolicy, addressState: undefined, addressStateMode: false,
    hiddenKeysFor: () => [], menuFor: () => undefined, guard: createNavigationGuard(), pageNavigation: createPageNavigation(start),
    usageNav: { current: { user: 'user', via: null, seen: false, prev: null } },
    admitsPick: () => true, settlePick: () => {}, dropPick: () => {},
  };
  store.bind(binding);
  return { store, binding, readState };
}

it('retires only the replaced owner’s origins and skips its in-flight memo write', () => {
  // Use the real ledger and inspect retention, which the owner-aware origin read already hides.
  const createMemos = vi.spyOn(entryMemos, 'createEntryMemos');
  const { store, binding } = mountAddress();
  const [created] = createMemos.mock.results;
  createMemos.mockRestore();
  if (created?.type !== 'return') throw new Error('Expected the mounted store to create a ledger');
  const memos = created.value;
  const next = destination + '&returnTo=' + encodeURIComponent(start);
  const push = (url: string, options: Omit<WriteRequest['options'], 'kind'> = {}) => {
    act(() => { expect(store.dispatch({ kind: 'write', request: { next: url, how: 'push', options: { kind: 'navigate', ...options } } })).toBe(true); });
  };
  const oldIndex = idx + 1;
  const newIndex = idx - 1;
  const memoAt = (index: number) => memos.entries.get(originPosition(seg, index));
  const newOwner = createOriginProofs(registry, () => true);

  push(next, { analysisSelection: true });
  expect(memoAt(oldIndex)).toMatchObject({ url: next, owner: binding.originProofs, selectionUrl: next });
  push(start);
  memos.setOrigin(originPosition(seg, newIndex), newIndex, { record, url: next, owner: newOwner });
  push(next, { run: () => {
    store.bind({ ...binding, originProofs: newOwner });
    return true;
  } });

  expect({
    old: memoAt(oldIndex), current: memoAt(newIndex), inFlight: memoAt(oldIndex + 2), segment: store.get().seg,
  }).toEqual({
    old: { index: oldIndex, selectionUrl: next, selectionBefore: { step: originPosition(seg, idx), url: start, hidden: [] } },
    current: { index: newIndex, record, url: next, owner: newOwner },
    inFlight: undefined,
    segment: seg,
  });
});

it('skips custom location state reads for stale rewrites', () => {
  const { store, readState } = mountAddress();
  const { arrival } = store.get();
  act(() => {
    store.dispatch({ kind: 'write', request: { next: destination, how: 'push', options: { kind: 'navigate' } } });
  });
  expect(store.get().arrival).not.toBe(arrival);
  readState.mockClear();

  store.dispatch({ kind: 'rewrite-arrival', arrival });
  store.dispatch({ kind: 'rewrite-legacy', arrival });

  expect(readState).not.toHaveBeenCalled();
});

const sideA: SideScreen = { id: 'side', screen: { menuId: 'source', params: {}, query: '?v=1&a=1' } };
const sideB: SideScreen = { id: 'b', screen: { menuId: 'detail', params: {}, query: '?v=1&b=1' } };
const sideC: SideScreen = { id: 'c', screen: { menuId: 'source', params: {}, query: '?v=1&c=1' } };
const threeSides: readonly SideScreen[] = [sideA, sideB, sideC];
const stampThree: TabStamp = { owner: 'user', tab: 't1', side: threeSides };
const sideEnv = { addressStateMode: false, hiddenKeysFor: () => [] as string[], menuFor: () => registry.menuById('source') };

it('edits the 2nd of three side screens while keeping the 1st and 3rd', () => {
  const edited = { menuId: 'detail', params: {}, query: '?v=1&b=2' };
  const result = applySideEdit(threeSides, { do: 'edit', id: 'b', screen: edited });
  expect(result).not.toBe('refused');
  if (result === 'refused') throw new Error('Expected accepted edit');
  expect(result).toEqual([sideA, { id: 'b', screen: edited }, sideC]);
  expect(result[0]).toBe(sideA);
  expect(result[2]).toBe(sideC);

  const request: WriteRequest = { next: start, how: 'push', options: { kind: 'navigate', sideEdits: [{ do: 'edit', id: 'b', screen: edited }], sideOnly: true } };
  const target = prepareWrite({ ...entry, stamp: stampThree }, request, start, sideEnv);
  expect(target?.changes).toBe('side');
  expect(target?.stamp?.side).toEqual([sideA, { id: 'b', screen: edited }, sideC]);
});

it('refuses an edit or close of an id that is gone, without cancelling a waiting focus request', () => {
  expect(applySideEdit(threeSides, { do: 'edit', id: 'gone', screen: sideA.screen })).toBe('refused');
  expect(applySideEdit(threeSides, { do: 'close', id: 'gone' })).toBe('refused');

  const editReq: WriteRequest = { next: start, how: 'push', options: { kind: 'navigate', sideEdits: [{ do: 'edit', id: 'gone', screen: sideA.screen }], sideOnly: true } };
  const closeReq: WriteRequest = { next: start, how: 'push', options: { kind: 'navigate', sideEdits: [{ do: 'close', id: 'gone' }], sideOnly: true } };
  expect(prepareWrite({ ...entry, stamp: stampThree }, editReq, start, sideEnv)).toBeNull();
  expect(prepareWrite({ ...entry, stamp: stampThree }, closeReq, start, sideEnv)).toBeNull();

  const { store, binding } = mountAddress();
  binding.guard.register(() => ({ leaves: 'address' }), 'side:side');
  binding.pageNavigation.advance(destination, 'page');
  let written = true;
  act(() => { written = store.dispatch({ kind: 'write', request: closeReq }); });
  expect(written).toBe(false);
  expect(binding.guard.pending()).toBe(false);
  expect(binding.pageNavigation.consume(detail)).toBe('page');
});

it('lands an open over a gone id at the end, gives a taken new id a free name, and keeps the same id across repeated prepareWrite calls', () => {
  const fresh = { menuId: 'detail', params: {}, query: '?v=1&x=1' };
  const overGone = applySideEdit(threeSides, { do: 'open', id: 'new-1', over: 'gone', screen: fresh });
  expect(overGone).toEqual([...threeSides, { id: 'new-1', screen: fresh }]);

  const takenId = applySideEdit(threeSides, { do: 'open', id: 'side', over: null, screen: fresh });
  expect(takenId).toEqual([...threeSides, { id: 'side-2', screen: fresh }]);

  const request: WriteRequest = { next: start, how: 'push', options: { kind: 'navigate', sideEdits: [{ do: 'open', id: 'new-once', over: 'gone', screen: fresh }], sideOnly: true } };
  const firstRun = prepareWrite({ ...entry, stamp: stampThree }, request, start, sideEnv);
  const secondRun = prepareWrite({ ...entry, stamp: stampThree }, request, start, sideEnv);
  expect(firstRun?.stamp?.side.at(-1)?.id).toBe('new-once');
  expect(secondRun?.stamp?.side.at(-1)?.id).toBe('new-once');
});

it('applies several side edits in order, and refuses the whole write when any one edit is refused', () => {
  const editedA = { menuId: 'source', params: {}, query: '?v=1&a=2' };
  const editedC = { menuId: 'source', params: {}, query: '?v=1&c=2' };
  const okReq: WriteRequest = {
    next: start, how: 'push',
    options: { kind: 'navigate', sideEdits: [{ do: 'edit', id: 'side', screen: editedA }, { do: 'edit', id: 'c', screen: editedC }], sideOnly: true },
  };
  const okTarget = prepareWrite({ ...entry, stamp: stampThree }, okReq, start, sideEnv);
  expect(okTarget?.changes).toBe('side');
  expect(okTarget?.stamp?.side).toEqual([{ id: 'side', screen: editedA }, sideB, { id: 'c', screen: editedC }]);

  const badReq: WriteRequest = {
    next: start, how: 'push',
    options: { kind: 'navigate', sideEdits: [{ do: 'edit', id: 'side', screen: editedA }, { do: 'edit', id: 'gone', screen: editedC }], sideOnly: true },
  };
  expect(prepareWrite({ ...entry, stamp: stampThree }, badReq, start, sideEnv)).toBeNull();
});

it('plans a combined main + side write through planHistory and reports a dropped push without advancing idx', () => {
  const editedA = { menuId: 'source', params: {}, query: '?v=1&a=2' };
  const nextMain = start + '&from=2026-09-02T00%3A00%3A00';
  const request: WriteRequest = {
    next: nextMain, how: 'push',
    options: { kind: 'navigate', sideEdits: [{ do: 'edit', id: 'side', screen: editedA }], keepsScroll: true, amends: true },
  };
  const target = prepareWrite({ ...entry, stamp: stampThree }, request, nextMain, sideEnv);
  expect(target).not.toBeNull();
  expect(target?.changes).toBeUndefined();
  expect(target?.stamp?.side[0]).toEqual({ id: 'side', screen: editedA });

  const plan = planWrite({ ...entry, stamp: stampThree }, request, {
    kind: 'admitted', target: target!, browser: { url: start, state: { apIdx: idx, apSeg: seg } },
    here: idx, hereSeg: seg, stamping: true, newSegment: null,
  });
  expect(plan.kind).toBe('ready');
  if (plan.kind !== 'ready') throw new Error('Expected a ready plan');
  expect(plan.scroll).toBe(false);
  const droppedBrowser = { url: start, state: { apIdx: idx, apSeg: seg } };
  expect(plan.dropped?.(droppedBrowser)).toBe(true);
  expect(plan.shows(droppedBrowser)).toBe('same');
  expect(plan.nextEntry(droppedBrowser, env).entry.idx).toBe(idx);
});

it.each([
  { name: 'different first-screen address and hidden state', side: false, edit: false, normalized: false, stamping: true, dropped: true },
  { name: 'different sides at the same address', side: true, edit: true, normalized: false, stamping: true, dropped: true },
  { name: 'a normalized address from the location adapter', side: false, edit: false, normalized: true, stamping: true, dropped: false },
  { name: 'a boundary without entry state', side: false, edit: false, normalized: false, stamping: false, dropped: false },
  { name: 'an unchanged side entry', side: true, edit: false, normalized: false, stamping: true, dropped: false },
  { name: 'a normalized side address with accepted side state', side: true, edit: true, normalized: true, stamping: true, dropped: false },
])('judges a replace with $name', ({ side, edit, normalized, stamping, dropped }) => {
  const retained = sideA;
  const first: MainAddressEntry = { ...entry, stamp: { owner: 'person', tab: 'tab', side: [retained] } };
  const before = { url: start, state: withTabStamp({ apIdx: idx, apSeg: seg }, first.stamp) };
  const next = side ? start : `${destination}&privateKey=next`;
  const request: WriteRequest = {
    next, how: 'replace',
    options: side
      ? { kind: 'navigate', sideOnly: true, sideEdits: [{ do: 'edit', id: retained.id, screen: edit ? { ...retained.screen, query: '?v=1&a=2' } : retained.screen }] }
      : { kind: 'navigate' },
  };
  const target = prepareWrite(first, request, next, { addressStateMode: false, menuFor: raw => registry.matchRoute(raw.split('?')[0]!)?.menu, hiddenKeysFor: () => hiddenKeys })!;
  const plan = planWrite(first, request, {
    kind: 'admitted', target, browser: before, here: idx, hereSeg: seg, stamping, newSegment: null,
  });
  expect(plan.kind).toBe('ready');
  if (plan.kind !== 'ready') return;
  const written = normalized ? { url: `${side ? start : destination}&q=canonical`, state: plan.calls[0]!.state } : before;
  expect(plan.dropped?.(written)).toBe(dropped);
  if (dropped) expect(plan.nextEntry(written, env).entry.arrival).toBe(first.arrival);
});
