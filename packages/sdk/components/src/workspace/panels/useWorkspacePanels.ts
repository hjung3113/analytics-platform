import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import { PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, type AnalysisSelection, type MenuViewPanels, type Pair, type PanelInstance, type Text } from '@ap/contracts';
import { formatText, parseAnalysisSelection, useI18n, usePlatform, useQueryContext, useSavedViewPanels, useTabWork, type WorkFacts, type WorkLoses } from '@ap/kernel';
import { useConfirmedSelections } from '@ap/kernel/host';
import { COMPONENTS_MESSAGES } from '../../messages';
import type { AnalysisPanelDraft } from '../PanelAdd';
import type { PanelWorkspaceProps } from '../PanelWorkspace';
import { captureLayout, type LayoutHandover } from '../layoutHandover';
import { apply, graphOf, resumePanelWork, settle, slotOf, unheld, unsavedOf, type Entries, type KeptPanelWork, type PanelEvent, type PanelNow, type PanelRefusal, type PanelRules, type PanelSlotRules, type PanelState, type RevealOptions } from './model';
import { heldEquipmentLists, narrowedHolds } from './heldConfirmation';
import { HELD_PANEL_MESSAGES } from './messages';
import { project, settingsOf, type OpenPanel, type PanelOffer, type PanelSelection, type PanelProjection, type PanelSettings } from './projection';

export type PanelStatus = 'ready' | 'pending' | 'denied';
/** The step of another page address of this screen, so tab memory knows whether moving there changes depth. */
export type DepthOf = (pageParam: (key: string) => string | null) => number | undefined;
export type WorkspacePanelsStepOptions =
  | {
    /** The step of the screen, for panels whose role or lifetime depends on it. */
    depth?: number;
    depthOf?: undefined;
  }
  | {
    /** The step of the screen, for panels whose role or lifetime depends on it. */
    depth: number | undefined;
    /** The step of another page address of this screen, so tab memory knows whether moving there changes depth. */
    depthOf: DepthOf;
  };
export type WorkspacePanelsOptions<F> = WorkspacePanelsStepOptions & {
  /** What a hold takes now, by input key. `null`: nothing to hold, so no hold is offered. */
  hold?: Readonly<Record<string, AnalysisSelection | null>>;
  /** Names the panels «새 패널» offers in the toolbar, by declared key. A panel without a title is not offered there. */
  titles?: Readonly<Record<string, Text>>;
  /** Reads what the panels need. A hook: `item` gives the item an open panel shows, and `status` says whether that panel can draw it. */
  useFacts?: (item: (panel: string) => string | null) => { facts: F; status: Readonly<Record<string, PanelStatus | undefined>> };
  /** Whether a panel can draw now, for a menu without `useFacts`. */
  status?: Readonly<Record<string, PanelStatus | undefined>>;
  /** Declared panels this step keeps but does not draw. */
  away?: readonly string[];
  /** Runs once a close the user asked for has happened; `cleared` are the panel's own page keys that had a value. */
  onClosed?: (panel: OpenPanel, cleared: readonly string[]) => void;
  /** Moves focus after a panel closed in its own place. A selection this focus makes is not taken as the user's. */
  focusReturn?: () => void;
  /** Why an edit the menu holds itself was refused; `DeclaredWorkspace` reports its settings drawer through `blockSave`. While set, nothing can be saved and the edit counts as unsaved work. */
  saveBlocked?: Text;
}
/** `useWorkspacePanelRemove().remove`: clears the panel's place in the stored layout, then runs the callback. */
type Purge = (onRemove: () => void) => void;
export interface WorkspacePanels<F, P extends PanelRules = PanelRules> {
  /** The declaration these panels follow. */
  rules: PanelSlotRules<P>;
  depth: number | undefined;
  /** The open panels, in the order they are drawn. */
  open: readonly OpenPanel[];
  /** What a save would write, with the records no panel draws and without the held equipment this session has not confirmed. `null`: nothing. */
  graph: MenuViewPanels | null;
  /** Why a panel, by declared key, or a made chart cannot be added now, and whether a hold in a slot or an edit would be refused. */
  refused: {
    chart: Text | undefined;
    panels: Readonly<Record<string, Text | undefined>>;
    hold(slot: string, held: Readonly<Record<string, AnalysisSelection>>): PanelRefusal | null;
    edit(instance: PanelInstance, options?: { connections?: boolean }): PanelRefusal | null;
  };
  /** What «새 패널» of a chart may do with a panel now, by declared key. */
  offers: Readonly<Record<string, Pick<PanelOffer, 'hold' | 'follow'>>>;
  /** The panels as the selection reads them, with who publishes now. */
  selection: PanelSelection;
  /** What a settings drawer edits. `null`: no such panel. */
  settings(slot: string): PanelSettings | null;
  /** Pins in the address that open no panel here; the hook takes them out of the address. */
  missingPins: readonly string[];
  facts: F;
  /**
   * Blocks the save with a reason until it is cleared: `DeclaredWorkspace` reports a refused settings draft here, whoever calls the hook.
   * It counts as `saveBlocked` does, whose reason comes first when both are set: until then the opened view is changed, and opening another
   * one or leaving asks first.
   */
  blockSave(reason: Text | undefined): void;
  /** Say this above the workspace: the opened view's panels could not be read, and no save has replaced them yet. */
  notice: Text | null;
  item(panel: string): string | null;
  openItem(panel: string, item: string, options?: { linked?: boolean }): void;
  /** The selection moved: an open panel follows it, replacing the address. `linked: false` is an item the panel cannot show. */
  pick(panel: string, item: string, linked: boolean): void;
  /** With `held` it holds them; `mode: 'follow'` opens a following one, beside a held one if needed. Returns the slot it brought forward. */
  add(panel: string, held?: Readonly<Record<string, AnalysisSelection>>, options?: { pin?: boolean; mode?: 'follow' }): string | undefined;
  /** Adds a chart made from settings. A pinned one stays through drill and query. */
  addChart(instance: PanelInstance, options?: { pin?: boolean }): string | undefined;
  close(slot: string, purge?: Purge): void;
  hold(slot: string, held: Readonly<Record<string, AnalysisSelection>>): void;
  /** Keeps a panel the address opened as the user's. */
  retain(slot: string): void;
  /** Brings a slot forward, after the panels already coming forward. */
  show(slot: string, options?: RevealOptions): void;
  follow(slot: string): void;
  /** Asks again about the held equipment that could not be checked. */
  retryConfirm(): void;
  /** Leaves only the confirmed equipment in what the panel holds. Nothing happens when none of it is confirmed. */
  keepConfirmed(slot: string): void;
  pin(slot: string, pinned: boolean): void;
  edit(instance: PanelInstance, options?: { connections?: boolean }): void;
  /** Spread into `workspace({ … })`. */
  workspace: {
    reveal: PanelWorkspaceProps['revealRequest'];
    addition: PanelWorkspaceProps['analysisPanelAddition'];
    removed: PanelWorkspaceProps['removedPanels'];
    /** With `away`: the slots kept in the dock without being drawn. */
    away?: readonly string[];
    /** With `layoutPerView`: the stored layout of this Scope and view. */
    scope?: string;
    /** With `scope`: carries the arrangement at a new save into the view it made, once. */
    handover?: LayoutHandover;
  };
}

/** Unknown destination step: matches no declared role (`===` is false) and differs from every settled depth. */
const OTHER_STEP = Number.NaN;
const limitReason = (message: Text, max: number): Text => ({ ko: formatText(message, 'ko', { max }), en: formatText(message, 'en', { max }) });
const LIMIT_REASON = limitReason(COMPONENTS_MESSAGES.workspacePanelsFull, PANEL_INSTANCES_MAX);
const INPUTS_REASON = limitReason(COMPONENTS_MESSAGES.workspacePanelInputsFull, PANEL_INSTANCE_INPUTS_MAX);
export const refusalReason = (refusal: PanelRefusal | null | undefined): Text | undefined => !refusal ? undefined
  : refusal === 'instances' ? LIMIT_REASON : refusal === 'inputs' ? INPUTS_REASON
    : refusal === 'cycle' ? COMPONENTS_MESSAGES.panelFilterCycle : refusal === 'notReady' ? COMPONENTS_MESSAGES.panelMissingSource : COMPONENTS_MESSAGES.panelConnectionInvalid;
const heldReason = ({ problem, hidden, action }: NonNullable<PanelProjection['unconfirmed']>): Text => {
  if (problem === 'checking') return HELD_PANEL_MESSAGES.workspacePanelSaveBlockedChecking;
  if (hidden) return HELD_PANEL_MESSAGES.workspacePanelSaveBlockedHidden;
  if (problem === 'unconfirmed') return action === 'keepConfirmed' ? HELD_PANEL_MESSAGES.workspacePanelSaveBlockedKeepable : HELD_PANEL_MESSAGES.workspacePanelSaveBlockedUnconfirmed;
  return action === 'retry' ? HELD_PANEL_MESSAGES.workspacePanelSaveBlockedCheckFailed : HELD_PANEL_MESSAGES.workspacePanelSaveBlockedCheckRefused;
};
const noFacts = () => ({ facts: undefined, status: {} });

interface Held {
  readonly panels: PanelState | null;
  /** The conditions and address `turn` belongs to. */
  readonly at: string;
  /** Renewed by every accepted gesture, Open and address change. A callback or a write of an earlier turn does nothing. */
  readonly turn: object;
  /** The slot whose closing returns focus once it is gone. */
  readonly focus: string | null;
}
/** The panels each graph a save can take was read from. A save can land after the screen it was read in was taken down with its tab. */
const readFrom = new WeakMap<MenuViewPanels, Entries>();
interface Live { detached?: KeptPanelWork; state: Held & { panels: PanelState }; now: PanelNow; refused: boolean; alive: boolean; returning: boolean }

const keptAddress = ({ owner, depth, query, page }: PanelNow): PanelNow => ({ owner, depth, query, page });

function keptValue({ reveal, ...value }: PanelState): KeptPanelWork {
  const awaits = reveal.queue.filter(entry => entry.waits !== undefined).map(entry => entry.slot);
  return awaits.length ? { ...value, awaits } : value;
}

function lossOf(rules: PanelSlotRules, value: KeptPanelWork, at: PanelNow, depthOf: DepthOf | undefined, herePageKey: string): WorkLoses {
  const losesOn = (next: PanelNow) => {
    const state = resumePanelWork(rules, value, at);
    const after = settle(rules, state, next);
    const afterById = new Map(after.entries.map(entry => [entry.instance.id, entry] as const));
    const dropped = state.entries.filter(before => {
      const matched = afterById.get(before.instance.id);
      return !matched || (matched.by !== 'user' && before.by !== 'address');
    });
    return dropped.length > 0 && unsavedOf(rules, { ...state, entries: dropped, closed: [] }, at, false) === 'costly';
  };
  return destination => {
    if (destination === null) {
      return losesOn({ ...at, query: `${at.query}\0other` }) || (at.depth !== undefined && losesOn({ ...at, depth: OTHER_STEP }));
    }
    const nextDepth = at.depth === undefined ? undefined
      : depthOf ? depthOf(key => destination.page.find(([k]) => k === key)?.[1] ?? null)
        : canonicalPage(destination.page) === herePageKey ? at.depth : OTHER_STEP;
    return losesOn({ ...at, query: JSON.stringify(destination.global), depth: nextDepth });
  };
}

/**
 * Holds the panels of a workspace (#4493): keeps the state `model.ts` computes, saves and opens it with the menu's views, writes the
 * address and returns focus. A gesture that writes the address happens only when that write is accepted.
 */
export function useWorkspacePanels<P extends PanelRules>(rules: PanelSlotRules<P>, options?: WorkspacePanelsOptions<undefined> & { useFacts?: undefined }): WorkspacePanels<undefined, P>;
export function useWorkspacePanels<F, P extends PanelRules>(rules: PanelSlotRules<P>, options: WorkspacePanelsOptions<F> & { useFacts: NonNullable<WorkspacePanelsOptions<F>['useFacts']> }): WorkspacePanels<F, P>;
export function useWorkspacePanels(rules: PanelSlotRules, options: WorkspacePanelsOptions<unknown> = {}): WorkspacePanels<unknown> {
  const { depth, depthOf, hold, titles = {}, useFacts = noFacts, status: ownStatus, away, onClosed, focusReturn, saveBlocked } = options;
  const { session, revision, global, route, registry, page, pageParams, setPage, toast } = usePlatform();
  const { tx } = useI18n();
  const context = useQueryContext();
  // An Open puts the panels in place before its address arrives. Both updates belong to one event, so this turns false no earlier.
  const [arriving, startOpening] = useTransition();
  const [draftReason, blockSave] = useState<Text>();
  // The one refused edit everything below reads: the menu's own, or the draft its settings drawer reports.
  const refusedEdit = saveBlocked ?? draftReason;
  // Tab memory decides what comes back after a tab switch or renewal. `settle` applies the current address to those panels.
  const work = useTabWork<KeptPanelWork>();

  const menuId = route?.menu.id;
  const uses = useMemo(() => Object.fromEntries((menuId === undefined ? [] : registry.panels(menuId)).map(({ id, queryInputs, displayInputs }) =>
    // A key listed both as a filter and as a highlight filters.
    [id, Object.fromEntries((['highlight', 'filter'] as const).flatMap(use => [...queryInputs.page ?? [], ...displayInputs.page ?? []].flatMap(({ key, selection }) => selection === use ? [[key, use] as const] : [])))])), [registry, menuId]);
  const base: PanelNow = {
    // Same user and Scope outlives a session renewal in a `mainTabs` host (#4746); held equipment values are gated by `useConfirmedSelections` at first render. Hosts without `mainTabs` reset on renewal as before.
    owner: JSON.stringify(work ? [session.user.id, global.scopeId] : [session.user.id, revision, global.scopeId]), depth, query: JSON.stringify(context), arriving, uses, ...(ownStatus && { status: ownStatus }), ...(away && { away }),
    page: Object.fromEntries(pageKeysOf(rules).map(key => [key, pageParams(key)])),
  };
  const [held, setHeld] = useState<Held>(() => ({
    panels: work?.left ? resumePanelWork(rules, work.left, base) : null, at: '', turn: {}, focus: null,
  }));
  const first = settle(rules, held.panels, base);
  const shown = project(rules, first, base).open;
  const item = (panel: string) => shown.find(open => open.panel === panel)?.item ?? null;
  const { facts, status } = useFacts(item);
  const settled: PanelNow = { ...base, status: { ...ownStatus, ...status }, ...(hold && { hold }) };
  const panels = settle(rules, first, settled);
  const lists = useMemo(() => heldEquipmentLists(rules, panels.entries.map(({ instance }) => instance)), [rules, panels.entries]);
  const { confirm, retry } = useConfirmedSelections(lists);
  const now: PanelNow = { ...settled, confirm };
  const at = JSON.stringify([now.owner, now.depth, now.query, now.page]);
  const moved = held.at !== at;
  const state = panels === held.panels && !moved ? { ...held, panels }
    : { panels, at, turn: moved ? {} : held.turn, focus: held.panels?.owner === now.owner ? held.focus : null };
  if (panels !== held.panels || moved) setHeld(state);
  const { open, graph, stored, unconfirmed, offers, reveal, selection: selected, pins, away: awaySlots } = project(rules, panels, now);

  useLayoutEffect(() => { if (stored) readFrom.set(stored, panels.entries); });
  const live = useRef<Live | null>(null);
  useLayoutEffect(() => { live.current = { state, now, refused: refusedEdit !== undefined, alive: true, returning: live.current?.returning ?? false }; });
  useLayoutEffect(() => () => {
    const current = live.current;
    if (!current) return;
    current.alive = false;
    const { hold: _hold, confirm: _confirm, status: _status, ...address } = current.now;
    current.now = address;
    current.detached = keptValue(current.state.panels);
    current.state = { ...current.state, panels: { ...current.detached, reveal: { seq: 0, queue: [], items: {} } } };
  }, []);

  const commit = (current: Live, next: PanelState, change?: { focus: string | null }) => {
    current.state = { ...current.state, panels: next, ...(change && { turn: {}, ...change }) };
    setHeld(current.state);
  };
  /** Runs one gesture. Returns the slot it brought forward, once it has happened. */
  const run = (event: PanelEvent, purge: Purge = done => done()): string | undefined => {
    const current = live.current;
    if (!current?.alive || current.state.turn !== state.turn) return;
    const result = apply(rules, current.state.panels, current.now, event);
    if ('refused' in result) {
      if (result.refused === 'instances' || result.refused === 'inputs') toast(tx(result.refused === 'inputs' ? INPUTS_REASON : LIMIT_REASON), { tone: 'warning' });
      return;
    }
    const { write } = result;
    // Read before the write: afterwards the panel and its keys are gone.
    const closed = event.kind === 'close' ? open.find(panel => panel.slot === event.slot) : undefined;
    const cleared = (rules.panels.find(({ key }) => key === closed?.panel)?.clears ?? []).filter(key => write?.patch[key] === null);
    let opened: string | undefined;
    const finish = (next: PanelState) => purge(() => {
      const focus = event.kind === 'close' && !rules.panels.some(({ beside }) => beside === event.slot) ? event.slot : null;
      // Following a selection is not a new turn: two selections of one render both count.
      if (live.current) commit(live.current, next, event.kind === 'select' ? undefined : { focus });
      opened = next.reveal.queue[0]?.slot;
      if (closed) onClosed?.(closed, cleared);
    });
    if (!write) { finish(result.state); return opened; }
    // The unsaved-edit guard can answer much later: the write goes only if the same gesture would still write the same thing.
    const { turn } = current.state;
    const again = () => {
      const latest = live.current;
      if (!latest?.alive || latest.state.turn !== turn) return null;
      const later = apply(rules, latest.state.panels, latest.now, event);
      return 'state' in later && JSON.stringify(later.write) === JSON.stringify(write) ? later.state : null;
    };
    setPage(write.patch, {
      ...(write.replace && { replace: true }),
      canWrite: () => again() !== null,
      onWritten: () => {
        const next = again(), latest = live.current;
        if (!next || !latest) return;
        latest.now = { ...latest.now, page: { ...latest.now.page, ...Object.fromEntries(Object.entries(write.patch).map(([key, value]) => [key, value === null ? [] : typeof value === 'string' ? [value] : value])) } };
        finish(next);
      },
    });
    return opened;
  };
  const currentPageKey = canonicalPage(page);
  const pageKeyRef = useRef(currentPageKey);
  useLayoutEffect(() => { pageKeyRef.current = currentPageKey; });
  const keepWork = (kept: PanelState, at: PanelNow, savedGraph: MenuViewPanels | null): boolean => {
    if (!work) return false;
    const address = keptAddress(at);
    const entry = (state: PanelState) => {
      const made = unsavedOf(rules, state, at, false);
      const value = keptValue(state);
      const unsaved = made === 'costly';
      const facts: WorkFacts<KeptPanelWork> = { made, graph: savedGraph, lifetime: value.lifetime, heldBy: value.heldBy };
      const loses = unsaved ? lossOf(rules, value, address, depthOf, pageKeyRef.current) : undefined;
      return { value, unsaved, loses, facts };
    };
    const { value, unsaved, loses, facts } = entry(kept);
    const alone = value.heldBy === null ? undefined : entry({ ...unheld(kept), heldBy: null, viewId: null, lifetime: {} });
    return work.keep(value, unsaved, loses, alone ? {
      ...facts, alone: { value: alone.value, unsaved: alone.unsaved, facts: alone.facts, ...(alone.loses && { loses: alone.loses }) },
    } : facts);
  };
  /** The drawn and detached arrangements take the same saved-view answer. */
  const receive = (event: PanelEvent, change?: { focus: null }): boolean => {
    const current = live.current;
    if (!current) return false;
    const before = current.detached ? resumePanelWork(rules, current.detached, current.now) : current.state.panels;
    const result = apply(rules, before, current.now, event);
    if (!('state' in result)) return false;
    if (current.alive) {
      commit(current, result.state, change);
      return true;
    }
    current.detached = keptValue(result.state);
    return keepWork(result.state, current.now, graphOf(rules, result.state, current.now));
  };

  const { scopeId } = global;
  const layoutScope = (viewId: string | null) => JSON.stringify([scopeId, viewId]);
  const readLayout = useRef<Parameters<LayoutHandover['attach']>[0] | null>(null);
  const attachLayout = useCallback<LayoutHandover['attach']>(read => {
    readLayout.current = read;
    return () => { if (readLayout.current === read) readLayout.current = null; };
  }, []);

  const unsaved = unsavedOf(rules, panels, now, refusedEdit !== undefined);
  const latest = () => {
    const { state: { panels }, now: at, refused } = live.current ?? { state, now, refused: false };
    return { viewId: panels.viewId, heldBy: panels.heldBy, unsaved: unsavedOf(rules, panels, at, refused), unheld: unsavedOf(rules, unheld(panels), at, refused) };
  };
  // A refused edit is input the panels do not hold: it is lost with the screen, so it asks as a form does.
  useLayoutEffect(() => { keepWork(panels, now, stored); });
  useSavedViewPanels({
    staysInTab: work !== null && refusedEdit === undefined,
    // A refused edit no graph can hold still differs from the opened view. It is never stored: its reason blocks the save.
    value: refusedEdit ? unsavedDraft(stored ?? { version: 1, instances: [] }) : stored,
    unsaved,
    current: latest,
    lifetime: panels.lifetime,
    // An address or a drill can list one panel more without a gesture. Nothing closes for it; the graph just cannot be saved yet.
    saveBlocked: (stored?.instances.length ?? 0) > PANEL_INSTANCES_MAX ? LIMIT_REASON : refusedEdit ?? (unconfirmed ? heldReason(unconfirmed) : undefined),
    onOpen: (outcome, viewId) => {
      if (live.current) live.current.now = { ...live.current.now, arriving: true };
      receive({ kind: 'open', outcome, viewId: viewId ?? null }, { focus: null });
      startOpening(() => {});
    },
    onViewIdChange: (viewId, stored, created) => {
      const before = live.current?.state.panels.viewId ?? null;
      const handover = created && rules.declaration.layoutPerView ? captureLayout(readLayout.current, layoutScope(before)) : undefined;
      return receive({ kind: 'bound', viewId, ...(stored !== undefined && { stored, taken: stored ? readFrom.get(stored) : undefined }), ...(handover && { handover }) });
    },
  });

  const { focus } = state;
  const leaving = focus !== null && open.some(({ slot }) => slot === focus);
  useEffect(() => {
    const current = live.current;
    if (focus === null || leaving || !current) return;
    current.returning = true;
    try { focusReturn?.(); } finally { if (live.current) live.current.returning = false; }
    commit(current, current.state.panels, { focus: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per closed panel; `commit` and `focusReturn` are read as they are then.
  }, [focus, leaving]);
  const { seq, queue } = panels.reveal;
  /**
   * The request a mounted workspace has taken. It is spent: a workspace mounted later does not take it again, and the next of a pair may follow.
   * What the address asks for as the page opens is spent from the start, so the stored layout decides which panel is in front.
   */
  const [spent, setSpent] = useState(() => work?.left ? 0 : seq);
  const another = spent === seq && queue[1] !== undefined && queue[1].waits === undefined;
  useEffect(() => {
    if (another) receive({ kind: 'revealed' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request: the next panel of a pair comes forward after this one.
  }, [seq, another]);

  const missing = JSON.stringify(pins.write?.patch ?? null);
  useEffect(() => {
    if (pins.write) setPage(pins.write.patch, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one write per address whose pins open nothing.
  }, [missing]);

  const selectionKey = JSON.stringify([selected, [...selected.publishers]]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `selectionKey` is the value identity of `selected`: readers of the selection redraw only with it.
  const selection = useMemo(() => selected, [selectionKey]);
  const { panelId, restoreHidden, focus: focused, exitMaximize } = reveal ?? {};
  const revealRequest = useMemo(() => panelId === undefined ? null : { panelId, seq, ...(restoreHidden && { restoreHidden }), ...(focused && { focus: focused }), ...(exitMaximize && { exitMaximize }),
    ...(spent !== seq && { onHandled: () => setSpent(seq) }) }, [panelId, seq, restoreHidden, focused, exitMaximize, spent]);
  const offered = rules.panels.flatMap(({ key, source, beside }) => {
    const title = titles[key], offer = offers.panels[key];
    return title && offer?.hold ? [{ key, source: source as AnalysisPanelDraft['source'], item: { id: key, title, again: offer.follow ? 'follow' as const : 'hold' as const, slots: beside === undefined ? [key] : [key, beside] } }] : [];
  });
  const heldNow = Object.fromEntries(Object.entries(hold ?? {}).flatMap(([key, value]) => value ? [[key, value]] : []));

  const refusal = (event: PanelEvent) => {
    const result = apply(rules, panels, now, event);
    return 'refused' in result ? result.refused : null;
  };

  return {
    rules, depth, open, graph, facts, blockSave, item, selection, missingPins: pins.missing,
    settings: slot => settingsOf(rules, panels, now, slot, {
      uses: panel => uses[panel] ?? {},
      read: ({ key, shape }) => parseAnalysisSelection(shape, pageParams(key)),
    }), offers: offers.panels,
    refused: {
      hold: (slot, value) => refusal({ kind: 'hold', slot, held: value }),
      edit: (instance, { connections } = {}) => refusal({ kind: 'edit', instance, ...(connections && { connections }) }),
      chart: refusalReason(offers.chart), panels: Object.fromEntries(Object.entries(offers.panels).map(([key, { add }]) => [key, refusalReason(add)])),
    },
    notice: panels.notice && rules.declaration.unreadable !== 'panel' ? COMPONENTS_MESSAGES.workspacePanelsUnreadable : null,
    openItem: (panel, id, { linked = true } = {}) => { run({ kind: 'openItem', panel, item: id, linked }); },
    pick: (panel, id, linked) => {
      if (live.current?.returning || live.current?.state.focus !== null) return;
      run({ kind: 'select', panel, item: id, linked });
    },
    add: (panel, value, { pin, mode } = {}) => run(value ? { kind: 'add', panel, mode: 'hold', held: value } : { kind: 'add', panel, ...(mode && { mode }), ...(pin && { pin }) }),
    addChart: (instance, { pin } = {}) => run({ kind: 'chart', instance, ...(pin && { pinned: true }) }),
    close: (slot, purge) => { run({ kind: 'close', slot }, purge); },
    hold: (slot, value) => { run({ kind: 'hold', slot, held: value }); },
    retain: slot => { run({ kind: 'retain', slot }); },
    show: (slot, options) => { receive({ kind: 'show', slot, ...(options && { options }) }); },
    follow: slot => { run({ kind: 'follow', slot }); },
    retryConfirm: retry,
    keepConfirmed: slot => {
      const current = live.current;
      if (!current?.now.confirm) return;
      const { entries } = current.state.panels, target = entries.find(({ instance }) => slotOf(rules, instance) === slot);
      const left = target && narrowedHolds(rules, entries.map(({ instance }) => instance), target.instance, current.now.confirm);
      if (left) run({ kind: 'narrow', slot, held: left });
    },
    pin: (slot, pinned) => { run({ kind: pinned ? 'pin' : 'unpin', slot }); },
    edit: (instance, { connections } = {}) => { run({ kind: 'edit', instance, ...(connections && { connections }) }); },
    workspace: {
      reveal: revealRequest,
      removed: panels.dropped.ids.length ? panels.dropped : null,
      ...(away && { away: awaySlots }),
      ...(rules.declaration.layoutPerView && { scope: layoutScope(panels.viewId), handover: { attach: attachLayout, captured: panels.handover, onTaken: handover => receive({ kind: 'taken', handover }) } }),
      addition: offered.length ? {
        items: offered.map(panel => panel.item),
        hold: true,
        returnsOpened: true,
        toolbarDraft: ({ id }) => {
          const panel = offered.find(({ key }) => key === id);
          return panel && { source: panel.source, inputs: heldNow };
        },
        onAdd: ({ source, inputs, mode }: AnalysisPanelDraft) => {
          const panel = offered.find(other => other.source === source);
          return panel && run(mode === 'hold' ? { kind: 'add', panel: panel.key, mode, held: inputs } : { kind: 'add', panel: panel.key, mode: 'follow' });
        },
      } : undefined,
    },
  };
}

const unsavedDraft = (graph: MenuViewPanels): MenuViewPanels & { draft: true } => ({ ...graph, draft: true });
const canonicalPage = (pairs: readonly Pair[]) => JSON.stringify([...pairs].sort(([a], [b]) => a.localeCompare(b)));

/** The page keys a declaration names. */
function pageKeysOf({ declaration, panels }: PanelSlotRules): string[] {
  return [...new Set([declaration.pins, ...panels.flatMap(({ address, clears = [], marks }) => [address?.item, ...clears, marks?.key])])].filter(key => key !== undefined);
}
