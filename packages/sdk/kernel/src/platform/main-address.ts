import type { TabHandover } from './tab-memory';
import { useInsertionEffect, useMemo, useState } from 'react';
import { scrollMain } from './main-scroll';
import type { MainUsageVia, Pair } from '@ap/contracts';
import { isAppPath, type PlatformLocation } from '../context/location';
import { withHiddenState } from '../context/hiddenState';
import type { AppValue, SavedViewTraversal } from './contexts';
import { createEntryMemos } from './entry-memos';
import {
  isCurrentRewrite, isSameWrite, isSideOnly, isWindowMove, namesShownTab, planPop, planPopArrival, planRewrite, planWindowMove, planWrite, popChange, prepareWrite, readArrival, settlePop, trackTraversal, writeHref,
  type Acceptance, type BrowserEntry, type Focus, type HistoryWrite, type MainCommitOptions, type MemoChange, type OriginAddress,
  type OriginProofs, type Plan, type RewriteOperation, type Shows, type Traversal, type WriteAdmission, type WriteEnvironment, type WriteRequest,
} from './main-address-plan';
import { readHistoryIdx, readHistorySeg, type AddressChange } from './navigationGuard';
import type { OriginRecord } from './return-origin';
import { hasSeveralTabs, keepWindowTab, openingTab } from './tab-id';
import type { PaneScreen } from './PaneProviders';
import { besideOf, cellOf, firstMove, readTabStamp, reuseSides, sameTabPlaces, sidesChange, stepOf, withTabStamp, type Place, type SideScreen, type TabStamp } from './tab-stamp';
import { tabStampWithSuccessors } from './retiredMenus';
import { createSideFocus } from './side-focus';
import type { HostPlatform } from './types';
import { readOver, saysBack, splitWindow, windowHref, withOver, type ScreenOver } from './window-stamp';

export type ShareNotice = { value: NonNullable<HostPlatform['arrivalNotice']>; pathname: string; gen: string };
export type MainTraversal = SavedViewTraversal & { owner: object };
export type ReadArrival = { url: string; hidden: Pair[]; rewrite: boolean };
export type Arrival = ReadArrival & {
  generation: symbol;
  visitKey: symbol;
  origin?: { proofs: OriginProofs; record: OriginRecord };
  traversal?: MainTraversal;
  /** Its tab was brought back to the address the person left it at, so what was open there still is (ADR-0190). Stays through repairs of the entry. */
  resumed?: true;
  /** This entry arrived carrying a sidebar pick from another menu (#4880). Stays through repairs of the same arrival. */
  picked?: true;
  shareNotice?: ShareNotice;
};
/** `stamp`: what the browser's entry itself says about its tab, whoever its owner is; `seen` decides what it means now (ADR-0190). `window`: the settings window is open over the screen (ADR-0191); `arrival.url` never holds its key. `over`: the earlier screen the entry shows. `paired`: this document knows that the window's entry and the one behind it, of which this is one, are the pair that opening made. */
export type MainAddressEntry = { arrival: Arrival; idx: number | null; seg: string | null; traversed?: symbol; stamp?: TabStamp; window?: boolean; over?: ScreenOver; paired?: boolean };

const editableTarget = 'input, textarea, select, [role="textbox"], [role="combobox"]';
const dialogSelector = (filter = '') => `dialog[open], [role="dialog"]${filter}, [role="alertdialog"]${filter}`;
const focusStopsUndo = `${editableTarget}, ${dialogSelector()}`;
const openOverlay = `${dialogSelector(':not([aria-modal="false"]):not([data-state="closed"])')}, [role="menu"][data-state="open"], [role="listbox"][data-state="open"]`;
// `data-floating-window` marks a shown floating frame (window or fill), title bar included. The frame's mode attribute name is a
// lazy-chunk marker (tooling/scripts/check-lazy-chunks.mjs), so this start-up module must not spell it.
const paneOrWindow = '[data-pane-id], [data-floating-window]';
const segmentSuffixLength = 8;
const segmentFractionOffset = '0.'.length;
const NO_SIDES: readonly SideScreen[] = [];

function isAnalysisUndo(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey
    || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return false;
  const focused = document.activeElement;
  if ((event.target instanceof Element && event.target.closest(paneOrWindow)) || focused?.closest(paneOrWindow)) return false;
  if (focused?.closest(focusStopsUndo) || (focused instanceof HTMLElement && focused.isContentEditable)) return false;
  return !Array.from(document.querySelectorAll(openOverlay)).some(node => !node.closest('[hidden], [aria-hidden="true"]'));
}

/** One person on one deployment; `id` is their `historyOwner`. */
export type TabOwner = { id: string; userId: string };

type AddressEnvironment = WriteEnvironment & {
  /** The person of this commit; absent in a host without tabs. */
  tabOwner?: TabOwner;
  location: PlatformLocation;
  registry: AppValue['pub']['registry'];
  canOpen: AppValue['pub']['canOpen'];
  addressState: AppValue['internal']['addressState'];
  addressPolicy: AppValue['internal']['addressPolicy'];
  pageNavigation: AppValue['internal']['mainNavigation'];
  guard: AppValue['internal']['guard'];
  usageNav: AppValue['internal']['usageNav'];
  originProofs: OriginProofs;
  gen: string;
  traversalFrom: (href: string, from: OriginAddress) => MainTraversal;
  admitsPick: (pick: MainCommitOptions['myMenuPick']) => boolean;
  settlePick: (pick: MainCommitOptions['myMenuPick'], keeps: boolean) => void;
  dropPick: () => void;
  /** Whether showing this entry of a tab ends unsaved work that tab keeps. */
  losesWork?: (url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[], place?: Place) => boolean;
  /** Whether the destination keeps tab work (`'all'` for a route without a menu, `'main'` for an unread short address of the same menu). */
  keepsTabWork?: (url: string, stamp: TabStamp | undefined) => 'all' | 'main' | undefined;
  /** Applies the record rule to the accepted entry before subscribers can draw it. */
  arriveWork?: (entry: MainAddressEntry, handover?: TabHandover) => void;
  /** Marks kept work that an agreed move would end as given up before the move runs. */
  giveUpWork?: (url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[]) => void;
};

type Operation = { kind: 'write'; request: WriteRequest } | { kind: 'pop' }
  | { kind: 'undo'; event: KeyboardEvent }
  | { kind: 'close-window'; authority: () => boolean }
  | RewriteOperation;

function createMainAddress(initial: MainAddressEntry, policy: Pick<AddressOptions, 'addressState' | 'addressPolicy' | 'registry'>) {
  let entry = initial;
  let { addressState: decorator, addressPolicy: adoptedPolicy } = policy;
  const { registry: initialRegistry } = policy;
  const readStamp = (state: unknown) => tabStampWithSuccessors(environment?.registry ?? initialRegistry, readTabStamp(state));
  const opening = initial.stamp;
  const memos = createEntryMemos();
  if (initial.idx !== null) memos.holdStamp(initial.seg, initial.idx, initial.stamp, initial.over);
  let environment: AddressEnvironment | undefined;
  let traversal: Traversal = { kind: 'idle' };
  /**
   * How often another entry came to be shown (#4523). A write that waits for a callback is overtaken when this changed. The plan of each
   * write says what it shows, so nothing is read back from an entry's state but the Kernel's own number.
   */
  let moves = 0;
  const countMove = (shows: Shows) => { if (shows === 'another') moves++; };
  let reporter: ((error: unknown) => string) | undefined;
  const earlyRefusals: Error[] = [];
  const listeners = new Set<() => void>();
  const sideFocus = createSideFocus();
  const get = () => entry;
  /** `for`: the address a tab was picked for, by a render that need not come to the screen. `keepTab` settles it. */
  const homes = new Map<string, { tab: string; for: string | null }>();
  /** The tab that entries of `owner` without a stamp of theirs belong to: the one this document opened on, or first showed them. Reads only: a render asks. */
  const homeTab = ({ id, userId }: TabOwner) => {
    if (opening?.owner === id) return opening.tab;
    const { url, rewrite } = entry.arrival;
    const held = homes.get(id);
    if (held && (held.for === null || held.for === url)) return held.tab;
    // Hidden conditions that the address names are never said by the address of a shown tab, so it is another one.
    const tab = openingTab(userId, at => !rewrite && (decorator ? decorator.sameAddress(adoptedPolicy, url, at) : url === at));
    homes.set(id, { tab, for: url });
    return tab;
  };
  /** Whether the person has several tabs, as the owner of the tab list said last. */
  const several = new Map<string, boolean>();
  const hasSeveral = ({ id, userId }: TabOwner) => {
    const held = several.get(id) ?? hasSeveralTabs(userId);
    several.set(id, held);
    return held;
  };
  /**
   * Whose tab entries count now: the person of the committed session. Nobody while the adapter already reports another session, and
   * nobody in a host without tabs. Ask at each use; never keep the answer.
   */
  const ownerNow = () => (environment?.originProofs.isCurrentGeneration() ? environment.tabOwner : undefined);
  /** What `stamp` means now: the owner's own as it is, anything else their home tab without side screens. */
  const seenTab = (stamp: TabStamp | undefined): TabStamp | undefined => {
    const owner = ownerNow();
    if (!owner) return;
    if (stamp?.owner === owner.id) return stamp;
    return { owner: owner.id, tab: homeTab(owner), side: [] };
  };
  /** Where the next document of this window starts. Only for what is on the screen, never from a render. */
  function keepTab() {
    const owner = ownerNow();
    const stamp = seenTab(entry.stamp);
    if (!owner || !stamp) return;
    homes.set(owner.id, { tab: homeTab(owner), for: null });
    keepWindowTab(owner.userId, stamp.tab, hasSeveral(owner) ? entry.arrival.url : null);
  }
  const seen = (): MainAddressEntry => ({ ...entry, stamp: seenTab(entry.stamp) });
  /** What keys the screen drawn for `owner`: the tab id of an entry of theirs, empty on their home tab and for any other entry. */
  const screenKey = (owner: TabOwner, { stamp }: Pick<MainAddressEntry, 'stamp'> = entry) => (stamp?.owner === owner.id && stamp.tab !== homeTab(owner) ? stamp.tab : '');
  /** The live tab drawn for `owner`. */
  const shownTab = (owner: TabOwner) => (entry.stamp?.owner === owner.id ? entry.stamp.tab : homeTab(owner));
  const first = (owner: TabOwner, { stamp }: Pick<MainAddressEntry, 'stamp'> = entry) => stamp?.owner === owner.id ? stamp.first : undefined;
  /** The screen drawn beside the first one for `owner`; another person's entry has none. */
  const side = (owner: TabOwner): PaneScreen | null => (entry.stamp?.owner === owner.id ? besideOf(entry.stamp) : null);
  /** Every side screen of the shown entry for `owner`; another person's entry has none. */
  const sides = (owner: TabOwner): readonly SideScreen[] => (entry.stamp?.owner === owner.id && entry.stamp.side.length > 0 ? entry.stamp.side : NO_SIDES);

  function report(name: string, defer?: 'until-layout') {
    const error = new Error(name);
    error.name = name;
    if (reporter) reporter(error);
    else if (defer === 'until-layout') earlyRefusals.push(error);
  }

  function applyMemos(changes: MemoChange[], owner: OriginProofs) {
    for (const change of changes) {
      switch (change.kind) {
        case 'invalidate': memos.invalidate(change.reason, change.after); break;
        case 'prune-forward-origin': memos.pruneForward(change.index); break;
        case 'origin':
          if (environment?.originProofs === owner) memos.setOrigin(change.step, change.index, change.origin);
          break;
        case 'selection': memos.setSelection(change.step, change.index, change.url, change.before); break;
      }
    }
  }

  const sidesNow = (owner: TabOwner, { menuFor }: AddressEnvironment) => ({
    owner: owner.id, tab: shownTab(owner), first: menuFor(entry.arrival.url) !== undefined,
    firstId: first(owner), firstRoute: entry.arrival.url.split('?')[0] ?? '', sides: sides(owner),
  });
  function announce() {
    for (const listener of listeners) listener();
  }

  function publishVia(via: MainUsageVia | null, env: AddressEnvironment | undefined = environment) {
    if (env) env.usageNav.current.via = via;
  }

  function accept(plan: Acceptance, env: AddressEnvironment, { scroll = false, giveUp = false, opened, focus, handover }: { scroll?: boolean; giveUp?: boolean; opened?: string; focus?: Focus; handover?: TabHandover } = {}) {
    if (plan.move.kind === 'traversal') {
      focus = plan.move.focus;
      publishVia('history', env);
      env.guard.dropRequest();
    } else if (plan.move.kind === 'stamp') {
      // What the person was asked about is no longer what a waiting question would leave.
      env.guard.dropRequest();
    } else if (plan.move.via !== undefined) {
      publishVia(plan.move.via, env);
    }
    applyMemos(plan.memos, env.originProofs);
    // The stamp, the window, what it is over and the pair were taken from the browser's entry when that was written or arrived at.
    entry = { ...plan.entry, stamp: entry.stamp, window: entry.window, over: entry.over, paired: entry.paired, ...(plan.move.kind === 'traversal' && { traversed: plan.entry.arrival.generation }) };
    if (giveUp) env.giveUpWork?.(entry.arrival.url, entry.stamp, entry.arrival.hidden);
    switch (plan.move.kind) {
      case 'traversal':
        env.dropPick();
        if (scroll) scrollMain();
        env.guard.traversed();
        break;
      case 'write':
        env.settlePick(plan.move.pick, plan.move.keepsPick);
        break;
      case 'stamp': break;
    }
    keepTab();
    env.arriveWork?.(entry, handover);
    // Before `announce`, so the page still has the screens of the address before. The owner is asked anew: a session can have ended by now.
    const owner = ownerNow();
    const paneFocus = env.tabOwner && sideFocus.accept(owner && sidesNow(owner, env), { opened, history: plan.move.kind === 'traversal' || (plan.move.kind === 'stamp' && plan.move.by === 'history') });
    if (focus) requestFocus(env.pageNavigation, focus, paneFocus?.follows === true);
    announce();
    if (scroll && plan.move.kind === 'write') scrollMain();
  }

  /** What an entry of the browser says: its address without the window's key, and that window. */
  const readEntry = (location: PlatformLocation): { url: string | null; window?: boolean } => {
    const raw = location.read();
    return raw === null ? { url: null } : splitWindow(raw, decorator !== undefined);
  };

  function holdStamp(state: unknown, window: boolean | undefined, paired = false) {
    const stamp = readStamp(state);
    const held = entry.stamp;
    // History gives a new copy at each write; reusing unchanged items keeps untouched side providers from redrawing.
    const nextSide = stamp ? (held ? reuseSides(stamp.side, held.side) : stamp.side.length === 0 ? NO_SIDES : stamp.side) : undefined;
    entry = { ...entry, stamp: stamp && nextSide !== undefined ? { ...stamp, side: nextSide } : stamp, window, over: readOver(state), paired };
    const idx = readHistoryIdx(state);
    if (idx !== null) memos.holdStamp(readHistorySeg(state), idx, entry.stamp, entry.over);
  }

  /** Numbers or names the entry that the next push leaves. Its address is not written, so it is neither shortened nor stored. */
  function prepareDeparture(location: PlatformLocation, call: HistoryWrite & { kind: 'replace' }) {
    if (decorator?.location !== location) return executeHistory(location, call);
    const state = withOver(call.state, call.over, false);
    decorator.restamp(state);
    const { url, window } = readEntry(location);
    return { url, state: location.readState?.(), window, requestedState: state };
  }

  /** Read back what the browser took before publishing the entry or committing its short address. */
  function executeHistory(location: PlatformLocation, call: HistoryWrite, dropped?: (written: BrowserEntry) => boolean) {
    const url = windowHref(call.url, call.window);
    const state = withOver(call.state, call.over, call.paired === true && call.window === true);
    const short = dropped && decorator?.location === location ? decorator : undefined;
    let publish: (() => void) | undefined;
    if (short) publish = short.writeWithDeferredStore(call.kind, url, { keepFragment: call.keepFragment, state });
    else if (call.kind === 'replace') location.replace(url, { keepFragment: call.keepFragment, state });
    else if (call.keepFragment) location.push(url, state, { keepFragment: true });
    else if (state !== undefined) location.push(url, state);
    else location.push(url);
    const { url: read, window } = readEntry(location);
    const written = { url: read, state: location.readState?.(), window };
    const accepted = !dropped?.(written);
    if (accepted) publish?.();
    return { ...written, accepted, requestedState: state };
  }

  function holdWritten(location: PlatformLocation, call: HistoryWrite, written: ReturnType<typeof prepareDeparture>) {
    holdStamp(location.readState ? written.state : written.requestedState, written.window,
      call.paired && (written.window === true) === (call.window === true));
  }

  /**
   * Brings the entry that a traversal reached to what is shown of it. The browser is there already, so a refused write is only reported as `refusal`.
   * The next write of the main screen in that entry says it; one of the side screen only, or a push that leaves the entry, does not (ADR-0191).
   */
  function correct(location: PlatformLocation, call: HistoryWrite, refusal: 'SettingsWindowHistoryError' | 'ArrivalRewriteError'): unknown {
    try {
      const written = executeHistory(location, call);
      holdWritten(location, call, written);
      return written.state;
    } catch {
      report(refusal);
      const state = withOver(call.state, call.over, false);
      holdStamp(state, call.window, call.paired);
      return state;
    }
  }

  function requestFocus(navigation: AddressEnvironment['pageNavigation'], focus: Focus, followsPane: boolean) {
    switch (focus.kind) {
      case 'advance': navigation.advance(focus.url, followsPane ? undefined : focus.focus); break;
      case 'materialize': navigation.materialize(focus.url); break;
      case 'activate': navigation.activate(focus.url); break;
      case 'redirect': navigation.redirect(focus.url); break;
    }
  }

  function admitWrite(askedRequest: WriteRequest, env: AddressEnvironment): WriteAdmission {
    const { addressState, addressPolicy, location, guard } = env;
    const readUrl = () => readEntry(location).url ?? '';
    /** The writer's screen is still shown. */
    const mayWrite = () => !askedRequest.options.authority || askedRequest.options.authority();
    let sideOnly = isSideOnly(askedRequest.options);
    /** A pending focus request is the first screen's, so a write beside or over it never takes it away. */
    const refused = (cancelFocus = false, report?: 'NavTargetRefused' | 'NavMovedUnderWrite', onSame?: () => void): WriteAdmission => ({ kind: 'refused', cancelFocus: cancelFocus && !sideOnly, report, onSame });
    if (namesShownTab(seen(), askedRequest, env)) return refused();
    if (!mayWrite() || (addressState && !addressState.isCurrent(addressPolicy))) return refused();
    const from = seen();
    let request = askedRequest;
    if (askedRequest.options.resolve) {
      const resolved = askedRequest.options.resolve(from, { registry: env.registry, canOpen: env.canOpen });
      if (!resolved) return refused();
      request = {
        ...askedRequest,
        next: resolved.next,
        options: {
          ...askedRequest.options,
          ...resolved.options,
          kind: askedRequest.options.kind === 'confirmed-leave' ? 'confirmed-leave' : (resolved.options?.kind ?? askedRequest.options.kind),
        },
      };
      sideOnly = isSideOnly(request.options);
    }
    const { options } = request;
    const asks = () => sideOnly ? entry.arrival.url : writeHref(request, options.kind === 'redirect' ? readUrl() : '');
    const raw = asks();
    // The single path-only check for each write (#1875). returnTo uses its own stricter validator.
    if (!isAppPath(raw)) return refused(options.kind !== 'materialize', 'NavTargetRefused');
    if (addressState && !addressState.allowsWrite(addressPolicy, raw)) return refused();
    const asked = prepareWrite(from, request, raw, env);
    if (!asked) return refused();
    const { url, tabChanged, guarded } = asked;
    const rawSides = sidesChange(from.stamp, asked.stamp);
    const sides = rawSides && options.opens ? rawSides.map(item => ({ ...item, opens: true })) : rawSides;
    const loses = (place?: Place) => env.losesWork?.(url, asked.stamp, asked.hidden, place) === true;
    const moved = firstMove(from.stamp, asked.stamp);
    const keepsTabWork = env.keepsTabWork?.(url, asked.stamp);
    const shownUrl = readEntry(location).url;
    const change: AddressChange = { from: sideOnly ? url : shownUrl ?? '', to: url, ...(tabChanged && { tabChanged }), loses, ...(keepsTabWork && { keepsTabWork }), ...(sides && { sides }), ...(moved && { firstMove: moved }) };
    if (isSameWrite(from, request, asked, change.from)) return refused(options.kind !== 'materialize', undefined, options.onSame);
    if (guarded && guard.shouldBlock(change)) return { kind: 'held', change, raw, stamp: asked.stamp, hidden: asked.hidden, sideOnly };

    // The host runs only after a confirmed leave, and can cancel the write (#2061). One that moved history has overtaken it: what was
    // asked for no longer holds, so the write is refused and named rather than fitted to the new entry.
    const before = moves;
    const agreed = env.admitsPick(options.myMenuPick) && (!options.run || options.run({ ...change, from: readUrl() }));
    // Asked first, whatever the host answered: a focus request that waits now belongs to its move.
    if (moves !== before) return refused(false, 'NavMovedUnderWrite');
    if (!agreed) return refused(true);
    // It can also commit another session, Registry or address mode, so what the write means and whether it is allowed are asked again.
    const now = environment ?? env;
    const next = sideOnly ? asks() : raw;
    if (!mayWrite()) return refused();
    const target = options.run ? prepareWrite(seen(), request, next, now) : asked;
    if (!target) return refused();
    if (now.addressState && !now.addressState.allowsWrite(now.addressPolicy, windowHref(target.url, target.window))) return refused();
    const stamping = now.location.readState !== undefined;
    const state = now.location.readState?.();
    // Only the host's `run` can have moved history or committed another location since.
    const departure = options.run ? readEntry(now.location).url : shownUrl;
    const here = readHistoryIdx(state);
    const hereSeg = here === null ? null : readHistorySeg(state);
    // Rebase an unstamped departure in a fresh segment so older positions never match (R2-1).
    const newSegment = stamping && here === null && target.how === 'push'
      ? 's' + Math.random().toString(36).slice(segmentFractionOffset, segmentFractionOffset + segmentSuffixLength)
      : null;
    const left = stepOf({ seg: hereSeg, idx: here, stamp: seenTab(entry.stamp), over: entry.over });
    return {
      kind: 'admitted', target, browser: { url: departure, state, window: entry.window }, here, hereSeg, stamping, newSegment,
      ...(request !== askedRequest && { request }),
      selection: here === null || left === undefined ? undefined : memos.selection(left),
    };
  }

  /** The menu that takes the place of the screen that asks. */
  function destination(change: AddressChange, raw: string, next: TabStamp | undefined, env: AddressEnvironment) {
    if (env.guard.asksSideOnly(change)) {
      const id = env.guard.firstSideBlocker(change);
      // The guard protects the old id, and its question names the menu that comes to its cell.
      const target = id === null ? undefined : next?.side.find(item => cellOf(item.id) === cellOf(id))?.screen;
      return env.registry.menus.find(({ id: menuId }) => menuId === target?.menuId)?.label ?? null;
    }
    return env.menuFor(raw)?.label ?? null;
  }

  /** `startedBy`: whose origins the operation began under; a write records none when that owner was replaced on the way. */
  function perform(plan: Plan, env: AddressEnvironment, startedBy = env.originProofs): boolean {
    const { guard, usageNav, pageNavigation, location } = env;
    switch (plan.kind) {
      case 'none': return false;
      case 'refused':
        if (plan.cancelFocus) pageNavigation.cancel();
        if (plan.report) report(plan.report, 'until-layout');
        plan.onSame?.();
        return false;
      case 'held':
        if (!guard.pending()) {
          const { request } = plan;
          const via = request.options.via !== undefined ? request.options.via : usageNav.current.via;
          const before = moves;
          // The person agreed to a destination, so a move lands wherever the discard left its tab. A screen's own conditions have none.
          const question = guard.request({ change: plan.change, destination: destination(plan.change, plan.raw, plan.stamp, env), via,
            amends: request.options.amends === true && !request.options.focus, isCurrent: env.originProofs.isCurrentGeneration,
            onDropped: request.options.onRefused, onCancelled: request.options.onCancelled, proceed: () => {
            if (request.options.amends && moves !== before) { report('NavMovedUnderWrite'); request.options.onRefused?.(); return; }
            dispatch({ kind: 'write', request: { ...request, options: { ...request.options, kind: 'confirmed-leave', via } } });
          } });
          if (!question) request.options.onRefused?.();
        } else plan.request.options.onRefused?.();
        if (!plan.sideOnly) pageNavigation.cancel();
        return false;
      case 'ready': {
        const call = plan.calls.at(-1);
        if (!call) throw new Error('A write makes at least one history call');
        for (const preliminary of plan.calls.slice(0, -1)) {
          if (preliminary.kind !== 'replace') throw new Error('Only the last history call can push');
          const written = prepareDeparture(location, preliminary);
          const { names } = preliminary;
          if (names !== undefined && readOver(written.state)?.step !== preliminary.over?.step) return false;
          // Accepted preparation still describes the departure if the following push is dropped.
          holdWritten(location, preliminary, written);
          if (names !== undefined && preliminary.over) memos.rename(names, preliminary.over.step);
        }
        const written = executeHistory(location, call, plan.dropped);
        if (!written.accepted) {
          const idx = readHistoryIdx(written.state);
          const seg = readHistorySeg(written.state);
          entry = { ...entry, idx, seg };
          return false;
        }
        holdWritten(location, call, written);
        if (plan.focus) guard.dropRequest(); // changing the accepted address retires a pending request (F3)
        applyMemos(plan.memos, env.originProofs);
        countMove(plan.shows(written));
        const currentGeneration = startedBy === environment?.originProofs && startedBy.isCurrentGeneration();
        accept(plan.nextEntry(written, {
          ...env, currentGeneration, generation: Symbol(),
        }), env, { scroll: plan.scroll, giveUp: plan.giveUp, opened: plan.opened, focus: plan.focus,
          handover: currentGeneration ? plan.handover : undefined });
        plan.onWritten?.();
        return true;
      }
      case 'arrive': {
        if (plan.report) report(plan.report);
        const { addressState } = env;
        const { idx } = plan;
        addressState?.observe();
        const state = location.readState?.();
        const { url, window } = readEntry(location);
        const raw = url ?? '';
        const arrived = readArrival(raw, state, env.hiddenKeysFor(raw));
        const said = readStamp(state);
        const stamp = seenTab(said);
        const from = seen();
        const reached = { idx, seg: idx === null ? null : readHistorySeg(state), stamp, window, over: readOver(state) };
        if (isWindowMove(from, reached)) {
          const call = planWindowMove(from, reached, arrived, state, said);
          if (call) correct(location, call, 'SettingsWindowHistoryError'); else holdStamp(state, window, true);
          countMove('another');
          accept({ entry: { ...entry, idx, seg: reached.seg }, memos: [], move: { kind: 'stamp', by: 'history' } }, env);
          return false;
        }
        // Reached another way, the entry behind may show anything by now: this window closes in place (ADR-0191).
        const { over } = reached;
        let shown = state;
        if (arrived.rewrite || saysBack(state)) {
          shown = correct(location, { kind: 'replace', url: arrived.url, keepFragment: true, state: withTabStamp(withHiddenState(state, arrived.hidden), stamp), window, over },
            window && !arrived.rewrite ? 'SettingsWindowHistoryError' : 'ArrivalRewriteError');
        } else holdStamp(state, window);
        const seg = idx === null ? null : readHistorySeg(shown);
        const step = stepOf({ seg, idx, stamp, over });
        const record = idx === null || step === undefined ? undefined : memos.origin(step, { url: arrived.url, owner: env.originProofs });
        const arrival = planPopArrival(from, { idx, seg, stamp, window, over }, arrived, record, { ...env, generation: Symbol() });
        countMove('another');
        accept(arrival, env, { giveUp: plan.giveUp });
        return false;
      }
      case 'compensate': {
        const { originIndex, destinationIndex, delta, change, raw, restoreHidden, focus, tab } = plan;
        const authority = env.originProofs.isCurrentGeneration;
        const { seg: originSeg } = entry;
        traversal = trackTraversal(traversal, { compensating: originIndex });
        try { location.go?.(-delta); } catch {
          traversal = trackTraversal(traversal, { compensating: undefined });
          report('NavGuardHistoryError');
          return perform({ kind: 'arrive', idx: destinationIndex }, env);
        }
        guard.request({ change, destination: destination(change, raw, tab, env), via: 'history', isCurrent: authority, proceed: () => {
          if (!authority() || entry.idx === null) return;
          // The person agreed to a destination, not to a distance. A discard that moved history can have cut a forward one off.
          if (entry.seg !== originSeg || (entry.idx !== originIndex && destinationIndex > originIndex)) return;
          traversal = trackTraversal(traversal, { replaying: destinationIndex });
          try { location.go?.(destinationIndex - entry.idx); } catch {
            traversal = trackTraversal(traversal, { replaying: undefined });
            report('NavGuardHistoryError');
            // The edit was discarded before replay. Push the destination with its hidden state and accept it as a traversal.
            dispatch({ kind: 'write', request: { next: raw, how: 'push', options: { restoreHidden, focus, tab, kind: 'failed-pop', authority } } });
          }
        } });
        return false;
      }
      case 'undo':
        plan.event.preventDefault();
        traversal = { kind: 'undo' };
        try { location.go?.(-1); } catch { traversal = { kind: 'idle' }; report('AnalysisSelectionUndoHistoryError'); }
        return false;
      case 'close-window':
        traversal = { kind: 'closing' };
        try { location.go?.(-1); } catch {
          traversal = { kind: 'idle' };
          report('SettingsWindowHistoryError');
          return dispatch(closeInPlace(plan.authority));
        }
        return true;
      case 'rewrite':
        if (plan.redirect !== undefined) pageNavigation.redirect(plan.redirect);
        holdWritten(location, plan.call, executeHistory(location, plan.call));
        countMove(plan.shows);
        return false;
    }
  }

  function readPop(env: AddressEnvironment): Plan {
    const { location, guard } = env;
    if (traversal.kind === 'undo' || traversal.kind === 'closing') traversal = { kind: 'idle' };
    const state = location.readState?.();
    const idx = readHistoryIdx(state);
    const seg = idx === null ? null : readHistorySeg(state);
    const position = { idx, seg };
    const hasGo = location.go !== undefined;
    switch (settlePop(entry, position, traversal)) {
      case 'compensated':
        traversal = trackTraversal(traversal, { compensating: undefined });
        return { kind: 'none' };
      case 'replayed':
        traversal = trackTraversal(traversal, { replaying: undefined });
        return { kind: 'arrive', idx, giveUp: true };
      case 'fresh': {
        const from = seen();
        if (isWindowMove(from, position)) return { kind: 'arrive', idx };
        const { url: read, window } = readEntry(location);
        const url = read ?? '';
        const stamp = seenTab(readStamp(state));
        const hiddenKeys = env.hiddenKeysFor(url);
        const arrived = readArrival(url, state, hiddenKeys);
        const browser = { ...position, url, state, hiddenKeys, stamp, window, over: readOver(state), loses: (place?: Place) => env.losesWork?.(arrived.url, stamp, arrived.hidden, place) === true, keepsTabWork: env.keepsTabWork?.(url, stamp) };
        return planPop(from, browser, { blocked: guard.shouldBlock(popChange(from, browser)), hasGo });
      }
    }
  }

  /** The entry behind is not known to show this screen, or cannot be gone back to. What the entry shows keeps its step. */
  const closeInPlace = (authority: () => boolean): Operation => ({ kind: 'write', request: { next: entry.arrival.url, how: 'replace', options: { kind: 'navigate', settings: false, authority } } });

  function decide(operation: Operation, env: AddressEnvironment): Plan {
    switch (operation.kind) {
      case 'write': {
        const admission = admitWrite(operation.request, env);
        return planWrite(seen(), operation.request, admission);
      }
      case 'pop': return readPop(env);
      case 'undo': {
        const { location, guard } = env;
        const { idx, seg } = entry;
        // The person is in the window, not on the screen under it.
        if (entry.window || !location.go || idx === null || traversal.kind !== 'idle' || guard.pending()) return { kind: 'none' };
        const state = location.readState?.();
        const stamp = seenTab(entry.stamp);
        const shown = stepOf({ seg, idx, stamp, over: entry.over });
        const step = shown === undefined ? undefined : memos.selection(shown);
        if (!step || step.url !== readEntry(location).url || readHistoryIdx(state) !== idx || readHistorySeg(state) !== seg || !isAnalysisUndo(operation.event)) {
          return { kind: 'none' };
        }
        const { before } = step;
        const held = memos.stampAt(seg, idx - 1);
        const behind = held && { stamp: seenTab(held.stamp), over: held.over };
        // Whether one Back step gives just this is asked of what the entry behind holds now.
        if (!before || (behind && stepOf({ seg, idx: idx - 1, ...behind }) === before.step && sameTabPlaces(behind.stamp, stamp))) return { kind: 'undo', event: operation.event };
        // It would also take back what happened in the side screen since, so the first screen's part is written as a step of its own.
        operation.event.preventDefault();
        return decide({ kind: 'write', request: { next: before.url, how: 'push', options: {
          kind: 'navigate', restoreHidden: before.hidden, amends: true, undo: { earlier: memos.selection(before.step) }, authority: env.originProofs.isCurrentGeneration,
        } } }, env);
      }
      case 'close-window': {
        if (!entry.window || !operation.authority() || traversal.kind !== 'idle') return { kind: 'none' };
        return entry.paired && env.location.go ? { kind: 'close-window', authority: operation.authority } : decide(closeInPlace(operation.authority), env);
      }
      case 'rewrite-arrival':
      case 'rewrite-legacy':
        if (!isCurrentRewrite(entry, operation)) return { kind: 'none' };
        return planRewrite(seen(), operation, env.location.readState?.());
    }
  }

  function dispatch(operation: Operation) {
    if (!environment) return false;
    const { originProofs } = environment;
    const plan = decide(operation, environment);
    // Deciding a write runs the host's code, which can commit: the plan is made for the environment after it.
    const landed = perform(plan, environment, originProofs);
    if (!landed && plan.kind !== 'held' && operation.kind === 'write') operation.request.options.onRefused?.();
    return landed;
  }

  return {
    get,
    isBoundTo: (proofs: OriginProofs) => environment?.originProofs === proofs && proofs.isCurrentGeneration(),
    preparePolicyRead({ location, addressState, addressPolicy, arrive }: Omit<AddressOptions, 'initialUrl'>) {
      if (decorator === addressState && (!addressState || adoptedPolicy === addressPolicy)) return null;
      const { url: raw, window } = splitWindow((addressState ? addressState.read(addressPolicy) : location.read()) ?? '', addressState !== undefined);
      let read: { base: MainAddressEntry; admitted: MainAddressEntry } | undefined;
      /** The read stands while the arrival it was made for does; whatever else a write changed in the entry is kept. */
      const current = () => {
        if (read?.base.arrival !== entry.arrival) return entry;
        if (read.base !== entry) read = { base: entry, admitted: { ...entry, arrival: read.admitted.arrival } };
        return read.admitted;
      };
      if (decorator !== addressState || raw !== entry.arrival.url) {
        const generation = Symbol();
        read = { base: entry, admitted: { ...entry, window, over: readOver(location.readState?.()), paired: false, arrival: { ...arrive(raw), generation, visitKey: generation } } };
      }
      return {
        getSnapshot: current,
        adopt() {
          entry = current();
          decorator = addressState;
          adoptedPolicy = addressPolicy;
          // React can retain the snapshot reader until its next subscription check.
          read = undefined;
        },
      };
    },
    sideFocus,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    bind(env: AddressEnvironment) {
      if (environment && environment.originProofs !== env.originProofs) {
        memos.invalidate({ owner: environment.originProofs });
      }
      // To another person an entry means another tab, so the two may no longer show the same.
      if (environment && environment.tabOwner?.id !== env.tabOwner?.id) entry = { ...entry, paired: false };
      environment = env;
      keepTab();
      if (env.tabOwner) sideFocus.bind(sidesNow(env.tabOwner, env));
    },
    reportWith(next: (error: unknown) => string) {
      reporter = next;
      for (const error of earlyRefusals.splice(0)) next(error);
    },
    publishVia,
    screenKey,
    shownTab,
    first,
    hasSeveral,
    setSeveral(owner: TabOwner, next: boolean) {
      if (hasSeveral(owner) === next) return;
      several.set(owner.id, next);
      keepTab();
      announce();
    },
    side,
    sides,
    forgetSelection() {
      memos.invalidate('selection');
      if (traversal.kind === 'undo' || traversal.kind === 'closing') traversal = { kind: 'idle' };
    },
    dispatch,
  };
}

type AddressOptions = {
  location: PlatformLocation;
  initialUrl: string;
  registry: AppValue['pub']['registry'];
  addressState: AppValue['internal']['addressState'];
  addressPolicy: AppValue['internal']['addressPolicy'];
  arrive: (raw: string) => ReadArrival;
};

export function useMainAddress({ location, initialUrl, registry, addressState, addressPolicy, arrive }: AddressOptions) {
  const [store] = useState(() => {
    const state = location.readState?.();
    const { url: raw, window } = splitWindow(addressState ? addressState.read(addressPolicy) ?? '' : initialUrl, addressState !== undefined);
    const idx = readHistoryIdx(state);
    const seg = idx === null ? null : readHistorySeg(state);
    const generation = Symbol();
    return createMainAddress({ arrival: { ...arrive(raw), generation, visitKey: generation }, idx, seg, stamp: tabStampWithSuccessors(registry, readTabStamp(state)), window, over: readOver(state), paired: window === true && saysBack(state) }, { addressState, addressPolicy, registry });
  });
  const policyRead = useMemo(() => store.preparePolicyRead({ location, registry, addressState, addressPolicy, arrive }),
    [store, location, registry, addressState, addressPolicy, arrive]);
  // Adopt the policy's read before descendants can write in layout.
  useInsertionEffect(() => { policyRead?.adopt(); }, [policyRead]);
  const input = useMemo(() => ({ get: policyRead?.getSnapshot ?? store.get, subscribe: store.subscribe }), [policyRead, store]);
  return [store, input] as const;
}
