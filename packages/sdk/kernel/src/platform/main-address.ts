import { useInsertionEffect, useMemo, useState } from 'react';
import { scrollMain } from './main-scroll';
import type { MainUsageVia, Pair } from '@ap/contracts';
import { isAppPath, type PlatformLocation } from '../context/location';
import { withHiddenState } from '../context/hiddenState';
import type { AppValue, SavedViewTraversal } from './contexts';
import { createEntryMemos } from './entry-memos';
import {
  isCurrentRewrite, isSameWrite, planPop, planPopArrival, planRewrite, planWrite, popChange, prepareWrite, readArrival, settlePop, trackTraversal, writeHref,
  type Acceptance, type Focus, type HistoryWrite, type MainCommitOptions, type MemoChange, type OriginAddress,
  type OriginProofs, type Plan, type RewriteOperation, type Traversal, type WriteAdmission, type WriteEnvironment, type WriteRequest,
} from './main-address-plan';
import { readHistoryIdx, readHistorySeg } from './navigationGuard';
import type { OriginRecord } from './return-origin';
import { windowTabId } from './tab-id';
import { readTabStamp, withTabStamp, type TabStamp } from './tab-stamp';
import type { HostPlatform } from './types';

export type ShareNotice = { value: NonNullable<HostPlatform['arrivalNotice']>; pathname: string; gen: string };
export type MainTraversal = SavedViewTraversal & { owner: object };
export type ReadArrival = { url: string; hidden: Pair[]; rewrite: boolean };
export type Arrival = ReadArrival & {
  generation: symbol;
  visitKey: symbol;
  origin?: { proofs: OriginProofs; record: OriginRecord };
  traversal?: MainTraversal;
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
  /** The person and deployment of this commit; absent in a host without tabs. */
  tabOwner?: () => TabOwner;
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
};

type Operation = { kind: 'write'; request: WriteRequest } | { kind: 'pop' }
  | { kind: 'undo'; event: KeyboardEvent }
  | RewriteOperation;

function createMainAddress(initial: MainAddressEntry, policy: Pick<AddressOptions, 'addressState' | 'addressPolicy'>) {
  let entry = initial;
  let { addressState: decorator, addressPolicy: adoptedPolicy } = policy;
  const opening = initial.stamp;
  const memos = createEntryMemos();
  let environment: AddressEnvironment | undefined;
  let traversal: Traversal = { kind: 'idle' };
  let reporter: ((error: unknown) => string) | undefined;
  const earlyRefusals: Error[] = [];
  const listeners = new Set<() => void>();
  const get = () => entry;
  /** The tab that entries of `owner` without a stamp of theirs belong to: the one this document opened on. */
  const homeTab = ({ id, userId }: TabOwner) => (opening?.owner === id ? opening.tab : windowTabId(userId));
  /**
   * Whose tab entries count now: the person of the committed session on the live deployment. Nobody while the adapter already reports
   * another session, and nobody in a host without tabs. Ask at each use; never keep the answer.
   */
  const ownerNow = () => (environment?.originProofs.isCurrentGeneration() ? environment.tabOwner?.() : undefined);
  /** What `stamp` means now: the owner's own as it is, anything else their home tab without side screens. */
  const seenTab = (stamp: TabStamp | undefined): TabStamp | undefined => {
    const owner = ownerNow();
    if (!owner) return;
    if (stamp?.owner === owner.id) return stamp;
    return { owner: owner.id, tab: homeTab(owner), side: [] };
  };
  const seen = (): MainAddressEntry => ({ ...entry, stamp: seenTab(entry.stamp) });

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
          if (environment?.originProofs === owner) memos.setOrigin(change.seg, change.idx, change.origin);
          break;
        case 'selection': memos.setSelection(change.seg, change.idx, change.url); break;
      }
    }
  }

  function announce() {
    for (const listener of listeners) listener();
  }

  function publishVia(via: MainUsageVia | null, env: AddressEnvironment | undefined = environment) {
    if (env) env.usageNav.current.via = via;
  }

  function accept(plan: Acceptance, env: AddressEnvironment, { scroll = false } = {}) {
    if (plan.move.kind === 'traversal') {
      requestFocus(env.pageNavigation, plan.move.focus);
      publishVia('history', env);
      env.guard.dropRequest();
    } else if (plan.move.kind === 'stamp') {
      // The history position moved, so a waiting question no longer replays the move it was asked about.
      env.guard.dropRequest();
    } else if (plan.move.via !== undefined) {
      publishVia(plan.move.via, env);
    }
    applyMemos(plan.memos, env.originProofs);
    // The stamp was taken from the browser's entry when that was written or arrived at.
    entry = { ...plan.entry, stamp: entry.stamp, ...(plan.move.kind === 'traversal' && { traversed: plan.entry.arrival.generation }) };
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
    announce();
    if (scroll && plan.move.kind === 'write') scrollMain();
  }

  function holdStamp(state: unknown) {
    entry = { ...entry, stamp: readTabStamp(state) };
  }

  /** Every history call of the main screen. A write leaves in memory the stamp the browser's entry has after it. */
  function executeHistory(location: PlatformLocation, call: HistoryWrite | { kind: 'go'; delta: number }) {
    switch (call.kind) {
      case 'replace': location.replace(call.url, { keepFragment: call.keepFragment, state: call.state }); break;
      case 'push':
        if (call.state !== undefined) location.push(call.url, call.state);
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

  /** The write as it would land now; undefined when it asks for a tab of someone who does not count now. */
  function aim(request: WriteRequest, raw: string, env: AddressEnvironment) {
    const { tab, kind } = request.options;
    const from = seen();
    // A failed Back still has an address to go to, so there a tab that no longer counts only turns into an unstamped entry.
    const stamp = kind === 'failed-pop' ? seenTab(tab) : tab ?? from.stamp;
    if (stamp?.owner !== from.stamp?.owner) return;
    return { from, target: prepareWrite(from, request, raw, env, stamp) };
  }

  function admitWrite(request: WriteRequest, env: AddressEnvironment): WriteAdmission {
    const { addressState, addressPolicy, location, guard } = env;
    const { options, how } = request;
    if (options.authority && !options.authority()) return { kind: 'refused', cancelFocus: false, report: false };
    if (addressState && !addressState.isCurrent(addressPolicy)) return { kind: 'refused', cancelFocus: false, report: false };
    const raw = writeHref(request, options.kind === 'redirect' ? location.read() ?? '' : '');
    // The single path-only check for each write (#1875). returnTo uses its own stricter validator.
    if (!isAppPath(raw)) return { kind: 'refused', cancelFocus: options.kind !== 'materialize', report: true };
    if (addressState && !addressState.allowsWrite(addressPolicy, raw)) return { kind: 'refused', cancelFocus: false, report: false };
    const asked = aim(request, raw, env);
    if (!asked) return { kind: 'refused', cancelFocus: false, report: false };
    const { url, quiet, guarded } = asked.target;
    const change = { from: location.read() ?? '', to: url, ...(quiet === 'tab' && { tabChanged: true }) };
    if (isSameWrite(asked.from, request, asked.target, change.from)) {
      return { kind: 'refused', cancelFocus: options.kind !== 'materialize', report: false };
    }
    if (guarded && guard.shouldBlock(change)) return { kind: 'held', change, raw };

    // The host runs only after a confirmed leave. It can cancel or move the live history (#2061).
    if (!env.admitsPick(options.myMenuPick) || (options.run && !options.run({ ...change, from: location.read() ?? '' }))) {
      return { kind: 'refused', cancelFocus: true, report: false };
    }
    // It can also replace the location: then this write belongs to neither the old nor the new one.
    if (environment?.location !== location || (options.authority && !options.authority())) return { kind: 'refused', cancelFocus: false, report: false };
    if (addressState && !addressState.allowsWrite(addressPolicy, url)) return { kind: 'refused', cancelFocus: false, report: false };
    // The host's code just ran, so what the write means is asked again.
    const target = options.run ? aim(request, raw, env)?.target : asked.target;
    if (!target) return { kind: 'refused', cancelFocus: false, report: false };
    const stamping = location.readState !== undefined;
    const state = location.readState?.();
    const departure = location.read();
    const here = readHistoryIdx(state);
    const hereSeg = here === null ? null : readHistorySeg(state);
    // Rebase an unstamped departure in a fresh segment so older positions never match (R2-1).
    const newSegment = stamping && here === null && how === 'push'
      ? 's' + Math.random().toString(36).slice(segmentFractionOffset, segmentFractionOffset + segmentSuffixLength)
      : null;
    return {
      kind: 'admitted', target, browser: { url: departure, state }, here, hereSeg, stamping, newSegment,
      selectionUrl: here === null ? undefined : memos.selection(hereSeg, here),
    };
  }

  function perform(plan: Plan, env: AddressEnvironment): boolean {
    const { guard, usageNav, pageNavigation, location } = env;
    switch (plan.kind) {
      case 'none': return false;
      case 'refused':
        if (plan.cancelFocus) pageNavigation.cancel();
        if (plan.report) report('NavTargetRefused', 'until-layout');
        return false;
      case 'held':
        if (!guard.pending()) {
          const { request } = plan;
          const via = request.options.via !== undefined ? request.options.via : usageNav.current.via;
          guard.request({ change: plan.change, destination: env.menuFor(plan.raw)?.label ?? null, via, proceed: () => {
            dispatch({ kind: 'write', request: { ...request, next: plan.raw, options: { ...request.options, kind: 'confirmed-leave', via } } });
          } });
        }
        pageNavigation.cancel();
        return false;
      case 'ready': {
        if (plan.focus) {
          guard.dropRequest(); // changing the accepted address retires a pending request (F3)
          requestFocus(pageNavigation, plan.focus);
        }
        applyMemos(plan.memos, env.originProofs);
        for (const call of plan.calls) executeHistory(location, call);
        const written = { url: location.read(), state: location.readState?.() };
        accept(plan.nextEntry(written, {
          ...env, currentGeneration: env.originProofs.isCurrentGeneration(), generation: Symbol(),
        }), env, { scroll: plan.scroll });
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
        const record = idx === null ? undefined : memos.origin(seg, idx, { url: arrived.url, owner: env.originProofs });
        const arrival = planPopArrival(from, { idx, seg, stamp }, arrived, record, { ...env, generation: Symbol() });
        holdStamp(shown);
        accept(arrival, env);
        return false;
      }
      case 'compensate': {
        const { originIndex, destinationIndex, delta, change, raw, restoreHidden, focus, tab } = plan;
        const authority = env.originProofs.isCurrentGeneration;
        traversal = trackTraversal(traversal, { compensating: originIndex });
        try { executeHistory(location, { kind: 'go', delta: -delta }); } catch {
          traversal = trackTraversal(traversal, { compensating: undefined });
          report('NavGuardHistoryError');
          return perform({ kind: 'arrive', idx: destinationIndex }, env);
        }
        guard.request({ change, destination: env.menuFor(raw)?.label ?? null, via: 'history', proceed: () => {
          if (!authority()) return;
          traversal = trackTraversal(traversal, { replaying: destinationIndex });
          try { executeHistory(location, { kind: 'go', delta }); } catch {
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
        return { kind: 'arrive', idx };
      case 'fresh': {
        const url = location.read() ?? '';
        const from = seen();
        const browser = { ...position, url, state, hiddenKeys: env.hiddenKeysFor(url), stamp: seenTab(readTabStamp(state)) };
        return planPop(from, browser, { blocked: guard.shouldBlock(popChange(from, browser)), hasGo });
      }
    }
  }

  function decide(operation: Operation, env: AddressEnvironment): Plan {
    switch (operation.kind) {
      case 'write': {
        const { request } = operation;
        const admission = admitWrite(request, env);
        return planWrite(seen(), request, admission);
      }
      case 'pop': return readPop(env);
      case 'undo': {
        const { location, guard } = env;
        const { idx, seg } = entry;
        if (!location.go || idx === null || traversal.kind !== 'idle' || guard.pending()) return { kind: 'none' };
        const state = location.readState?.();
        if (memos.selection(seg, idx) !== location.read() || readHistoryIdx(state) !== idx || readHistorySeg(state) !== seg || !isAnalysisUndo(operation.event)) {
          return { kind: 'none' };
        }
        return { kind: 'undo', event: operation.event };
      }
      case 'rewrite-arrival':
      case 'rewrite-legacy':
        if (!isCurrentRewrite(entry, operation)) return { kind: 'none' };
        return planRewrite(seen(), operation, env.location.readState?.());
    }
  }

  function dispatch(operation: Operation) {
    const env = environment;
    return env ? perform(decide(operation, env), env) : false;
  }

  return {
    get,
    preparePolicyRead({ location, addressState, addressPolicy, arrive }: Omit<AddressOptions, 'initialUrl'>) {
      if (decorator === addressState && (!addressState || adoptedPolicy === addressPolicy)) return null;
      const raw = (addressState ? addressState.read(addressPolicy) : location.read()) ?? '';
      let read: { base: MainAddressEntry; admitted: MainAddressEntry } | undefined;
      if (decorator !== addressState || raw !== entry.arrival.url) {
        const generation = Symbol();
        read = { base: entry, admitted: { ...entry, arrival: { ...arrive(raw), generation, visitKey: generation } } };
      }
      return {
        getSnapshot: () => read?.base === entry ? read.admitted : entry,
        adopt() {
          if (read?.base === entry) entry = read.admitted;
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
    },
    reportWith(next: (error: unknown) => string) {
      reporter = next;
      for (const error of earlyRefusals.splice(0)) next(error);
    },
    publishVia,
    /** What keys the screen drawn for `owner`: the tab id of an entry of theirs, empty on their home tab and for any other entry. */
    screenKey: (owner: TabOwner) => (entry.stamp?.owner === owner.id && entry.stamp.tab !== homeTab(owner) ? entry.stamp.tab : ''),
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
