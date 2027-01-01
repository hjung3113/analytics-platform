import type { MainUsageVia, Pair } from '@ap/contracts';
import { readHiddenState, sameHidden, splitHidden, validateHidden, withHiddenState } from '../context/hiddenState';
import type { PageFocus } from '../context/pageNavigation';
import { enterPane, stripDetailExpansion } from '../links/detail-expansion';
import { withPagePreset, type Registry, type RouteMatch } from '../registry/registry';
import type { MyMenuPick } from '../saved-view/my-menus';
import type { CommitOptions } from './contexts';
import type { TabHandover } from './tab-memory';
import type { Invalidation, OriginMemo, SelectionOrigin, SelectionStep } from './entry-memos';
import type { Arrival, MainAddressEntry, MainTraversal, ReadArrival, ShareNotice } from './main-address';
import { readHistoryIdx, readHistorySeg, withHistoryIdx, type AddressChange } from './navigationGuard';
import { originPosition, recordOrigin, type createOriginProofs, type OriginRecord } from './return-origin';
import { applySideEdit, firstMove, newStep, readTabStamp, sameTabPlaces, sidesChange, stepOf, withTabStamp, type SideEdit, type TabStamp } from './tab-stamp';
import { continuesVisit } from './visit';
import { canHoldWindow, readOver, saysBack, splitWindow, windowHref, withOver, type ScreenOver } from './window-stamp';

export type OriginProofs = ReturnType<typeof createOriginProofs>;
export type OriginAddress = ReturnType<OriginProofs['address']>;
export type ResolvePolicy = {
  readonly registry: Registry;
  readonly canOpen: (menuId: string) => boolean;
};
export type ResolvedWrite = {
  next: string;
  options?: Partial<Pick<MainCommitOptions, 'kind' | 'sideEdits' | 'sideOnly' | 'restoreHidden' | 'onWritten'>>;
};
export type MainCommitOptions = Omit<CommitOptions, 'kind'> & {
  kind?: CommitOptions['kind'] | 'address-open' | 'confirmed-leave' | 'failed-pop';
  keepFragment?: boolean;
  myMenuPick?: MyMenuPick;
  shareNotice?: ShareNotice;
  /** Usage attribution published when this write is accepted. */
  via?: MainUsageVia | null;
  /** The tab and side screens asked for; absent keeps the current entry's (ADR-0190). */
  tab?: TabStamp;
  /** With `tab`: the person arrives there, as by a link. Absent, that tab is only brought forward. */
  arrives?: boolean;
  /** Changes to the list of side screens, applied in order at each write preparation. */
  sideEdits?: readonly SideEdit[];
  /** True when only the side screens change and the first screen is untouched. */
  sideOnly?: boolean;
  /** Record handover for this accepted side write, carried only by the request and plan. */
  handover?: TabHandover;
  /** Closes the first screen and shows the named side in its place. */
  promote?: string;
  /** `sideEdits` opens a screen or replaces the one there; an edit made in it does not. */
  opens?: boolean;
  /** Opens (true) or closes the settings window over the shown screen, and changes nothing else (ADR-0191). */
  settings?: boolean;
  /** Undo written as a new step: the selection that is shown again, if there was one. */
  undo?: { earlier?: SelectionStep };
  /** Computes the write from the live entry and committed policy at each admission (including after a leave question). Null refuses the write. */
  resolve?: (entry: MainAddressEntry, policy: ResolvePolicy) => ResolvedWrite | null;
  /** Originating writer generation check, re-evaluated at final acceptance (including after guard callbacks). */
  authority?: () => boolean;
  /** Settles a refused action or a held action retired before it could write. */
  onRefused?: () => void;
  /** Runs when the person explicitly chooses to stay at the unsaved-work leave dialog. */
  onCancelled?: () => void;
};
/** The one place deciding whether a write leaves the first screen untouched (only side screens or the settings window change). */
export const isSideOnly = (options: MainCommitOptions): boolean => options.sideOnly === true || options.settings !== undefined;
type WriteMode = 'push' | 'replace';
type WriteKind = NonNullable<MainCommitOptions['kind']>;
export type WriteRequest = { next: string; how: WriteMode; options: MainCommitOptions & { kind: WriteKind } };
/** Whether a write brings another history entry to the screen, or the same one is spelled anew or filled in. */
export type Shows = 'another' | 'same';
const SHOWS: Record<WriteKind, Shows> = {
  navigate: 'another', 'scope-change': 'another', 'address-open': 'another', 'confirmed-leave': 'another', 'failed-pop': 'another',
  materialize: 'same', redirect: 'same',
};
export type BrowserEntry = { url: string | null; state: unknown; window?: boolean };
/** `paired`: what the entry's own `paired` is after the write; absent, the write ends it. */
type EntryWrite = { url: string; keepFragment?: boolean; state?: unknown; window?: boolean; over?: ScreenOver; paired?: boolean };
/** `names`: the step that gets the name in `over`. */
export type HistoryWrite = EntryWrite & { kind: 'push' } | EntryWrite & { kind: 'replace'; names?: string };
export type Focus =
  | { kind: 'advance'; url: string; focus?: PageFocus }
  | { kind: 'redirect' | 'materialize' | 'activate'; url: string };
export type MemoChange =
  | { kind: 'invalidate'; reason: Invalidation; after?: number }
  | { kind: 'prune-forward-origin'; index: number }
  | { kind: 'origin'; step: string; index: number; origin: OriginMemo | undefined }
  | { kind: 'selection'; step: string; index: number; url: string; before?: SelectionOrigin };
export type Acceptance = {
  /** Its `stamp`, `window`, `over` and `paired` are not used: the store holds what the browser's entry says. */
  entry: MainAddressEntry;
  memos: MemoChange[];
  /** `traversal`, and `stamp` by history: Back or Forward. `stamp`: only the screens beside the first one or the window over it changed, so nothing arrives and nothing of the first one is touched. */
  move: { kind: 'write'; pick?: MyMenuPick; keepsPick: boolean; via?: MainUsageVia | null } | { kind: 'traversal'; focus: Focus } | { kind: 'stamp'; by: 'write' | 'history' };
};
/**
 * `changes`: what a write that is no arrival changes (ADR-0190, ADR-0191) — it brings a tab forward, promotes a side, or changes only the side screens or the window.
 * `how`: a push of the screens under an open window is written in place, so one Back always closes it.
 * `window`: whether the settings window is open after the write; `covered`: it is over the screen that writes.
 * `paired`: a write in place leaves the window's entry and the one behind it a pair.
 * `tabChanged`: another tab is shown, whether the person arrives there or not: another screen, whatever its address.
 */
export type WriteTarget = { url: string; hidden: Pair[]; declaresHidden: boolean; focus: Focus; guarded: boolean; stamp?: TabStamp; tabChanged: boolean; changes?: 'tab' | 'side' | 'window'; how: WriteMode; window: boolean; covered: boolean; paired: boolean };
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

/**
 * Another tab is brought forward, opened or arrived at. The shown one has `navigate` for its address and `setSide` for what is beside it, so a
 * tab command that names it is no write. At an address without a menu, such as the board, its screens are away: they are brought forward too.
 */
export function namesShownTab({ stamp, arrival }: MainAddressEntry, { options }: WriteRequest, { menuFor }: Pick<WriteEnvironment, 'menuFor'>) {
  if (!options.tab || options.kind === 'failed-pop' || options.tab.tab !== stamp?.tab) return false;
  return options.arrives === true || menuFor(arrival.url) !== undefined;
}

export function prepareWrite(entry: MainAddressEntry, request: WriteRequest, raw: string, env: WriteEnvironment): WriteTarget | null {
  const { options } = request;
  const stamp = stampFor(entry.stamp, options, env.menuFor(raw) !== undefined);
  if (stamp === 'refused') return null;
  const keys = env.hiddenKeysFor(raw);
  const { url: address, window: asked } = splitWindow(raw, env.addressStateMode);
  const { url, hidden: split } = splitHidden(address, keys);
  const sideOnly = isSideOnly(options);
  let hidden = split;
  if (sideOnly) hidden = entry.arrival.hidden;
  else if (!env.addressStateMode && options.kind === 'redirect') hidden = entry.arrival.hidden;
  else if (keys.length > 0 && hidden.length === 0) {
    if (options.restoreHidden) hidden = validateHidden(options.restoreHidden, keys, env.menuFor(raw)?.repeatedPageKeys);
    // The shown address with the window's key names the shown screen, whose hidden values no address says.
    else if (asked && url === entry.arrival.url) hidden = entry.arrival.hidden;
  }
  const tabChanged = entry.stamp !== undefined && stamp !== undefined && stamp.tab !== entry.stamp.tab;
  const firstChanged = entry.stamp?.first !== stamp?.first;
  let changes: WriteTarget['changes'];
  const { window, covered, paired } = windowAfter(entry, options, { url, asked: asked === true, tabChanged: tabChanged || firstChanged, short: env.addressStateMode });
  const opensHere = asked && !entry.window && !tabChanged && !firstChanged && request.how === 'push' && url === entry.arrival.url && sameHidden(hidden, entry.arrival.hidden);
  if (options.settings !== undefined || opensHere) changes = 'window';
  else if (sideOnly) changes = 'side';
  else if (options.promote !== undefined || (options.tab && entry.stamp && !options.arrives && options.kind !== 'failed-pop')) changes = 'tab';
  const how = covered && !options.sideEdits?.some(edit => edit.do === 'append') ? 'replace' : request.how;
  // The person is in the window, so a move of the screen under it takes no focus.
  let focus: Focus = { kind: 'advance', url, focus: covered ? undefined : options.focus };
  if (changes === 'tab') focus = { kind: 'activate', url };
  else if (options.kind === 'redirect') focus = { kind: 'redirect', url };
  else if (options.kind === 'materialize') focus = { kind: 'materialize', url };
  const guarded = changes !== 'window' && (request.how === 'push' || options.guard === true) && (options.kind === undefined || options.kind === 'navigate');
  return { url, hidden, declaresHidden: keys.length > 0, focus, guarded, stamp, tabChanged, changes, how, window, covered, paired };
}

/** The window goes with the screen it is over: it stays through every write of that screen and of the one beside it, and another menu or tab has it only where the address asks. */
function windowAfter(entry: MainAddressEntry, options: MainCommitOptions, to: { url: string; asked: boolean; tabChanged: boolean; short: boolean }): Pick<WriteTarget, 'window' | 'covered' | 'paired'> {
  const { kind, settings } = options;
  if (settings !== undefined) return { window: settings, covered: false, paired: false };
  if (!canHoldWindow(to.url, to.short)) return { window: false, covered: false, paired: false };
  if (kind === 'failed-pop' || to.tabChanged) return { window: to.asked, covered: false, paired: false };
  const sameScreen = isSideOnly(options) || kind === 'redirect' || kind === 'materialize' || pathname(to.url) === pathname(entry.arrival.url);
  const covered = sameScreen && entry.window === true;
  const window = covered || to.asked;
  return { window, covered, paired: entry.paired === true && sameScreen && window === (entry.window === true) };
}

/** An address without a menu (the board, a share link) has no screen beside it. Side screen edits or a whole tab list enter here. */
function stampFor(shown: TabStamp | undefined, { tab, sideEdits, promote }: MainCommitOptions, hasMenu: boolean): TabStamp | undefined | 'refused' {
  if (promote !== undefined) {
    if (!hasMenu || !shown?.side.some(item => item.id === promote)) return 'refused';
    return { ...shown, first: promote, side: shown.side.filter(item => item.id !== promote) };
  }
  if (sideEdits && sideEdits.length > 0) {
    if (!shown) return 'refused';
    let next = shown.side;
    for (const edit of sideEdits) {
      const applied = applySideEdit(next, edit, shown.first);
      if (applied === 'refused') return 'refused';
      next = applied;
    }
    const stamp = { ...shown, side: next };
    return hasMenu || stamp.side.length === 0 ? stamp : { ...stamp, side: [] };
  }
  const base = tab ?? shown;
  const stamp = base && tab ? { ...base, side: tab.side.map(({ id, screen }) => ({ id, screen: { ...screen, query: enterPane(screen.query) } })) } : base;
  return !stamp || hasMenu || stamp.side.length === 0 ? stamp : { ...stamp, side: [] };
}

/** Back or Forward that stays on the first screen's step in the same tab: an entry without a stamp belongs to another tab in each document, and without tabs only `over` names another entry's step. An older version can rewrite an entry and keep no step, so what it shows is compared too. */
function isSideMove(entry: MainAddressEntry, to: Position & Shown, arrived: ReadArrival) {
  if (to.idx === null || to.stamp?.tab !== entry.stamp?.tab || to.stamp?.first !== entry.stamp?.first || (to.idx === entry.idx && to.seg === entry.seg)) return false;
  return stepOf(to) === stepOf(entry) && arrived.url === entry.arrival.url && sameHidden(arrived.hidden, entry.arrival.hidden);
}

export function isSameWrite(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, from: string) {
  // A short-address open publishes even if the decorator resolved it from the cache first. A failed replay is a confirmed Back: it always lands.
  return request.options.kind !== 'address-open' && request.options.kind !== 'failed-pop' && target.url === from && sameHidden(target.hidden, entry.arrival.hidden)
    && !changesStamp(entry.stamp, target.stamp) && (entry.window === true) === target.window;
}

/** Another tab or other side screens: an entry of its own even at an equal address. */
function changesStamp(from: TabStamp | undefined, to: TabStamp | undefined) {
  return from !== undefined && to !== undefined && (from.tab !== to.tab || !sameTabPlaces(from, to));
}

type Refused = { kind: 'refused'; cancelFocus: boolean; report?: 'NavTargetRefused' | 'NavMovedUnderWrite'; /** The address is the one shown, so there is nothing to write. */ onSame?: () => void };
type Held = { kind: 'held'; change: AddressChange; raw: string; stamp?: TabStamp; hidden?: readonly Pair[]; sideOnly: boolean };
type WritePosition = { here: number | null; hereSeg: string | null };
type Admitted = WritePosition & {
  kind: 'admitted';
  target: WriteTarget;
  browser: BrowserEntry;
  stamping: boolean;
  newSegment: string | null;
  /** The resolved request for this admission, when `options.resolve` computed it from the live entry. */
  request?: WriteRequest;
  /** The undoable selection of the entry being left. */
  selection?: SelectionStep;
};
export type WriteAdmission = Refused | Held | Admitted;
export type Plan =
  | { kind: 'none' }
  | Refused
  | (Held & { request: WriteRequest })
  | {
    kind: 'ready';
    calls: HistoryWrite[];
    /** The id of the side screen that this write opens. */
    opened?: string;
    /** The request's `onWritten`, run once the write is accepted. */
    onWritten?: () => void;
    handover?: TabHandover;
    focus?: Focus;
    memos: MemoChange[];
    scroll: boolean;
    /** Whether this write is a confirmed leave whose accepted destination gives up hidden tab work. */
    giveUp?: boolean;
    /** Asked once the calls are done: a write that the browser dropped wrote nothing, so there is no `onWritten`. */
    dropped?: (written: BrowserEntry) => boolean;
    /** Asked once the calls are done: `same` also for a write that the browser dropped. */
    shows: (written: BrowserEntry) => Shows;
    nextEntry: (written: BrowserEntry, env: WrittenEnvironment) => Acceptance;
  }
  | { kind: 'arrive'; idx: number | null; report?: 'NavGuardUncompensable'; giveUp?: boolean }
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
  }
  | { kind: 'undo'; event: KeyboardEvent }
  | { kind: 'close-window'; authority: () => boolean }
  | { kind: 'rewrite'; call: HistoryWrite; redirect?: string; shows: Shows };

export function planWrite(entry: MainAddressEntry, asked: WriteRequest, admission: WriteAdmission): Plan {
  if (admission.kind === 'refused') return admission;
  if (admission.kind === 'held') return { ...admission, request: asked };
  const { target, browser, stamping } = admission;
  // A boundary without entry state could not tell the window's entry from the one behind it, so the window opens in place.
  const request: WriteRequest = { ...(admission.request ?? asked), how: target.changes === 'window' && !stamping ? 'replace' : target.how };
  const giveUp = request.options.kind === 'confirmed-leave' || request.options.kind === 'failed-pop';
  if (target.changes === 'side' || target.changes === 'window') return planSideWrite(entry, request, target, admission, giveUp);
  const history = planHistory(entry, request, target, browser, admission);
  const dropped = judgeWrite(stamping, browser, history.calls);
  return {
    kind: 'ready', calls: history.calls, memos: history.memos, onWritten: request.options.onWritten, dropped,
    focus: request.options.kind === 'failed-pop' ? undefined : target.focus,
    scroll: request.how === 'push' && !target.changes && !request.options.keepsScroll, ...(giveUp && { giveUp }), shows: written => dropped(written) ? 'same' : SHOWS[request.options.kind],
    // The location adapter may normalize the written URL or state.
    nextEntry: (written, env) => dropped(written)
      ? { entry: { ...entry, idx: readHistoryIdx(written.state), seg: readHistorySeg(written.state) }, memos: [], move: { kind: 'stamp', by: 'write' } }
      : planWritten(entry, request, target, history, browser.url ?? '', written, { ...env, stamping }),
  };
}

type PushedPosition = { idx: number | null; seg: string | null };
/** The position a push gets, and the call that numbers the entry it leaves where nothing numbered that yet. */
function planPosition(entry: MainAddressEntry, { browser, stamping, here, hereSeg, newSegment }: Admitted): PushedPosition & { before?: HistoryWrite } {
  if (!stamping) return { idx: entry.idx, seg: entry.seg };
  if (here !== null) return { idx: here + 1, seg: hereSeg };
  return { idx: 1, seg: newSegment, ...(browser.url !== null && {
    before: { kind: 'replace', url: browser.url, keepFragment: true, window: entry.window, over: entry.over, state: withHistoryIdx(withTabStamp(browser.state, entry.stamp), 0, newSegment) },
  }) };
}
/** The parts of browser state that an address write owns. Foreign history state does not acknowledge a Kernel write. */
function sameEntry(a: BrowserEntry, b: BrowserEntry): boolean {
  if (a.url !== b.url || !!a.window !== !!b.window) return false;
  const left = a.state;
  const right = b.state;
  if (left === right) return true;
  const tab = readTabStamp(left);
  const other = readTabStamp(right);
  return tab?.owner === other?.owner && tab?.tab === other?.tab && tab?.step === other?.step
    && sameTabPlaces(tab, other)
    && readHistoryIdx(left) === readHistoryIdx(right) && readHistorySeg(left) === readHistorySeg(right)
    && sameHidden(readHiddenState(left), readHiddenState(right))
    && readOver(left)?.step === readOver(right)?.step && saysBack(left) === saysBack(right);
}

/** A numbered push must land at its assigned index. Otherwise an unchanged readback can only acknowledge an unchanged request. */
export function isDropped(kind: HistoryWrite['kind'], before: BrowserEntry, asked: BrowserEntry, written: BrowserEntry): boolean {
  const idx = readHistoryIdx(asked.state);
  if (kind === 'push' && idx !== null) return readHistoryIdx(written.state) !== idx;
  return sameEntry(before, written) && !sameEntry(before, asked);
}

function judgeWrite(stamping: boolean, before: BrowserEntry, calls: HistoryWrite[]) {
  const call = calls.at(-1);
  if (!call) throw new Error('A write makes at least one history call');
  const asked = { ...call, state: withOver(call.state, call.over, call.paired === true && call.window === true) };
  return (written: BrowserEntry) => stamping && isDropped(call.kind, before, asked, written);
}
const numbered = (state: unknown, { idx, seg }: PushedPosition, stamping: boolean) => (stamping && idx !== null ? withHistoryIdx(state, idx, seg) : state);

/** Only the screens beside the first one or the window over it change: one entry at the same address, on the first screen's step, and nothing of that one is touched. */
function planSideWrite(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, admission: Admitted, giveUp: boolean): Plan {
  const { url, hidden, declaresHidden, stamp, window, paired } = target;
  const { browser, stamping } = admission;
  let position: PushedPosition = { idx: entry.idx, seg: entry.seg };
  const calls: HistoryWrite[] = [];
  if (request.how === 'replace') calls.push({ kind: 'replace', url, keepFragment: true, state: withTabStamp(browser.state, stamp), window, over: entry.over, paired });
  else {
    const { before, ...next } = planPosition(entry, admission);
    position = next;
    let step = stepOf({ seg: next.seg, idx: next.idx === null ? null : next.idx - 1, stamp: entry.stamp, over: entry.over });
    if (window && step !== undefined && !stamp && !entry.over && browser.url !== null) {
      // Without tabs a position names the step, and a later screen there would take that name over. Two entries show this one now, so it gets its own.
      const names = step;
      step = newStep();
      calls.push({ kind: 'replace', url: browser.url, keepFragment: true, state: before ? before.state : browser.state, over: { step }, names });
    } else if (before) calls.push(before);
    const state = withTabStamp(declaresHidden ? withHiddenState(null, hidden) : undefined, stamp && { ...stamp, ...(step !== undefined && { step }) });
    calls.push({ kind: 'push', url, keepFragment: true, state: numbered(state, next, stamping), window, ...(window && step !== undefined && { over: { step }, paired: true }) });
  }
  const dropped = judgeWrite(stamping, browser, calls);
  // An edit keeps the items it leaves alone, so the opened screen is the one that was not there.
  const opened = request.options.opens ? stamp?.side.find(item => !entry.stamp?.side.includes(item))?.id : undefined;
  return {
    kind: 'ready', calls, memos: [], opened, onWritten: request.options.onWritten, handover: request.options.handover, dropped, scroll: false, ...(giveUp && { giveUp }), shows: written => dropped(written) ? 'same' : SHOWS[request.options.kind],
    // The number is the one of the entry the browser is on: a number ahead of it would make the next Forward look like no move, and no input would be asked about.
    nextEntry: written => ({
      entry: { ...entry, ...(dropped(written) ? { idx: readHistoryIdx(written.state), seg: readHistorySeg(written.state) } : position) }, memos: [], move: { kind: 'stamp', by: 'write' },
    }),
  };
}

function planHistory(entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, browser: BrowserEntry, env: Admitted) {
  const { url, hidden, declaresHidden, window, covered, paired } = target;
  const { options, how } = request;
  const { here, hereSeg } = env;
  const sameSegment = hereSeg === entry.seg;
  const sameEntry = browser.url === entry.arrival.url && here === entry.idx && sameSegment;
  const stamp = target.stamp && { ...target.stamp, step: newStep() };
  // Without tabs a named entry gets a new name at each write and never goes back to its position's, which Forward could give to the window's entry too.
  const named = how === 'replace' && entry.over !== undefined && (covered || !stamp);
  const over: ScreenOver | undefined = named ? { step: stamp?.step ?? newStep() } : undefined;
  const selection = here !== null && sameSegment && env.selection?.url === browser.url ? env.selection : undefined;
  const keepStep = how === 'replace' && options.preserveSelectionUndo === true && selection !== undefined;
  const calls: HistoryWrite[] = [];
  const memos: MemoChange[] = [];
  if (here === null || !sameSegment || (how === 'replace' && !keepStep)) memos.push({ kind: 'invalidate', reason: 'selection' });
  else memos.push({ kind: 'invalidate', reason: 'selection', after: here });

  let { idx, seg }: PushedPosition = entry;
  if (how === 'replace') {
    const state = withTabStamp(declaresHidden ? withHiddenState(browser.state, hidden) : undefined, stamp);
    const keepFragment = options.keepFragment === true || options.kind === 'redirect' || options.kind === 'materialize' || options.kind === 'address-open';
    calls.push({ kind: 'replace', url, keepFragment, window, over, paired,
      state: here === null ? state : withHistoryIdx(state, here, hereSeg) });
  } else {
    const { before, ...next } = planPosition(entry, env);
    ({ idx, seg } = next);
    if (before) calls.push(before);
    const state = withTabStamp(declaresHidden ? withHiddenState(null, hidden) : undefined, stamp);
    calls.push({ kind: 'push', url, state: numbered(state, next, env.stamping), window });
  }
  return { calls, memos, idx, seg, here, hereSeg, sameSegment, sameEntry, selection, keepStep, stamp, over };
}

type WrittenEnvironment = ArrivalEnvironment & { registry: Registry; currentGeneration: boolean };

function planWritten(
  entry: MainAddressEntry, request: WriteRequest, target: WriteTarget, history: ReturnType<typeof planHistory>,
  departure: string, written: BrowserEntry, env: WrittenEnvironment & { stamping: boolean },
): Acceptance {
  const { options, how } = request;
  const { originProofs } = env;
  const { idx, seg, here, hereSeg, sameSegment, sameEntry, selection, keepStep, stamp, over } = history;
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
  const records = !target.changes && wroteEntry && sameEntry && options.kind !== 'failed-pop' && env.currentGeneration;
  const record = records && from && to ? recordOrigin(env.registry, departure, from, to, prior, { mint, carried }) : undefined;
  const origin = record ? { proofs: originProofs, record } : undefined;
  // Under a window that closes by Back the entry behind shows the screen's step too, and it outlives the window's.
  const madeAt = (position: number) => (target.covered && target.paired ? position - 1 : position);
  if (wroteEntry) memos.push({
    kind: 'origin', step: stepOf({ seg: segment, idx: index, stamp, over }) ?? originPosition(segment, index), index: madeAt(index), origin: record ? { record, url, owner: originProofs } : undefined,
  });
  const step = stepOf({ seg, idx, stamp, over });
  if (step !== undefined && idx !== null) {
    if (how === 'push' && env.stamping) {
      if (options.analysisSelection) {
        const left = stepOf({ seg, idx: idx - 1, stamp: entry.stamp, over: entry.over });
        memos.push({ kind: 'selection', step, index: idx, url: target.url, before: left === undefined ? undefined : { step: left, url: arrival.url, hidden: arrival.hidden } });
      } else if (options.undo?.earlier) memos.push({ kind: 'selection', step, index: idx, url: target.url, before: options.undo.earlier.before });
    }
    if (keepStep) memos.push({ kind: 'selection', step, index: madeAt(idx), url, before: selection?.before });
  }

  let shareNotice = options.shareNotice;
  const previous = arrival.shareNotice;
  if (!shareNotice && previous?.gen === env.gen && arrivalRewrite && previous.pathname === pathname(departure)) {
    shareNotice = { ...previous, pathname: pathname(url) };
  }
  const presentationOnly = how === 'replace' && !target.tabChanged && sameHidden(target.hidden, arrival.hidden)
    && stripDetailExpansion(departure) === stripDetailExpansion(url);
  const rePresents = arrivalRewrite || presentationOnly;
  let traversal: MainTraversal | undefined;
  const sameArrival = options.kind === 'address-open' || rePresents;
  if (sameArrival) traversal = arrival.traversal;
  const resumed = target.changes === 'tab' || (sameArrival && arrival.resumed);
  const picked = options.myMenuPick?.kind === 'arrival' || (sameArrival && arrival.picked);
  const continues = options.kind !== 'failed-pop' && !target.changes && !target.tabChanged && continuesVisit(from, to, arrival.url, url);
  const visitKey = continues ? arrival.visitKey : env.generation;

  const next = {
    entry: { idx, seg, arrival: {
      url, hidden: target.hidden, rewrite: false, generation: env.generation, visitKey, origin, traversal,
      ...(resumed && { resumed }),
      ...(picked && { picked }),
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
export type Traversal = { kind: 'idle' | 'undo' | 'closing' } | { kind: 'guarded'; compensating?: number; replaying?: number };
type Shown = Pick<MainAddressEntry, 'stamp' | 'window' | 'over'>;
/** `loses`: the entry ends unsaved work that its tab keeps. */
export type BrowserPop = Position & Shown & { url: string; state: unknown; hiddenKeys: readonly string[]; loses?: AddressChange['loses']; keepsTabWork?: 'all' | 'main' };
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
    if (position.idx !== null && position.seg === entry.seg && position.idx === traversal.replaying) return 'replayed';
  }
  return 'fresh';
}

export function popChange(entry: MainAddressEntry, browser: BrowserPop): AddressChange {
  const tabChanged = browser.stamp !== undefined && entry.stamp !== undefined && browser.stamp.tab !== entry.stamp.tab;
  const sides = sidesChange(entry.stamp, browser.stamp);
  const moved = firstMove(entry.stamp, browser.stamp);
  return { from: entry.arrival.url, to: browser.url, hiddenKeys: browser.hiddenKeys, ...(tabChanged && { tabChanged }), ...(browser.loses && { loses: browser.loses }), ...(browser.keepsTabWork && { keepsTabWork: browser.keepsTabWork }), ...(sides && { sides }), ...(moved && { firstMove: moved }) };
}

/**
 * Back or Forward straight between a screen and the window opened over it (ADR-0191). Only what this document saw proves that the two belong
 * together, never what the entries say: the screen under the window goes on writing, and what it shows now is what both show.
 */
export function isWindowMove({ paired, window, idx, seg }: MainAddressEntry, to: Position): boolean {
  return paired === true && idx !== null && to.seg === seg && to.idx === idx + (window ? -1 : 1);
}

/** What brings the reached entry of a window move to the live screen; undefined where it says just that. `held`: the stamp read from `state`, whoever its owner is. */
export function planWindowMove(live: MainAddressEntry, to: Shown, arrived: ReadArrival, state: unknown, held: TabStamp | undefined): HistoryWrite | undefined {
  const { stamp, arrival: { url, hidden } } = live;
  const step = stepOf(live);
  let over: ScreenOver | undefined;
  if (step !== undefined && (to.window || !stamp)) over = { step };
  const says = !arrived.rewrite && arrived.url === url && sameHidden(arrived.hidden, hidden) && to.over?.step === over?.step
    && (!stamp || (held?.owner === stamp.owner && held.tab === stamp.tab && held.step === stamp.step && sameTabPlaces(held, stamp)));
  return says ? undefined : { kind: 'replace', url, keepFragment: true, state: withTabStamp(withHiddenState(state, hidden), stamp), window: to.window, over, paired: true };
}

export function planPop(entry: MainAddressEntry, browser: BrowserPop, env: { blocked: boolean; hasGo: boolean }): Plan {
  const { idx, seg, url, state, hiddenKeys } = browser;
  if (!env.blocked) return { kind: 'arrive', idx };
  if (idx !== null && seg === entry.seg && entry.idx !== null && idx !== entry.idx && env.hasGo) {
    const change = popChange(entry, browser);
    const arrived = readArrival(url, state, hiddenKeys);
    return {
      kind: 'compensate', delta: idx - entry.idx, originIndex: entry.idx, destinationIndex: idx, change, raw: windowHref(url, browser.window),
      // Destination state must be captured before traversing away (R2-2).
      restoreHidden: arrived.hidden,
      focus: popFocus(change.from, change.to),
      tab: browser.stamp,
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
    return { kind: 'rewrite', call: { kind: 'replace', url, keepFragment: true, state: withTabStamp(withHiddenState(state, hidden), entry.stamp), window: entry.window, over: entry.over, paired: entry.paired }, redirect: url, shows: 'same' };
  }
  return { kind: 'rewrite', call: { kind: 'replace', url, keepFragment: true, state: withTabStamp(state, entry.stamp), window: entry.window, over: entry.over, paired: entry.paired }, shows: 'same' };
}

export function planPopArrival(entry: MainAddressEntry, browser: Position & Shown, arrived: ReadArrival, record: OriginRecord | undefined, env: ArrivalEnvironment): Acceptance {
  const { url } = arrived;
  // The first screen is where it was, so its arrival and visit stay.
  if (isSideMove(entry, browser, arrived)) {
    return { entry: { ...entry, idx: browser.idx, seg: browser.seg }, memos: [], move: { kind: 'stamp', by: 'history' } };
  }
  const from = env.originProofs.address(entry.arrival.url);
  const memos: MemoChange[] = [];
  if (browser.idx === null || browser.seg !== entry.seg) memos.push({ kind: 'invalidate', reason: 'boundary' });
  else if ((from?.scopeId ?? null) !== (env.originProofs.address(url)?.scopeId ?? null)) {
    memos.push({ kind: 'invalidate', reason: 'scope' });
  }
  const origin = memos.length === 0 && record ? { proofs: env.originProofs, record } : undefined;
  const resumesFirst = browser.stamp?.first !== undefined
    || (browser.stamp?.tab === entry.stamp?.tab && entry.stamp?.first !== browser.stamp?.first);
  return traversalArrival(entry, from, {
    entry: { ...browser, arrival: { ...arrived, rewrite: false, generation: env.generation, visitKey: env.generation, origin, ...(resumesFirst && { resumed: true }) } },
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
