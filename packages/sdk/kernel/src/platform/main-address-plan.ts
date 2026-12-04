import type { Pair } from '@ap/contracts';
import { readHiddenState, sameHidden, splitHidden, validateHidden, withHiddenState } from '../context/hiddenState';
import type { PageFocus } from '../context/pageNavigation';
import { stripDetailExpansion } from '../links/detail-expansion';
import { withPagePreset, type Registry, type RouteMatch } from '../registry/registry';
import type { MyMenuPick } from '../saved-view/my-menus';
import type { CommitOptions } from './contexts';
import type { Arrival, EntryMemo, Invalidation, MainAddressEntry, MainTraversal, ReadArrival, ShareNotice } from './main-address';
import { readHistoryIdx, readHistorySeg, withHistoryIdx, type AddressChange } from './navigationGuard';
import { recordOrigin, type createOriginHistory } from './return-origin';

export type OriginHistory = ReturnType<typeof createOriginHistory>;
export type OriginAddress = ReturnType<OriginHistory['address']>;
export type MainCommitOptions = Omit<CommitOptions, 'kind'> & {
  kind?: CommitOptions['kind'] | 'address-open' | 'confirmed-leave' | 'failed-pop';
  myMenuPick?: MyMenuPick;
  shareNotice?: ShareNotice;
};
type WriteMode = 'push' | 'replace';
export type WriteRequest = { next: string; how: WriteMode; options: MainCommitOptions };
export type BrowserEntry = { url: string | null; state: unknown };
export type HistoryWrite =
  | { kind: 'push'; url: string; state?: unknown }
  | { kind: 'replace'; url: string; keepFragment?: boolean; state?: unknown };
export type Focus =
  | { kind: 'advance'; url: string; focus?: PageFocus }
  | { kind: 'redirect' | 'materialize'; url: string };
export type MemoChange =
  | { kind: 'invalidate'; reason: Invalidation; after?: number }
  | { kind: 'prune-forward-origin'; index: number }
  | { kind: 'patch'; idx: number; seg: string | null; fields: Partial<Omit<EntryMemo, 'index'>> };
export type Acceptance = {
  entry: MainAddressEntry;
  memos: MemoChange[];
  visit: { kind: 'write'; pick?: MyMenuPick; keepsPick: boolean } | { kind: 'pop' } | { kind: 'failed-pop' };
};
type WriteTarget = { url: string; hidden: Pair[]; declaresHidden: boolean; focus: Focus; guarded: boolean };
export type WriteEnvironment = {
  addressStateMode: boolean;
  hiddenKeysFor: (raw: string) => readonly string[];
  menuFor: (raw: string) => RouteMatch['menu'] | undefined;
};
type ArrivalEnvironment = {
  originHistory: OriginHistory;
  traversalFrom: (href: string, from: OriginAddress) => MainTraversal;
  generation: symbol;
  gen: string;
};

function pathname(url: string) {
  return url.split('?')[0] ?? '';
}

export function readArrival(raw: string, state: unknown, keys: readonly string[]): ReadArrival {
  if (keys.length === 0) return { url: raw, hidden: [], rewrite: false };
  const split = splitHidden(raw, keys);
  if (split.hidden.length > 0) return { ...split, rewrite: true };
  return { url: raw, hidden: readHiddenState(state).filter(([key]) => keys.includes(key)), rewrite: false };
}

export function writeHref({ next, options }: WriteRequest, liveUrl: string) {
  if (options.kind !== 'redirect') return next;
  // A write that landed before the alias effect keeps its query (ADR-0093).
  const q = liveUrl.indexOf('?');
  return pathname(next) + withPagePreset(q === -1 ? '' : liveUrl.slice(q), options.redirectPage);
}

export function prepareWrite(entry: MainAddressEntry, request: WriteRequest, raw: string, env: WriteEnvironment): WriteTarget {
  const { options, how } = request;
  const keys = env.hiddenKeysFor(raw);
  const { url, hidden: split } = splitHidden(raw, keys);
  let hidden = split;
  if (!env.addressStateMode && options.kind === 'redirect') hidden = entry.arrival.hidden;
  else if (keys.length > 0 && hidden.length === 0 && options.restoreHidden) {
    hidden = validateHidden(options.restoreHidden, keys, env.menuFor(raw)?.repeatedPageKeys);
  }
  let focus: Focus = { kind: 'advance', url, focus: options.focus };
  if (options.kind === 'redirect') focus = { kind: 'redirect', url };
  else if (options.kind === 'materialize') focus = { kind: 'materialize', url };
  const guarded = (how === 'push' || options.guard === true) && (options.kind === undefined || options.kind === 'navigate');
  return { url, hidden, declaresHidden: keys.length > 0, focus, guarded };
}

type WritePlan =
  | { kind: 'refused' }
  | { kind: 'held'; change: AddressChange }
  | { kind: 'ready'; target: WriteTarget };

export function planWrite(entry: MainAddressEntry, request: WriteRequest, env: {
  target: WriteTarget;
  change: AddressChange;
  blocked: boolean;
}): WritePlan {
  const { target, change, blocked } = env;
  // A short-address open publishes even if the decorator resolved it from the cache first.
  if (request.options.kind !== 'address-open' && target.url === change.from && sameHidden(target.hidden, entry.arrival.hidden)) {
    return { kind: 'refused' };
  }
  return blocked ? { kind: 'held', change } : { kind: 'ready', target };
}

export function planHistory(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, browser: BrowserEntry, env: {
  stamping: boolean;
  newSegment: string | null;
  selectionUrl?: string;
}) {
  const { url, hidden, declaresHidden } = target;
  const { options, how } = request;
  const here = env.stamping ? readHistoryIdx(browser.state) : null;
  const hereSeg = here === null ? null : readHistorySeg(browser.state);
  const sameSegment = hereSeg === entry.seg;
  const sameEntry = browser.url === entry.arrival.url && here === entry.idx && sameSegment;
  const keepStep = how === 'replace' && options.preserveSelectionUndo && here !== null && sameSegment && env.selectionUrl === browser.url;
  const calls: HistoryWrite[] = [];
  const memos: MemoChange[] = [];
  if (here === null || !sameSegment || (how === 'replace' && !keepStep)) memos.push({ kind: 'invalidate', reason: 'selection' });
  else memos.push({ kind: 'invalidate', reason: 'selection', after: here });

  let idx = entry.idx;
  let seg = entry.seg;
  if (how === 'replace') {
    const state = declaresHidden ? withHiddenState(browser.state, hidden) : undefined;
    calls.push({ kind: 'replace', url, keepFragment: options.kind === 'redirect' || options.kind === 'materialize' || options.kind === 'address-open',
      state: here === null ? state : withHistoryIdx(state, here, hereSeg) });
  } else {
    const state = declaresHidden ? withHiddenState(null, hidden) : undefined;
    if (env.stamping) {
      const base = here ?? 0;
      seg = here === null ? env.newSegment : hereSeg;
      idx = base + 1;
      if (here === null && browser.url !== null) {
        calls.push({ kind: 'replace', url: browser.url, keepFragment: true, state: withHistoryIdx(browser.state, base, seg) });
      }
      calls.push({ kind: 'push', url, state: withHistoryIdx(state, idx, seg) });
    } else calls.push({ kind: 'push', url, state });
  }
  return { calls, memos, idx, seg, here, hereSeg, sameSegment, sameEntry, keepStep };
}

export function planWritten(
  entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, history: ReturnType<typeof planHistory>,
  departure: string, written: BrowserEntry, env: ArrivalEnvironment & { registry: Registry; currentGeneration: boolean; stamping: boolean },
): Acceptance {
  const { options, how } = request;
  const { originHistory } = env;
  const { idx, seg, here, hereSeg, sameSegment, sameEntry, keepStep } = history;
  const url = written.url ?? '';
  const index = readHistoryIdx(written.state);
  const segment = readHistorySeg(written.state);
  const { arrival } = entry;
  const from = originHistory.address(arrival.url);
  const to = originHistory.address(url);
  const scopeChanged = (from?.scopeId ?? null) !== (to?.scopeId ?? null);
  const crossedBoundary = here === null || !sameSegment || hereSeg !== segment;
  const wroteEntry = index !== null && segment === seg
    && (how === 'push' ? index === (here ?? 0) + 1 : index === here && segment === hereSeg);
  const memos: MemoChange[] = [];
  if (crossedBoundary || scopeChanged) memos.push({ kind: 'invalidate', reason: 'scope' });
  if (how === 'push' && wroteEntry) memos.push({ kind: 'prune-forward-origin', index });

  const prior = arrival.origin?.history === originHistory ? arrival.origin.record : undefined;
  const carried = to && !scopeChanged
    ? originHistory.readCarry(options.carryProof, { href: url, departure, scopeId: to.scopeId, generation: arrival.generation })
    : {};
  const arrivalRewrite = options.kind === 'redirect' || options.kind === 'materialize';
  const mint = how === 'push' && !arrivalRewrite;
  const record = wroteEntry && sameEntry && from && to && options.kind !== 'failed-pop' && env.currentGeneration
    ? recordOrigin(env.registry, departure, from, to, prior, { mint, carried })
    : undefined;
  const origin = record ? { history: originHistory, record } : undefined;
  if (wroteEntry) memos.push({ kind: 'patch', idx: index, seg: segment, fields: { origin, originUrl: url } });
  if (how === 'push' && env.stamping && idx !== null && options.analysisSelection) {
    memos.push({ kind: 'patch', idx, seg, fields: { selectionUrl: target.url } });
  }
  if (keepStep && here !== null) memos.push({ kind: 'patch', idx: here, seg: hereSeg, fields: { selectionUrl: url } });

  let shareNotice = options.shareNotice;
  const previous = arrival.shareNotice;
  if (!shareNotice && previous?.gen === env.gen && arrivalRewrite && previous.pathname === pathname(departure)) {
    shareNotice = { ...previous, pathname: pathname(url) };
  }
  const presentationOnly = how === 'replace' && sameHidden(target.hidden, arrival.hidden)
    && stripDetailExpansion(departure) === stripDetailExpansion(url);
  const sameVisit = arrivalRewrite || presentationOnly;
  let traversal: MainTraversal | undefined;
  if (options.kind === 'failed-pop') traversal = env.traversalFrom(arrival.url, from);
  else if (options.kind === 'address-open' || sameVisit) traversal = arrival.traversal;

  return {
    entry: { idx, seg, arrival: {
      url, hidden: target.hidden, rewrite: false, generation: env.generation, origin, traversal,
      shareNotice: shareNotice?.pathname === pathname(url) ? shareNotice : undefined,
    } },
    memos,
    visit: options.kind === 'failed-pop' ? { kind: 'failed-pop' } : { kind: 'write', pick: options.myMenuPick, keepsPick: !scopeChanged && sameVisit },
  };
}

export function popFocus(from: string, to: string): PageFocus | undefined {
  return pathname(from) !== pathname(to) ? 'page' : undefined;
}

type Position = Pick<MainAddressEntry, 'idx' | 'seg'>;
export type Traversal = { kind: 'idle' | 'undo' } | { kind: 'guarded'; compensating?: number; replaying?: number };
type PopPlan = { kind: 'compensated' | 'replayed' | 'arrive' | 'uncompensable' }
  | { kind: 'compensate'; delta: number; originIndex: number; destinationIndex: number };

export function trackTraversal(traversal: Traversal, patch: { compensating?: number; replaying?: number }): Traversal {
  const previous = traversal.kind === 'guarded' ? traversal : undefined;
  const next = { ...previous, ...patch };
  if (next.compensating === undefined && next.replaying === undefined) return { kind: 'idle' };
  return { ...next, kind: 'guarded' };
}

export function planPop(entry: Position, browser: Position, env: {
  traversal: Traversal;
  blocked: boolean;
  hasGo: boolean;
}): PopPlan {
  const sameSegment = browser.idx !== null && browser.seg === entry.seg;
  const { traversal } = env;
  if (traversal.kind === 'guarded') {
    // Coalesced corrections still complete when they reach the origin (R2-1).
    if (sameSegment && browser.idx === traversal.compensating) return { kind: 'compensated' };
    if (browser.idx === traversal.replaying) return { kind: 'replayed' };
  }
  if (!env.blocked) return { kind: 'arrive' };
  if (sameSegment && browser.idx !== null && entry.idx !== null && browser.idx !== entry.idx && env.hasGo) {
    return { kind: 'compensate', delta: browser.idx - entry.idx, originIndex: entry.idx, destinationIndex: browser.idx };
  }
  return { kind: 'uncompensable' };
}

export function planPopArrival(entry: MainAddressEntry, browser: Position, arrived: ReadArrival, memo: EntryMemo | undefined, env: ArrivalEnvironment): Acceptance {
  const { url } = arrived;
  const from = env.originHistory.address(entry.arrival.url);
  const memos: MemoChange[] = [];
  if (browser.idx === null || browser.seg !== entry.seg) memos.push({ kind: 'invalidate', reason: 'boundary' });
  else if ((from?.scopeId ?? null) !== (env.originHistory.address(url)?.scopeId ?? null)) {
    memos.push({ kind: 'invalidate', reason: 'scope' });
  }
  const origin = memos.length === 0 && memo?.originUrl === url && memo.origin?.history === env.originHistory ? memo.origin : undefined;
  return {
    entry: { ...browser, arrival: { ...arrived, rewrite: false, generation: env.generation, origin, traversal: env.traversalFrom(entry.arrival.url, from) } },
    memos,
    visit: { kind: 'pop' },
  };
}
