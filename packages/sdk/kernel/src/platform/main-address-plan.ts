import type { MainUsageVia, Pair } from '@ap/contracts';
import { readHiddenState, sameHidden, splitHidden, validateHidden, withHiddenState } from '../context/hiddenState';
import type { PageFocus } from '../context/pageNavigation';
import { stripDetailExpansion } from '../links/detail-expansion';
import { withPagePreset, type Registry, type RouteMatch } from '../registry/registry';
import type { MyMenuPick } from '../saved-view/my-menus';
import type { CommitOptions } from './contexts';
import type { Invalidation, OriginMemo, SelectionOrigin, SelectionStep } from './entry-memos';
import type { Arrival, MainAddressEntry, MainTraversal, ReadArrival, ShareNotice } from './main-address';
import { readHistoryIdx, readHistorySeg, withHistoryIdx, type AddressChange } from './navigationGuard';
import type { PaneScreen } from './PaneProviders';
import { recordOrigin, type createOriginProofs, type OriginRecord } from './return-origin';
import { besideChange, sameSide, withTabStamp, type TabStamp } from './tab-stamp';
import { continuesVisit } from './visit';

export type OriginProofs = ReturnType<typeof createOriginProofs>;
export type OriginAddress = ReturnType<OriginProofs['address']>;
export type MainCommitOptions = Omit<CommitOptions, 'kind'> & {
  kind?: CommitOptions['kind'] | 'address-open' | 'confirmed-leave' | 'failed-pop';
  keepFragment?: boolean;
  myMenuPick?: MyMenuPick;
  shareNotice?: ShareNotice;
  /** Usage attribution published when this write is accepted. */
  via?: MainUsageVia | null;
  /** The tab and side screens asked for; absent keeps the current entry's (ADR-0190). */
  tab?: TabStamp;
  side?: SideRequest;
  /** Undo written as a new step: the selection that is shown again, if there was one (`SelectionOrigin.earlier`). */
  undo?: { earlier?: SelectionStep };
  /** `failed-pop`: the Back it replaces changed only the side screens. */
  sideOnly?: boolean;
  /** Runs once when the write is allowed, right before it. */
  onAdmit?: () => void;
  /** Originating writer generation check, re-evaluated at final acceptance (including after guard callbacks). */
  authority?: () => boolean;
};
/** The tab, by its screen key, and the screen beside its first one that a side write was made on. */
export type SideOrigin = { screenKey: string; side: PaneScreen | null };
/**
 * A write of the side screens (ADR-0190). It belongs to the screen it was made on: once `from` is not what is shown, it is refused, also
 * when the host's `run` changed that. The first screen's address is not part of it: it lands beside whatever that one shows.
 */
export type SideRequest = { screens: readonly PaneScreen[]; from: SideOrigin };
type WriteMode = 'push' | 'replace';
export type WriteRequest = { next: string; how: WriteMode; options: MainCommitOptions };
export type BrowserEntry = { url: string | null; state: unknown };
export type HistoryWrite =
  | { kind: 'push'; url: string; keepFragment?: boolean; state?: unknown }
  | { kind: 'replace'; url: string; keepFragment?: boolean; state?: unknown };
export type Focus =
  | { kind: 'advance'; url: string; focus?: PageFocus }
  | { kind: 'redirect' | 'materialize' | 'activate'; url: string };
export type MemoChange =
  | { kind: 'invalidate'; reason: Invalidation; after?: number }
  | { kind: 'prune-forward-origin'; index: number }
  | { kind: 'origin'; idx: number; seg: string | null; origin: OriginMemo | undefined }
  | { kind: 'selection'; idx: number; seg: string | null; url: string; before?: SelectionOrigin }
  | { kind: 'side-step'; idx: number; seg: string | null; on: boolean };
export type Acceptance = {
  /** Its `stamp` is not used: the store holds what the browser's entry says. */
  entry: MainAddressEntry;
  memos: MemoChange[];
  /** `stamp`: Back or Forward changed only the screens beside the first one, so nothing arrives. */
  move: { kind: 'write'; pick?: MyMenuPick; keepsPick: boolean; via?: MainUsageVia | null } | { kind: 'traversal'; focus: Focus } | { kind: 'stamp' };
};
/** `quiet`: a write that is not an arrival (ADR-0190) — another tab is brought forward, or only the side screens change. */
export type WriteTarget = { url: string; hidden: Pair[]; declaresHidden: boolean; focus: Focus; guarded: boolean; stamp?: TabStamp; quiet?: 'tab' | 'side' };
export type WriteEnvironment = {
  addressStateMode: boolean;
  hiddenKeysFor: (raw: string) => readonly string[];
  menuFor: (raw: string) => RouteMatch['menu'] | undefined;
};
type ArrivalEnvironment = {
  originProofs: OriginProofs;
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
  const stamp = stampFor(entry.stamp, options, env.menuFor(raw) !== undefined);
  const keys = env.hiddenKeysFor(raw);
  const { url, hidden: split } = splitHidden(raw, keys);
  let hidden = split;
  if (options.side) hidden = entry.arrival.hidden;
  else if (!env.addressStateMode && options.kind === 'redirect') hidden = entry.arrival.hidden;
  else if (keys.length > 0 && hidden.length === 0 && options.restoreHidden) {
    hidden = validateHidden(options.restoreHidden, keys, env.menuFor(raw)?.repeatedPageKeys);
  }
  // A failed replay is still the Back it replaces.
  const failedPop = options.sideOnly ? 'side' : undefined;
  const quiet = options.kind === 'failed-pop' ? failedPop : quietChange(entry, stamp, url, hidden);
  let focus: Focus = { kind: 'advance', url, focus: options.focus };
  if (quiet) focus = { kind: quiet === 'tab' ? 'activate' : 'materialize', url };
  else if (options.kind === 'redirect') focus = { kind: 'redirect', url };
  else if (options.kind === 'materialize') focus = { kind: 'materialize', url };
  const guarded = (how === 'push' || options.guard === true) && (options.kind === undefined || options.kind === 'navigate');
  return { url, hidden, declaresHidden: keys.length > 0, focus, guarded, stamp, quiet };
}

/** An address without a menu (the board, a share link) has no screen beside it. */
function stampFor(shown: TabStamp | undefined, { tab, side }: MainCommitOptions, hasMenu: boolean): TabStamp | undefined {
  const stamp = tab ?? (shown && side ? { ...shown, side: side.screens } : shown);
  return !stamp || hasMenu || stamp.side.length === 0 ? stamp : { ...stamp, side: [] };
}

function quietChange(entry: MainAddressEntry, next: TabStamp | undefined, url: string, hidden: readonly Pair[]): WriteTarget['quiet'] {
  if (!changesStamp(entry.stamp, next)) return;
  if (next?.tab !== entry.stamp?.tab) return 'tab';
  if (url === entry.arrival.url && sameHidden(hidden, entry.arrival.hidden)) return 'side';
}

/**
 * Back or Forward that left the first screen where it was. A replace can make two such steps equal, so their lists alone do not tell:
 * `sideSteps` says every step in between was one.
 */
function isSideMove(entry: MainAddressEntry, to: Position & { stamp?: TabStamp }, arrived: ReadArrival, sideSteps: boolean) {
  if (to.idx === null || to.seg !== entry.seg || !to.stamp || to.stamp.tab !== entry.stamp?.tab) return false;
  return arrived.url === entry.arrival.url && sameHidden(arrived.hidden, entry.arrival.hidden)
    && (sideSteps || !sameSide(to.stamp.side, entry.stamp.side));
}

export function isSameWrite(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, from: string) {
  // A short-address open publishes even if the decorator resolved it from the cache first. A failed replay is a confirmed Back: it always lands.
  return request.options.kind !== 'address-open' && request.options.kind !== 'failed-pop' && target.url === from && sameHidden(target.hidden, entry.arrival.hidden)
    && !changesStamp(entry.stamp, target.stamp);
}

/** Another tab or other side screens: an entry of its own even at an equal address. */
function changesStamp(from: TabStamp | undefined, to: TabStamp | undefined) {
  return from !== undefined && to !== undefined && (from.tab !== to.tab || !sameSide(from.side, to.side));
}

type Refused = { kind: 'refused'; cancelFocus: boolean; report: boolean };
type Held = { kind: 'held'; change: AddressChange; raw: string };
type WritePosition = { here: number | null; hereSeg: string | null };
export type WriteAdmission = Refused | Held | (WritePosition & {
  kind: 'admitted';
  target: WriteTarget;
  browser: BrowserEntry;
  stamping: boolean;
  newSegment: string | null;
  /** The undoable selection of the entry being left. */
  selection?: SelectionStep;
});
export type Plan =
  | { kind: 'none' }
  | Refused
  | (Held & { request: WriteRequest })
  | {
    kind: 'ready';
    calls: HistoryWrite[];
    /** The request's `onAdmit`, run right before the write. */
    onAdmit?: () => void;
    /** The request's `onWritten`, run once the write is accepted. */
    onWritten?: () => void;
    focus?: Focus;
    memos: MemoChange[];
    scroll: boolean;
    nextEntry: (written: BrowserEntry, env: WrittenEnvironment) => Acceptance;
  }
  | { kind: 'arrive'; idx: number | null; report?: 'NavGuardUncompensable' }
  | {
    kind: 'compensate';
    delta: number;
    originIndex: number;
    destinationIndex: number;
    change: AddressChange;
    raw: string;
    restoreHidden: Pair[];
    focus: PageFocus | undefined;
    tab?: TabStamp;
    sideOnly?: boolean;
  }
  | { kind: 'undo'; event: KeyboardEvent }
  | { kind: 'rewrite'; call: HistoryWrite; redirect?: string };

export function planWrite(entry: MainAddressEntry, request: WriteRequest, admission: WriteAdmission): Plan {
  if (admission.kind === 'refused') return admission;
  if (admission.kind === 'held') return { ...admission, request };
  const { target, browser, stamping } = admission;
  const history = planHistory(entry, request, target, browser, admission);
  return {
    kind: 'ready', calls: history.calls, memos: history.memos, onAdmit: request.options.onAdmit, onWritten: request.options.onWritten,
    focus: request.options.kind === 'failed-pop' && !target.quiet ? undefined : target.focus,
    scroll: request.how === 'push' && !target.quiet,
    // The location adapter may normalize the written URL or state.
    nextEntry: (written, env) => planWritten(entry, request, target, history, browser.url ?? '', written, { ...env, stamping }),
  };
}

function planHistory(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, browser: BrowserEntry, env: WritePosition & {
  stamping: boolean;
  newSegment: string | null;
  selection?: SelectionStep;
}) {
  const { url, hidden, declaresHidden, stamp } = target;
  const { options, how } = request;
  const { here, hereSeg } = env;
  const sameSegment = hereSeg === entry.seg;
  const sameEntry = browser.url === entry.arrival.url && here === entry.idx && sameSegment;
  // Only the side screens change: the first one keeps its fragment and its last selection stays undoable.
  const sideOnly = target.quiet === 'side';
  const selection = here !== null && sameSegment && env.selection?.url === browser.url ? env.selection : undefined;
  const keepStep = selection !== undefined && (sideOnly || (how === 'replace' && options.preserveSelectionUndo === true));
  const calls: HistoryWrite[] = [];
  const memos: MemoChange[] = [];
  if (here === null || !sameSegment || (how === 'replace' && !keepStep)) memos.push({ kind: 'invalidate', reason: 'selection' });
  else memos.push({ kind: 'invalidate', reason: 'selection', after: here });

  let idx = entry.idx;
  let seg = entry.seg;
  if (how === 'replace') {
    const state = withTabStamp(declaresHidden ? withHiddenState(browser.state, hidden) : undefined, stamp);
    const keepFragment = sideOnly || options.keepFragment === true || options.kind === 'redirect' || options.kind === 'materialize' || options.kind === 'address-open';
    calls.push({ kind: 'replace', url, keepFragment,
      state: here === null ? state : withHistoryIdx(state, here, hereSeg) });
  } else {
    const state = withTabStamp(declaresHidden ? withHiddenState(null, hidden) : undefined, stamp);
    if (env.stamping) {
      const base = here ?? 0;
      seg = here === null ? env.newSegment : hereSeg;
      idx = base + 1;
      if (here === null && browser.url !== null) {
        calls.push({ kind: 'replace', url: browser.url, keepFragment: true, state: withHistoryIdx(withTabStamp(browser.state, entry.stamp), base, seg) });
      }
      calls.push({ kind: 'push', url, keepFragment: sideOnly, state: withHistoryIdx(state, idx, seg) });
    } else calls.push({ kind: 'push', url, keepFragment: sideOnly, state });
  }
  return { calls, memos, idx, seg, here, hereSeg, sameSegment, sameEntry, selection, keepStep };
}

type WrittenEnvironment = ArrivalEnvironment & { registry: Registry; currentGeneration: boolean };

function planWritten(
  entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, history: ReturnType<typeof planHistory>,
  departure: string, written: BrowserEntry, env: WrittenEnvironment & { stamping: boolean },
): Acceptance {
  const { options, how } = request;
  const { originProofs } = env;
  const { idx, seg, here, hereSeg, sameSegment, sameEntry, selection, keepStep } = history;
  const url = written.url ?? '';
  const index = readHistoryIdx(written.state);
  const segment = readHistorySeg(written.state);
  const { arrival } = entry;
  const from = originProofs.address(arrival.url);
  const to = originProofs.address(url);
  const scopeChanged = (from?.scopeId ?? null) !== (to?.scopeId ?? null);
  const crossedBoundary = here === null || !sameSegment || hereSeg !== segment;
  const wroteEntry = index !== null && segment === seg
    && (how === 'push' ? index === (here ?? 0) + 1 : index === here && segment === hereSeg);
  const memos: MemoChange[] = [];
  if (crossedBoundary || scopeChanged) memos.push({ kind: 'invalidate', reason: 'scope' });
  if (how === 'push' && wroteEntry) memos.push({ kind: 'prune-forward-origin', index });

  const prior = arrival.origin?.proofs === originProofs ? arrival.origin.record : undefined;
  const carried = to && !scopeChanged
    ? originProofs.readCarry(options.carryProof, { href: url, departure, scopeId: to.scopeId, generation: arrival.generation })
    : {};
  const arrivalRewrite = options.kind === 'redirect' || options.kind === 'materialize';
  const mint = how === 'push' && !arrivalRewrite;
  const records = !target.quiet && wroteEntry && sameEntry && options.kind !== 'failed-pop' && env.currentGeneration;
  let record = records && from && to ? recordOrigin(env.registry, departure, from, to, prior, { mint, carried }) : undefined;
  if (target.quiet === 'side') record = prior;
  const origin = record ? { proofs: originProofs, record } : undefined;
  if (wroteEntry) memos.push({
    kind: 'origin', idx: index, seg: segment, origin: record ? { record, url, owner: originProofs } : undefined,
  });
  if (how === 'push' && env.stamping && idx !== null) {
    if (target.stamp) memos.push({ kind: 'side-step', idx, seg, on: target.quiet === 'side' });
    if (options.analysisSelection) {
      const before = entry.stamp && { idx: idx - 1, url: arrival.url, hidden: arrival.hidden, side: entry.stamp.side, earlier: selection };
      memos.push({ kind: 'selection', idx, seg, url: target.url, before });
    } else if (options.undo?.earlier) memos.push({ kind: 'selection', idx, seg, url: target.url, before: options.undo.earlier.before });
  }
  if (keepStep && idx !== null) memos.push({ kind: 'selection', idx, seg, url, before: selection?.before });
  // The first screen did not move: its arrival, visit and origin stay, and only the entry is new.
  if (target.quiet === 'side') return { entry: { ...entry, idx, seg }, memos, move: { kind: 'write', keepsPick: true } };

  let shareNotice = options.shareNotice;
  const previous = arrival.shareNotice;
  if (!shareNotice && previous?.gen === env.gen && arrivalRewrite && previous.pathname === pathname(departure)) {
    shareNotice = { ...previous, pathname: pathname(url) };
  }
  const presentationOnly = how === 'replace' && sameHidden(target.hidden, arrival.hidden)
    && stripDetailExpansion(departure) === stripDetailExpansion(url);
  const rePresents = arrivalRewrite || presentationOnly;
  let traversal: MainTraversal | undefined;
  if (options.kind === 'address-open' || rePresents) traversal = arrival.traversal;
  const continues = options.kind !== 'failed-pop' && target.quiet !== 'tab' && continuesVisit(from, to, arrival.url, url);
  const visitKey = continues ? arrival.visitKey : env.generation;

  const next = {
    entry: { idx, seg, arrival: {
      url, hidden: target.hidden, rewrite: false, generation: env.generation, visitKey, origin, traversal,
      shareNotice: shareNotice?.pathname === pathname(url) ? shareNotice : undefined,
    } },
    memos,
  };
  return options.kind === 'failed-pop'
    ? traversalArrival(entry, from, next, target.focus, env)
    : { ...next, move: { kind: 'write', pick: options.myMenuPick, keepsPick: !scopeChanged && rePresents, via: options.via } };
}

function popFocus(from: string, to: string): PageFocus | undefined {
  return pathname(from) !== pathname(to) ? 'page' : undefined;
}

type Position = Pick<MainAddressEntry, 'idx' | 'seg'>;
export type Traversal = { kind: 'idle' | 'undo' } | { kind: 'guarded'; compensating?: number; replaying?: number };
export type BrowserPop = Position & { url: string; state: unknown; hiddenKeys: readonly string[]; stamp?: TabStamp };
export type RewriteOperation = { kind: 'rewrite-arrival' | 'rewrite-legacy'; arrival: Arrival };

export function trackTraversal(traversal: Traversal, patch: { compensating?: number; replaying?: number }): Traversal {
  const previous = traversal.kind === 'guarded' ? traversal : undefined;
  const next = { ...previous, ...patch };
  if (next.compensating === undefined && next.replaying === undefined) return { kind: 'idle' };
  return { ...next, kind: 'guarded' };
}

export function settlePop(entry: Position, position: Position, traversal: Traversal): 'compensated' | 'replayed' | 'fresh' {
  if (traversal.kind === 'guarded') {
    // Coalesced corrections still complete when they reach the origin (R2-1).
    if (position.idx !== null && position.seg === entry.seg && position.idx === traversal.compensating) return 'compensated';
    if (position.idx === traversal.replaying) return 'replayed';
  }
  return 'fresh';
}

export function popChange(entry: MainAddressEntry, browser: BrowserPop): AddressChange {
  const tabChanged = browser.stamp !== undefined && entry.stamp !== undefined && browser.stamp.tab !== entry.stamp.tab;
  return { from: entry.arrival.url, to: browser.url, hiddenKeys: browser.hiddenKeys, ...(tabChanged && { tabChanged }), side: besideChange(entry.stamp, browser.stamp) };
}

export function planPop(entry: MainAddressEntry, browser: BrowserPop, env: { blocked: boolean; hasGo: boolean; sideSteps?: boolean }): Plan {
  const { idx, seg, url, state, hiddenKeys } = browser;
  if (!env.blocked) return { kind: 'arrive', idx };
  if (idx !== null && seg === entry.seg && entry.idx !== null && idx !== entry.idx && env.hasGo) {
    const change = popChange(entry, browser);
    const arrived = readArrival(url, state, hiddenKeys);
    return {
      kind: 'compensate', delta: idx - entry.idx, originIndex: entry.idx, destinationIndex: idx, change, raw: url,
      // Destination state must be captured before traversing away (R2-2).
      restoreHidden: arrived.hidden,
      focus: popFocus(change.from, change.to),
      tab: browser.stamp,
      ...(isSideMove(entry, browser, arrived, env.sideSteps === true) && { sideOnly: true }),
    };
  }
  return { kind: 'arrive', idx, report: 'NavGuardUncompensable' };
}

export function isCurrentRewrite(entry: MainAddressEntry, operation: RewriteOperation): boolean {
  return entry.arrival === operation.arrival;
}

export function planRewrite(entry: MainAddressEntry, operation: RewriteOperation, state: unknown): Plan {
  if (!isCurrentRewrite(entry, operation)) return { kind: 'none' };
  const { url, hidden } = operation.arrival;
  if (operation.kind === 'rewrite-arrival') {
    return { kind: 'rewrite', call: { kind: 'replace', url, keepFragment: true, state: withTabStamp(withHiddenState(state, hidden), entry.stamp) }, redirect: url };
  }
  return { kind: 'rewrite', call: { kind: 'replace', url, keepFragment: true, state: withTabStamp(state, entry.stamp) } };
}

export function planPopArrival(entry: MainAddressEntry, browser: Position & { stamp?: TabStamp }, arrived: ReadArrival, record: OriginRecord | undefined, env: ArrivalEnvironment & { sideSteps?: boolean }): Acceptance {
  const { url } = arrived;
  // The first screen is where it was, so its arrival and visit stay.
  if (isSideMove(entry, browser, arrived, env.sideSteps === true)) {
    return { entry: { ...entry, idx: browser.idx }, memos: [], move: { kind: 'stamp' } };
  }
  const from = env.originProofs.address(entry.arrival.url);
  const memos: MemoChange[] = [];
  if (browser.idx === null || browser.seg !== entry.seg) memos.push({ kind: 'invalidate', reason: 'boundary' });
  else if ((from?.scopeId ?? null) !== (env.originProofs.address(url)?.scopeId ?? null)) {
    memos.push({ kind: 'invalidate', reason: 'scope' });
  }
  const origin = memos.length === 0 && record ? { proofs: env.originProofs, record } : undefined;
  return traversalArrival(entry, from, {
    entry: { ...browser, arrival: { ...arrived, rewrite: false, generation: env.generation, visitKey: env.generation, origin } },
    memos,
  }, { kind: 'advance', url, focus: popFocus(entry.arrival.url, url) }, env);
}

function traversalArrival(departure: MainAddressEntry, from: OriginAddress, next: Omit<Acceptance, 'move'>, focus: Focus, env: ArrivalEnvironment): Acceptance {
  return {
    ...next,
    entry: { ...next.entry, arrival: { ...next.entry.arrival, traversal: env.traversalFrom(departure.arrival.url, from) } },
    move: { kind: 'traversal', focus },
  };
}
