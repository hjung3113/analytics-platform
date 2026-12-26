import { useInsertionEffect, useMemo, useState } from 'react';
import { scrollMain } from './main-scroll';
import type { MainUsageVia, Pair } from '@ap/contracts';
import { isAppPath, type PlatformLocation } from '../context/location';
import { withHiddenState } from '../context/hiddenState';
import type { AppValue, SavedViewTraversal } from './contexts';
import { createEntryMemos } from './entry-memos';
import {
  isCurrentRewrite, isSameWrite, namesShownTab, planPop, planPopArrival, planRewrite, planWrite, popChange, prepareWrite, readArrival, settlePop, trackTraversal, writeHref,
  type Acceptance, type Focus, type HistoryWrite, type MainCommitOptions, type MemoChange, type OriginAddress,
  type OriginProofs, type Plan, type RewriteOperation, type Shows, type Traversal, type WriteAdmission, type WriteEnvironment, type WriteRequest,
} from './main-address-plan';
import { readHistoryIdx, readHistorySeg, type AddressChange } from './navigationGuard';
import type { OriginRecord } from './return-origin';
import { hasSeveralTabs, keepWindowTab, openingTab } from './tab-id';
import type { PaneScreen } from './PaneProviders';
import { besideChange, besideOf, readTabStamp, sameSide, stepOf, withTabStamp, type TabStamp } from './tab-stamp';
import type { HostPlatform } from './types';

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
  shareNotice?: ShareNotice;
};
/** `stamp`: what the browser's entry itself says about its tab, whoever its owner is; `seen` decides what it means now (ADR-0190). */
export type MainAddressEntry = { arrival: Arrival; idx: number | null; seg: string | null; traversed?: symbol; stamp?: TabStamp };

const editableTarget = 'input, textarea, select, [role="textbox"], [role="combobox"]';
const openOverlay = 'dialog[open], [role="dialog"]:not([aria-modal="false"]):not([data-state="closed"]), [role="menu"][data-state="open"], [role="listbox"][data-state="open"]';
// `data-floating-window` marks a shown floating frame (window or fill), title bar included. The frame's mode attribute name is a
// lazy-chunk marker (tooling/scripts/check-lazy-chunks.mjs), so this start-up module must not spell it.
const boardOrWindow = '[data-pane-id], [data-board-host], [data-floating-window]';
const segmentSuffixLength = 8;
const segmentFractionOffset = '0.'.length;

function isAnalysisUndo(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey
    || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return false;
  const focused = document.activeElement;
  if ((event.target instanceof Element && event.target.closest(boardOrWindow)) || focused?.closest(boardOrWindow)) return false;
  if (focused instanceof HTMLElement && (focused.isContentEditable || focused.closest(`${editableTarget}, [role="dialog"], dialog[open]`))) return false;
  return !Array.from(document.querySelectorAll(openOverlay)).some(node => !node.closest('[hidden], [aria-hidden="true"]'));
}

/** One person on one deployment; `id` is their `historyOwner`. */
export type TabOwner = { id: string; userId: string };

type AddressEnvironment = WriteEnvironment & {
  /** The person of this commit; absent in a host without tabs. */
  tabOwner?: TabOwner;
  location: PlatformLocation;
  registry: AppValue['pub']['registry'];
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
  losesWork?: (url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[]) => boolean;
  /** Whether the destination keeps tab work (`'all'` for the board, `'main'` for an unread short address of the same menu). */
  keepsTabWork?: (url: string, stamp: TabStamp | undefined) => 'all' | 'main' | undefined;
  /** Marks kept work that an agreed move would end as given up before the move runs. */
  giveUpWork?: (url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[]) => void;
};

type Operation = { kind: 'write'; request: WriteRequest } | { kind: 'pop' }
  | { kind: 'undo'; event: KeyboardEvent }
  | RewriteOperation;

function createMainAddress(initial: MainAddressEntry, policy: Pick<AddressOptions, 'addressState' | 'addressPolicy'>) {
  let entry = initial;
  let { addressState: decorator, addressPolicy: adoptedPolicy } = policy;
  const opening = initial.stamp;
  const memos = createEntryMemos();
  if (initial.idx !== null) memos.holdStamp(initial.seg, initial.idx, initial.stamp);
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
  /** The screen drawn beside the first one for `owner`; another person's entry has none. */
  const side = (owner: TabOwner): PaneScreen | null => (entry.stamp?.owner === owner.id ? besideOf(entry.stamp) : null);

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

  function announce() {
    for (const listener of listeners) listener();
  }

  function publishVia(via: MainUsageVia | null, env: AddressEnvironment | undefined = environment) {
    if (env) env.usageNav.current.via = via;
  }

  function accept(plan: Acceptance, env: AddressEnvironment, { scroll = false, giveUp = false } = {}) {
    if (plan.move.kind === 'traversal') {
      requestFocus(env.pageNavigation, plan.move.focus);
      publishVia('history', env);
      env.guard.dropRequest();
    } else if (plan.move.kind === 'stamp') {
      // What the person was asked about is no longer what a waiting question would leave.
      env.guard.dropRequest();
    } else if (plan.move.via !== undefined) {
      publishVia(plan.move.via, env);
    }
    applyMemos(plan.memos, env.originProofs);
    // The stamp was taken from the browser's entry when that was written or arrived at.
    entry = { ...plan.entry, stamp: entry.stamp, ...(plan.move.kind === 'traversal' && { traversed: plan.entry.arrival.generation }) };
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
    announce();
    if (scroll && plan.move.kind === 'write') scrollMain();
  }

  function holdStamp(state: unknown) {
    const stamp = readTabStamp(state);
    const held = entry.stamp;
    // History gives a new copy of an unchanged list at each write; one value keeps the side screen's readers from redrawing.
    entry = { ...entry, stamp: stamp && held && sameSide(stamp.side, held.side) ? { ...stamp, side: held.side } : stamp };
    const idx = readHistoryIdx(state);
    if (idx !== null) memos.holdStamp(readHistorySeg(state), idx, entry.stamp);
  }

  /** Every history call of the main screen. A write leaves in memory the stamp the browser's entry has after it. */
  function executeHistory(location: PlatformLocation, call: HistoryWrite | { kind: 'go'; delta: number }) {
    switch (call.kind) {
      case 'replace': location.replace(call.url, { keepFragment: call.keepFragment, state: call.state }); break;
      case 'push':
        if (call.keepFragment) location.push(call.url, call.state, { keepFragment: true });
        else if (call.state !== undefined) location.push(call.url, call.state);
        else location.push(call.url);
        break;
      case 'go': location.go?.(call.delta); return;
    }
    holdStamp(location.readState ? location.readState() : call.state);
  }

  function requestFocus(navigation: AddressEnvironment['pageNavigation'], focus: Focus) {
    switch (focus.kind) {
      case 'advance': navigation.advance(focus.url, focus.focus); break;
      case 'materialize': navigation.materialize(focus.url); break;
      case 'activate': navigation.activate(focus.url); break;
      case 'redirect': navigation.redirect(focus.url); break;
    }
  }

  function admitWrite(request: WriteRequest, env: AddressEnvironment): WriteAdmission {
    const { addressState, addressPolicy, location, guard } = env;
    const { options, how } = request;
    const sideOnly = options.side !== undefined;
    /** A pending focus request is the first screen's, so a side write never takes it away. */
    const refused = (cancelFocus = false, report?: 'NavTargetRefused' | 'NavMovedUnderWrite'): WriteAdmission => ({ kind: 'refused', cancelFocus: cancelFocus && !sideOnly, report });
    /** The writer's screen is still shown. */
    const mayWrite = () => !options.authority || options.authority();
    const asks = () => sideOnly ? entry.arrival.url : writeHref(request, options.kind === 'redirect' ? location.read() ?? '' : '');
    const raw = asks();
    if (namesShownTab(seen(), request, env)) return refused();
    if (!mayWrite() || (addressState && !addressState.isCurrent(addressPolicy))) return refused();
    // The single path-only check for each write (#1875). returnTo uses its own stricter validator.
    if (!isAppPath(raw)) return refused(options.kind !== 'materialize', 'NavTargetRefused');
    if (addressState && !addressState.allowsWrite(addressPolicy, raw)) return refused();
    const from = seen();
    const asked = prepareWrite(from, request, raw, env);
    const { url, tabChanged, guarded } = asked;
    const beside = besideChange(from.stamp, asked.stamp);
    const loses = env.losesWork?.(url, asked.stamp, asked.hidden) === true;
    const keepsTabWork = env.keepsTabWork?.(url, asked.stamp);
    const change: AddressChange = { from: sideOnly ? url : location.read() ?? '', to: url, ...(tabChanged && { tabChanged }), ...(loses && { loses: true }), ...(keepsTabWork && { keepsTabWork }), side: beside && options.opens ? { ...beside, opens: true } : beside };
    if (isSameWrite(from, request, asked, change.from)) return refused(options.kind !== 'materialize');
    if (guarded && guard.shouldBlock(change)) return { kind: 'held', change, raw, stamp: asked.stamp, hidden: asked.hidden };

    // The host runs only after a confirmed leave, and can cancel the write (#2061). One that moved history has overtaken it: what was
    // asked for no longer holds, so the write is refused and named rather than fitted to the new entry.
    const before = moves;
    const agreed = env.admitsPick(options.myMenuPick) && (!options.run || options.run({ ...change, from: location.read() ?? '' }));
    // Asked first, whatever the host answered: a focus request that waits now belongs to its move.
    if (moves !== before) return refused(false, 'NavMovedUnderWrite');
    if (!agreed) return refused(true);
    // It can also commit another session, Registry or address mode, so what the write means and whether it is allowed are asked again.
    const now = environment ?? env;
    const next = sideOnly ? asks() : raw;
    if (!mayWrite()) return refused();
    const target = options.run ? prepareWrite(seen(), request, next, now) : asked;
    if (now.addressState && !now.addressState.allowsWrite(now.addressPolicy, target.url)) return refused();
    const stamping = now.location.readState !== undefined;
    const state = now.location.readState?.();
    const departure = now.location.read();
    const here = readHistoryIdx(state);
    const hereSeg = here === null ? null : readHistorySeg(state);
    // Rebase an unstamped departure in a fresh segment so older positions never match (R2-1).
    const newSegment = stamping && here === null && how === 'push'
      ? 's' + Math.random().toString(36).slice(segmentFractionOffset, segmentFractionOffset + segmentSuffixLength)
      : null;
    const left = stepOf({ seg: hereSeg, idx: here, stamp: seenTab(entry.stamp) });
    return {
      kind: 'admitted', target, browser: { url: departure, state }, here, hereSeg, stamping, newSegment,
      selection: here === null || left === undefined ? undefined : memos.selection(left),
    };
  }

  /** The menu that takes the place of the screen that asks. */
  function destination(change: AddressChange, raw: string, env: AddressEnvironment) {
    const menu = env.guard.asksSideOnly(change) ? env.registry.menus.find(({ id }) => id === change.side?.to?.menuId) : env.menuFor(raw);
    return menu?.label ?? null;
  }

  /** `startedBy`: whose origins the operation began under; a write records none when that owner was replaced on the way. */
  function perform(plan: Plan, env: AddressEnvironment, startedBy = env.originProofs): boolean {
    const { guard, usageNav, pageNavigation, location } = env;
    switch (plan.kind) {
      case 'none': return false;
      case 'refused':
        if (plan.cancelFocus) pageNavigation.cancel();
        if (plan.report) report(plan.report, 'until-layout');
        return false;
      case 'held':
        if (!guard.pending()) {
          const { request } = plan;
          const via = request.options.via !== undefined ? request.options.via : usageNav.current.via;
          const before = moves;
          // The person agreed to a destination, so a move lands wherever the discard left its tab. A screen's own conditions have none.
          guard.request({ change: plan.change, destination: destination(plan.change, plan.raw, env), via, isCurrent: env.originProofs.isCurrentGeneration, proceed: () => {
            if (request.options.amends && moves !== before) { report('NavMovedUnderWrite'); return; }
            dispatch({ kind: 'write', request: { ...request, options: { ...request.options, kind: 'confirmed-leave', via } } });
          } });
        }
        if (plan.request.options.side === undefined) pageNavigation.cancel();
        return false;
      case 'ready': {
        if (plan.focus) {
          guard.dropRequest(); // changing the accepted address retires a pending request (F3)
          requestFocus(pageNavigation, plan.focus);
        }
        applyMemos(plan.memos, env.originProofs);
        for (const call of plan.calls) executeHistory(location, call);
        const written = { url: location.read(), state: location.readState?.() };
        countMove(plan.shows(written));
        accept(plan.nextEntry(written, {
          ...env, currentGeneration: startedBy === env.originProofs && startedBy.isCurrentGeneration(), generation: Symbol(),
        }), env, { scroll: plan.scroll, giveUp: plan.giveUp });
        plan.onWritten?.();
        return true;
      }
      case 'arrive': {
        if (plan.report) report(plan.report);
        const { addressState } = env;
        const { idx } = plan;
        addressState?.observe();
        const raw = location.read() ?? '';
        const state = location.readState?.();
        const arrived = readArrival(raw, state, env.hiddenKeysFor(raw));
        const stamp = seenTab(readTabStamp(state));
        const from = seen();
        if (arrived.rewrite) executeHistory(location, { kind: 'replace', url: arrived.url, keepFragment: true, state: withTabStamp(withHiddenState(state, arrived.hidden), stamp) });
        const shown = location.readState?.();
        const seg = idx === null ? null : readHistorySeg(shown);
        const step = stepOf({ seg, idx, stamp });
        const record = idx === null || step === undefined ? undefined : memos.origin(step, { url: arrived.url, owner: env.originProofs });
        const arrival = planPopArrival(from, { idx, seg, stamp }, arrived, record, { ...env, generation: Symbol() });
        holdStamp(shown);
        countMove('another');
        accept(arrival, env, { giveUp: plan.giveUp });
        return false;
      }
      case 'compensate': {
        const { originIndex, destinationIndex, delta, change, raw, restoreHidden, focus, tab } = plan;
        const authority = env.originProofs.isCurrentGeneration;
        const { seg: originSeg } = entry;
        traversal = trackTraversal(traversal, { compensating: originIndex });
        try { executeHistory(location, { kind: 'go', delta: -delta }); } catch {
          traversal = trackTraversal(traversal, { compensating: undefined });
          report('NavGuardHistoryError');
          return perform({ kind: 'arrive', idx: destinationIndex }, env);
        }
        guard.request({ change, destination: destination(change, raw, env), via: 'history', isCurrent: authority, proceed: () => {
          if (!authority() || entry.idx === null) return;
          // The person agreed to a destination, not to a distance. A discard that moved history can have cut a forward one off.
          if (entry.seg !== originSeg || (entry.idx !== originIndex && destinationIndex > originIndex)) return;
          traversal = trackTraversal(traversal, { replaying: destinationIndex });
          try { executeHistory(location, { kind: 'go', delta: destinationIndex - entry.idx }); } catch {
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
        try { executeHistory(location, { kind: 'go', delta: -1 }); } catch { traversal = { kind: 'idle' }; report('AnalysisSelectionUndoHistoryError'); }
        return false;
      case 'rewrite':
        if (plan.redirect !== undefined) pageNavigation.redirect(plan.redirect);
        executeHistory(location, plan.call);
        countMove(plan.shows);
        return false;
    }
  }

  function readPop(env: AddressEnvironment): Plan {
    const { location, guard } = env;
    if (traversal.kind === 'undo') traversal = { kind: 'idle' };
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
        const url = location.read() ?? '';
        const from = seen();
        const stamp = seenTab(readTabStamp(state));
        const arrived = readArrival(url, state, env.hiddenKeysFor(url));
        const browser = { ...position, url, state, hiddenKeys: env.hiddenKeysFor(url), stamp, loses: env.losesWork?.(arrived.url, stamp, arrived.hidden) === true, keepsTabWork: env.keepsTabWork?.(url, stamp) };
        return planPop(from, browser, { blocked: guard.shouldBlock(popChange(from, browser)), hasGo });
      }
    }
  }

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
        if (!location.go || idx === null || traversal.kind !== 'idle' || guard.pending()) return { kind: 'none' };
        const state = location.readState?.();
        const stamp = seenTab(entry.stamp);
        const shown = stepOf({ seg, idx, stamp });
        const step = shown === undefined ? undefined : memos.selection(shown);
        if (!step || step.url !== location.read() || readHistoryIdx(state) !== idx || readHistorySeg(state) !== seg || !isAnalysisUndo(operation.event)) {
          return { kind: 'none' };
        }
        const { before } = step;
        const held = memos.stampAt(seg, idx - 1);
        const behind = held && seenTab(held.stamp);
        // Whether one Back step gives just this is asked of what the entry behind holds now.
        if (!before || (behind && stepOf({ seg, idx: idx - 1, stamp: behind }) === before.step && sameSide(behind.side, stamp?.side ?? []))) return { kind: 'undo', event: operation.event };
        // It would also take back what happened in the side screen since, so the first screen's part is written as a step of its own.
        operation.event.preventDefault();
        return decide({ kind: 'write', request: { next: before.url, how: 'push', options: {
          kind: 'navigate', restoreHidden: before.hidden, amends: true, undo: { earlier: memos.selection(before.step) }, authority: env.originProofs.isCurrentGeneration,
        } } }, env);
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
    return perform(plan, environment, originProofs);
  }

  return {
    get,
    preparePolicyRead({ location, addressState, addressPolicy, arrive }: Omit<AddressOptions, 'initialUrl'>) {
      if (decorator === addressState && (!addressState || adoptedPolicy === addressPolicy)) return null;
      const raw = (addressState ? addressState.read(addressPolicy) : location.read()) ?? '';
      let read: { base: MainAddressEntry; admitted: MainAddressEntry } | undefined;
      /** The read stands while the arrival it was made for does; whatever else a write changed in the entry is kept. */
      const current = () => {
        if (read?.base.arrival !== entry.arrival) return entry;
        if (read.base !== entry) read = { base: entry, admitted: { ...entry, arrival: read.admitted.arrival } };
        return read.admitted;
      };
      if (decorator !== addressState || raw !== entry.arrival.url) {
        const generation = Symbol();
        read = { base: entry, admitted: { ...entry, arrival: { ...arrive(raw), generation, visitKey: generation } } };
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
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    bind(env: AddressEnvironment) {
      if (environment && environment.originProofs !== env.originProofs) {
        memos.invalidate({ owner: environment.originProofs });
      }
      environment = env;
      keepTab();
    },
    reportWith(next: (error: unknown) => string) {
      reporter = next;
      for (const error of earlyRefusals.splice(0)) next(error);
    },
    publishVia,
    screenKey,
    shownTab,
    hasSeveral,
    setSeveral(owner: TabOwner, next: boolean) {
      if (hasSeveral(owner) === next) return;
      several.set(owner.id, next);
      keepTab();
      announce();
    },
    side,
    forgetSelection() {
      memos.invalidate('selection');
      if (traversal.kind === 'undo') traversal = { kind: 'idle' };
    },
    dispatch,
  };
}

type AddressOptions = {
  location: PlatformLocation;
  initialUrl: string;
  addressState: AppValue['internal']['addressState'];
  addressPolicy: AppValue['internal']['addressPolicy'];
  arrive: (raw: string) => ReadArrival;
};

export function useMainAddress({ location, initialUrl, addressState, addressPolicy, arrive }: AddressOptions) {
  const [store] = useState(() => {
    const raw = addressState ? addressState.read(addressPolicy) ?? '' : initialUrl;
    const state = location.readState?.();
    const idx = readHistoryIdx(state);
    const seg = idx === null ? null : readHistorySeg(state);
    const generation = Symbol();
    return createMainAddress({ arrival: { ...arrive(raw), generation, visitKey: generation }, idx, seg, stamp: readTabStamp(state) }, { addressState, addressPolicy });
  });
  const policyRead = useMemo(() => store.preparePolicyRead({ location, addressState, addressPolicy, arrive }),
    [store, location, addressState, addressPolicy, arrive]);
  // Adopt the policy's read before descendants can write in layout.
  useInsertionEffect(() => { policyRead?.adopt(); }, [policyRead]);
  const input = useMemo(() => ({ get: policyRead?.getSnapshot ?? store.get, subscribe: store.subscribe }), [policyRead, store]);
  return [store, input] as const;
}
