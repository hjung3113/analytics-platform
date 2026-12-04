import { House } from 'lucide-react';
import { expect, it } from 'vitest';
import { groupId, type Pair } from '@ap/contracts';
import { withHiddenState } from '../../context/hiddenState';
import { createRegistry } from '../../registry/registry';
import { noContext, testSpace } from '../../testing';
import {
  planPop, planPopArrival, planRewrite, planWrite, prepareWrite, settlePop,
  type BrowserPop, type Plan, type Traversal, type WriteRequest,
} from '../main-address-plan';
import type { MainAddressEntry } from '../main-address';
import { createOriginProofs, type OriginRecord } from '../return-origin';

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
const entry: MainAddressEntry = { idx, seg, arrival: { url: start, hidden: [], rewrite: false, generation: Symbol() } };
const state = { apIdx: destinationIndex, apSeg: seg, apHidden: { v: 1, pairs: hidden } };
const browser: BrowserPop = { idx: destinationIndex, seg, url: destination, state, hiddenKeys };
const record: OriginRecord = {
  returnTo: start, sourceMenuId: 'source', scopeId: null, carried: {},
  destination: { menuId: 'detail', params: {}, selectors: [] },
};

it.each<{ name: string; position: Pick<BrowserPop, 'idx' | 'seg'>; tracker: Traversal; result: string }>([
  { name: 'compensating index in the same segment', position: entry, tracker: { kind: 'guarded', compensating: idx }, result: 'compensated' },
  { name: 'compensating index in another segment', position: { idx, seg: 'foreign' }, tracker: { kind: 'guarded', compensating: idx }, result: 'fresh' },
  { name: 'replaying index', position: browser, tracker: { kind: 'guarded', replaying: destinationIndex }, result: 'replayed' },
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
  });
  const plan = planWrite(entry, request, {
    kind: 'admitted', target, browser: { url: start, state: { apIdx: idx, apSeg: seg } },
    here: idx, hereSeg: seg, stamping: true, newSegment: null,
  });
  expect(plan.kind).toBe('ready');
  if (plan.kind !== 'ready') throw new Error('Expected a write plan');
  expect(plan.focus).toBeUndefined();
  const acceptance = plan.nextEntry({ url: next, state: { apIdx: idx + 1, apSeg: seg } }, env);
  expect(acceptance.visit.kind).toBe('traversal');
  expect(acceptance.memos).toContainEqual({ kind: 'origin', idx: idx + 1, seg, origin: undefined });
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
  });
});

it('rewrites a legacy arrival without redirecting or replacing its state', () => {
  expect(planRewrite(entry, { kind: 'rewrite-legacy', arrival: entry.arrival }, state)).toEqual({
    kind: 'rewrite',
    call: { kind: 'replace', url: start, keepFragment: true, state },
  });
});
