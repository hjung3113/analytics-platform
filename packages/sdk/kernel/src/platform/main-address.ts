import { useCallback, useInsertionEffect, useState, useSyncExternalStore } from 'react';
import type { Pair } from '@ap/contracts';
import { isAppPath, type PlatformLocation } from '../context/location';
import { withHiddenState } from '../context/hiddenState';
import type { AppValue, SavedViewTraversal } from './contexts';
import {
  planHistory, planPop, planPopArrival, planWrite, planWritten, popFocus, prepareWrite, readArrival, trackTraversal, writeHref,
  type Acceptance, type Focus, type HistoryWrite, type MainCommitOptions, type MemoChange, type OriginAddress,
  type OriginHistory, type Traversal, type WriteEnvironment, type WriteRequest,
} from './main-address-plan';
import { readHistoryIdx, readHistorySeg } from './navigationGuard';
import { originPosition, type createOriginHistory, type OriginRecord } from './return-origin';
import type { HostPlatform } from './types';

export type ShareNotice = { value: NonNullable<HostPlatform['arrivalNotice']>; pathname: string; gen: string };
export type MainTraversal = SavedViewTraversal & { owner: object };
export type ReadArrival = { url: string; hidden: Pair[]; rewrite: boolean };
export type Arrival = ReadArrival & {
  generation: symbol;
  origin?: { history: ReturnType<typeof createOriginHistory>; record: OriginRecord };
  traversal?: MainTraversal;
  shareNotice?: ShareNotice;
};
export type MainAddressEntry = { arrival: Arrival; idx: number | null; seg: string | null };

export type EntryMemo = { index: number; origin?: Arrival['origin']; originUrl?: string; selectionUrl?: string };
export type Invalidation = 'boundary' | 'scope' | 'session' | 'selection';

function createEntryMemos() {
  const entries = new Map<string, EntryMemo>();
  let owner: ReturnType<typeof createOriginHistory> | undefined;
  function update(key: string, memo: EntryMemo) {
    if (memo.origin === undefined && memo.selectionUrl === undefined) entries.delete(key);
    else entries.set(key, memo);
  }
  const ledger = {
    bind(nextOwner: typeof owner) {
      if (owner !== undefined && owner !== nextOwner) ledger.invalidate('session');
      owner = nextOwner;
    },
    read: (seg: string | null, idx: number) => entries.get(originPosition(seg, idx)),
    patch(seg: string | null, idx: number, fields: Partial<Omit<EntryMemo, 'index'>>) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), ...fields });
    },
    invalidate(reason: Invalidation, after?: number) {
      switch (reason) {
        case 'boundary':
        case 'session':
          entries.clear();
          break;
        case 'scope':
          for (const [key, memo] of entries) update(key, { ...memo, origin: undefined, originUrl: undefined });
          break;
        case 'selection':
          for (const [key, memo] of entries) {
            if (after === undefined || memo.index > after) update(key, { ...memo, selectionUrl: undefined });
          }
          break;
      }
    },
    pruneForwardOrigin(index: number) {
      // A rejected push leaves the browser's forward entries and their origin proof reachable.
      for (const [key, memo] of entries) {
        if (memo.index >= index) update(key, { ...memo, origin: undefined, originUrl: undefined });
      }
    },
  };
  return ledger;
}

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

type AddressEnvironment = WriteEnvironment & {
  location: PlatformLocation;
  registry: AppValue['pub']['registry'];
  addressState: AppValue['internal']['addressState'];
  addressPolicy: AppValue['internal']['addressPolicy'];
  pageNavigation: AppValue['internal']['mainNavigation'];
  guard: AppValue['internal']['guard'];
  usageNav: AppValue['internal']['usageNav'];
  originHistory: OriginHistory;
  gen: string;
  traversalFrom: (href: string, from: OriginAddress) => MainTraversal;
  admitsPick: (pick: MainCommitOptions['myMenuPick']) => boolean;
  settlePick: (pick: MainCommitOptions['myMenuPick'], keeps: boolean) => void;
  dropPick: () => void;
};

type Operation = { kind: 'write'; request: WriteRequest } | { kind: 'pop' }
  | { kind: 'undo'; event: KeyboardEvent }
  | { kind: 'rewrite-arrival' | 'rewrite-legacy'; arrival: Arrival };

function createMainAddress(initial: MainAddressEntry, memos = createEntryMemos()) {
  let entry = initial;
  let environment: AddressEnvironment | undefined;
  let traversal: Traversal = { kind: 'idle' };
  let reporter: ((error: unknown) => string) | undefined;
  const earlyRefusals: Error[] = [];
  const listeners = new Set<() => void>();
  const get = () => entry;

  function report(name: string, defer?: 'until-layout') {
    const error = new Error(name);
    error.name = name;
    if (reporter) reporter(error);
    else if (defer === 'until-layout') earlyRefusals.push(error);
  }

  function applyMemos(changes: MemoChange[]) {
    for (const change of changes) {
      switch (change.kind) {
        case 'invalidate': memos.invalidate(change.reason, change.after); break;
        case 'prune-forward-origin': memos.pruneForwardOrigin(change.index); break;
        case 'patch': memos.patch(change.seg, change.idx, change.fields); break;
      }
    }
  }

  function accept(plan: Acceptance, env: AddressEnvironment) {
    applyMemos(plan.memos);
    entry = plan.entry;
    switch (plan.visit.kind) {
      case 'pop':
        env.dropPick();
        env.guard.traversed();
        break;
      case 'write':
        env.settlePick(plan.visit.pick, plan.visit.keepsPick);
        break;
      case 'failed-pop':
        env.settlePick(undefined, false);
        break;
    }
    for (const listener of listeners) listener();
  }

  function historyWrite(location: PlatformLocation, call: HistoryWrite) {
    if (call.kind === 'replace') location.replace(call.url, { keepFragment: call.keepFragment, state: call.state });
    else if (call.state !== undefined) location.push(call.url, call.state);
    else location.push(call.url);
  }

  function requestFocus(navigation: AddressEnvironment['pageNavigation'], focus: Focus) {
    switch (focus.kind) {
      case 'advance': navigation.advance(focus.url, focus.focus); break;
      case 'materialize': navigation.materialize(focus.url); break;
      case 'redirect': navigation.redirect(focus.url); break;
    }
  }

  function write(request: WriteRequest, env: AddressEnvironment) {
    const { addressState, addressPolicy, location, pageNavigation, guard, usageNav } = env;
    const { options, how } = request;
    if (addressState && !addressState.isCurrent(addressPolicy)) return false;
    const raw = writeHref(request, options.kind === 'redirect' ? location.read() ?? '' : '');
    // The single path-only check for each write (#1875). returnTo uses its own stricter validator.
    if (!isAppPath(raw)) {
      if (options.kind !== 'materialize') pageNavigation.cancel();
      report('NavTargetRefused', 'until-layout');
      return false;
    }
    if (addressState && !addressState.allowsWrite(addressPolicy, raw)) return false;
    const prepared = prepareWrite(entry, request, raw, env);
    const change = { from: location.read() ?? '', to: prepared.url };
    const plan = planWrite(entry, request, { target: prepared, change, blocked: prepared.guarded && guard.shouldBlock(change) });
    if (plan.kind === 'refused') {
      if (options.kind !== 'materialize') pageNavigation.cancel();
      return false;
    }

    if (plan.kind === 'held') {
      if (!guard.pending()) {
        const { via } = usageNav.current;
        guard.request({ change: plan.change, destination: env.menuFor(raw)?.label ?? null, via, proceed: () => {
          usageNav.current.via = via;
          perform({ kind: 'write', request: { ...request, next: raw, options: { ...options, kind: 'confirmed-leave' } } });
        } });
      }
      pageNavigation.cancel();
      return false;
    }

    const { target } = plan;
    // The host runs only after a confirmed leave. It can cancel or move the live history (#2061).
    if (!env.admitsPick(options.myMenuPick) || (options.run && !options.run({ ...change, from: location.read() ?? '' }))) {
      pageNavigation.cancel();
      return false;
    }
    if (addressState && !addressState.allowsWrite(addressPolicy, target.url)) return false;
    guard.dropRequest(); // changing the accepted address retires a pending request (F3)
    requestFocus(pageNavigation, target.focus);
    const stamping = location.readState !== undefined;
    const state = location.readState?.();
    const departure = location.read();
    const here = readHistoryIdx(state);
    const hereSeg = here === null ? null : readHistorySeg(state);
    // Rebase an unstamped departure in a fresh segment so older positions never match (R2-1).
    const newSegment = stamping && here === null && how === 'push'
      ? 's' + Math.random().toString(36).slice(segmentFractionOffset, segmentFractionOffset + segmentSuffixLength)
      : null;
    const before = entry;
    const history = planHistory(before, request, target, { url: departure, state },
      { stamping, newSegment, selectionUrl: here === null ? undefined : memos.read(hereSeg, here)?.selectionUrl });
    applyMemos(history.memos);
    for (const call of history.calls) historyWrite(location, call);
    const written = { url: location.read(), state: location.readState?.() };
    accept(planWritten(before, request, target, history, departure ?? '', written, {
      ...env, stamping, currentGeneration: env.originHistory.isCurrentGeneration(), generation: Symbol(),
    }), env);
    if (how === 'push') document.getElementById('platform-main')?.scrollTo({ top: 0 });
    if (options.kind === 'failed-pop') guard.traversed();
    return true;
  }

  function arrivePop(idx: number | null, env: AddressEnvironment) {
    const { addressState, location, guard, usageNav, pageNavigation } = env;
    addressState?.observe();
    const raw = location.read() ?? '';
    const state = location.readState?.();
    const arrived = readArrival(raw, state, env.hiddenKeysFor(raw));
    if (arrived.rewrite) historyWrite(location, { kind: 'replace', url: arrived.url, keepFragment: true, state: withHiddenState(state, arrived.hidden) });
    pageNavigation.advance(arrived.url, popFocus(entry.arrival.url, arrived.url));
    usageNav.current.via = 'history';
    const seg = idx === null ? null : readHistorySeg(location.readState?.());
    const memo = idx === null ? undefined : memos.read(seg, idx);
    const plan = planPopArrival(entry, { idx, seg }, arrived, memo, { ...env, generation: Symbol() });
    guard.dropRequest();
    accept(plan, env);
  }

  function pop(env: AddressEnvironment) {
    const { location, guard } = env;
    if (traversal.kind === 'undo') traversal = { kind: 'idle' };
    const state = location.readState?.();
    const idx = readHistoryIdx(state);
    const seg = idx === null ? null : readHistorySeg(state);
    const position = { idx, seg };
    const hasGo = location.go !== undefined;
    const tracked = planPop(entry, position, { traversal, hasGo, blocked: false });
    if (tracked.kind === 'compensated') {
      traversal = trackTraversal(traversal, { compensating: undefined });
      return;
    }
    if (tracked.kind === 'replayed') {
      traversal = trackTraversal(traversal, { replaying: undefined });
      arrivePop(idx, env);
      return;
    }

    const raw = location.read() ?? '';
    const keys = env.hiddenKeysFor(raw);
    const change = { from: entry.arrival.url, to: raw, hiddenKeys: keys };
    const plan = planPop(entry, position, { traversal, hasGo, blocked: guard.shouldBlock(change) });
    if (plan.kind === 'compensate') {
      const { originIndex, destinationIndex, delta } = plan;
      // Destination state must be captured before traversing away (R2-2).
      const restoreHidden = readArrival(raw, state, keys).hidden;
      const focus = popFocus(change.from, change.to);
      traversal = trackTraversal(traversal, { compensating: originIndex });
      try { location.go?.(-delta); } catch {
        traversal = trackTraversal(traversal, { compensating: undefined });
        report('NavGuardHistoryError');
        arrivePop(idx, env);
        return;
      }
      guard.request({ change, destination: env.menuFor(raw)?.label ?? null, via: 'history', proceed: () => {
        traversal = trackTraversal(traversal, { replaying: destinationIndex });
        try { location.go?.(delta); } catch {
          traversal = trackTraversal(traversal, { replaying: undefined });
          report('NavGuardHistoryError');
          env.usageNav.current.via = 'history';
          // The edit was discarded before replay. Push the destination with its hidden state and accept it as a traversal.
          perform({ kind: 'write', request: { next: raw, how: 'push', options: { restoreHidden, focus, kind: 'failed-pop' } } });
        }
      } });
      return;
    }
    if (plan.kind === 'uncompensable') report('NavGuardUncompensable');
    arrivePop(idx, env);
  }

  function undo(event: KeyboardEvent, env: AddressEnvironment) {
    const { location, guard } = env;
    const { idx, seg } = entry;
    if (!location.go || idx === null || traversal.kind !== 'idle' || guard.pending()) return;
    const state = location.readState?.();
    if (memos.read(seg, idx)?.selectionUrl !== location.read() || readHistoryIdx(state) !== idx || readHistorySeg(state) !== seg || !isAnalysisUndo(event)) return;
    event.preventDefault();
    traversal = { kind: 'undo' };
    try { location.go(-1); } catch { traversal = { kind: 'idle' }; report('AnalysisSelectionUndoHistoryError'); }
  }

  function perform(operation: Operation) {
    const env = environment;
    if (!env) return false;
    switch (operation.kind) {
      case 'write': return write(operation.request, env);
      case 'pop': pop(env); return false;
      case 'undo': undo(operation.event, env); return false;
      case 'rewrite-arrival':
      case 'rewrite-legacy': {
        if (entry.arrival !== operation.arrival) return false;
        const { url, hidden } = operation.arrival;
        const state = env.location.readState?.();
        if (operation.kind === 'rewrite-arrival') {
          env.pageNavigation.redirect(url);
          historyWrite(env.location, { kind: 'replace', url, keepFragment: true, state: withHiddenState(state, hidden) });
        } else historyWrite(env.location, { kind: 'replace', url, keepFragment: true, state });
        return false;
      }
    }
  }

  return {
    get,
    getSnapshot: get,
    adoptPolicy(base: MainAddressEntry, admitted: MainAddressEntry) {
      if (entry === base) entry = admitted;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    bind(env: AddressEnvironment) {
      memos.bind(env.originHistory);
      environment = env;
    },
    reportWith(next: (error: unknown) => string) {
      reporter = next;
      for (const error of earlyRefusals.splice(0)) next(error);
    },
    forgetSelection() {
      memos.invalidate('selection');
      if (traversal.kind === 'undo') traversal = { kind: 'idle' };
    },
    perform,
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
    return createMainAddress({ arrival: { ...arrive(raw), generation: Symbol() }, idx, seg });
  });
  const [binding, setBinding] = useState<{
    addressState: AddressOptions['addressState'];
    addressPolicy: AddressOptions['addressPolicy'];
    read?: { base: MainAddressEntry; admitted: MainAddressEntry };
  }>({ addressState, addressPolicy });
  if (binding.addressState !== addressState || (addressState && binding.addressPolicy !== addressPolicy)) {
    const raw = (addressState ? addressState.read(addressPolicy) : location.read()) ?? '';
    const base = store.get();
    const admitted = binding.addressState === addressState && raw === base.arrival.url
      ? base : { ...base, arrival: { ...arrive(raw), generation: Symbol() } };
    setBinding({ addressState, addressPolicy, read: base === admitted ? undefined : { base, admitted } });
  }
  const getSnapshot = useCallback(() => {
    const current = store.getSnapshot();
    return binding.read?.base === current ? binding.read.admitted : current;
  }, [store, binding]);
  // Commit the policy's read before any child layout write. A newer accepted write supersedes it.
  useInsertionEffect(() => {
    if (binding.read) store.adoptPolicy(binding.read.base, binding.read.admitted);
  }, [store, binding]);
  return [store, useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot)] as const;
}
