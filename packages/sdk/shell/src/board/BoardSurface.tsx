import { buildQuery, type GlobalContext } from '@ap/contracts';
import { QueryBarExtensionsProvider } from '@ap/components';
import { useEquipmentAxes } from '@ap/kernel';
import { PaneQueryDraftProvider } from '@ap/kernel/host';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from 'react';
import { AppWindow, HardDrive, Minus, X } from 'lucide-react';
import { UNDO_WINDOW_MS, useI18n, type MenuEntry } from '@ap/kernel';
import { paneHref, useArrivalFocus, useHostPlatform, type PaneScreen } from '@ap/kernel/host';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, cn, DetailPanelFullscreenContext, Popover, PopoverContent, PopoverTrigger, SurfacePauseScope, ToggleGroup, ToggleGroupItem, TransientOverlayScope } from '@ap/ui';
import { BoardContextBar } from './BoardContextBar';
import { BoardDock, type DockPaneProps } from './BoardDock';
import { BoardPane } from './BoardPane';
import { matchesCopySource, type CopySource } from './boardCopySource';
import { groupHolding } from './boardDockTree';
import { SheetTabs } from './SheetTabs';
import {
  BOARD_LAYOUTS, canCollapse, defaultArrangement, getArrangement, setArrangement, addPane, addPaneInGroup, addSheet, applyPaneEdits, closePane, droppedPaneCount, editPane, goBackPane, indexOfPane, layoutOf, layoutShape, moveSheet, previousAt, removeSheet, renameSheet,
  resetTree, restoreClosedPane, restoreLayout, restorePane, restoreSheet, revertPaneEdits, samePane, screens, selectedIndex, selectPane, selectPaneActive, setLayout, setPane, type Board, type BoardLayout, type LayoutChange, type PaneEdit,
} from './boardModel';
import { MAX_PANES, MAX_TABS, type PaneSlot } from './boardTypes';
import { readLayoutEngine } from './layoutEngine';
import { boardWithSuccessors, canMountPaneScreen } from './boardMenus';
import { applyContextToSheet, copyContextToSheet, defaultQuery, firstEmptyPane, paneGlobal, paneNumbers, paneSignals, replacementScreen, type ReadPaneCopySource } from './paneActions';
import { recallFocus, rememberFocus, rememberSheet } from './boardPresentation';
import { useBoardSession } from './boardSession';
import { GRID_GAP, PANE_HEADER_HEIGHT, PANE_BODY_MIN_HEIGHT, STACKED_PANE_MIN_HEIGHT, drawnColumns, effectiveTracks, useElementWidth, useGridHeight } from './layout';
import { PanePicker } from './PanePicker';
import { PaneSplitter } from './PaneSplitter';
import { boardText, type BoardText } from './text';

const PANEL_ID = 'board-panel';
/** The Kernel's id for a pane: the sheet and the pane's slot, so moving or renumbering a pane never changes it. */
const paneIdOf = (sheetId: string, slotId: string) => `${sheetId}.${slotId}`;
/** A saved group's panes as one comparable value: who is in it, not in which order its tabs sit. */
const groupKey = (panes: readonly string[]) => [...panes].sort().join('|');

/**
 * The analysis board's surface (docs/16): the sheet named by `sheetId` with its panes, sheet strip and undo notices. It never reads the address:
 * `onSheetChange` is the one command that moves to another sheet (`replace`: no history entry) and the host decides what that means.
 * State lives in the board session store per user. A pane edits its own screen through `onChange`, never the main screen's Context or last-screen record.
 * `Outlet` renders a pane's menu (the shell's `ScreenOutlet`); it is passed in so this folder does not import the outlet that mounts it.
 * `arrivalKey` changes whenever the host's address does, so a page-arrival request left for the board is taken again.
 * `visible` is false while the board is minimized but still mounted (docs/16 §4): it then takes no focus and no size, and shows the last valid
 * layout; becoming visible again re-measures and puts focus back where it was.
 * `windowed` (893d2, ADR-0091) is the board inside the floating window frame: the frame's title bar owns minimize/maximize/close (the host passes no
 * `onMinimize`/`onClose`), the board's own heading is not the page heading and the surface takes no arrival focus — the page behind is the arrival's.
 */
export function BoardSurface({ sheetId: requestedSheetId, onSheetChange, arrivalKey, Outlet, visible = true, windowed = false, onMinimize, onFloat, onClose }: {
  sheetId: string; onSheetChange: (id: string, options?: { replace?: boolean }) => void; arrivalKey: string; Outlet: ComponentType;
  /** False while the host keeps the board minimized (hidden, inert): no arrival focus, no size taken from the hidden container. */
  visible?: boolean; windowed?: boolean; onMinimize?: () => void; onFloat?: () => void; onClose?: () => void;
}) {
  const { user, session, revision, isCurrentGeneration, adapter, navigate, registry, readRecent, canOpen, toast, dismissToast } = useHostPlatform();
  const { lang, t } = useI18n();
  const text = useMemo(() => boardText(lang), [lang]);
  const { board: stored, update, storageNotice } = useBoardSession(user.id, text.sheetPrefix);
  // A saved pane of a retired menu id opens its successor (#2330): shown at once, and written back once so later edits see the successor.
  const board = useMemo(() => boardWithSuccessors(registry, stored), [registry, stored]);
  useEffect(() => { if (board !== stored) update(b => boardWithSuccessors(registry, b)); }, [board, stored, registry, update]);
  // Which renderer draws the panes is a browser setting read once per visit (`board.layoutEngine`, default dock). The grid holds at most four panes:
  // a board with a sheet over that (`v:3`) is drawn by the dock whatever the setting says, and says so once (ADR-0089).
  const [engine] = useState(readLayoutEngine);
  const gridBlocked = board.sheets.some(s => s.panes.length > MAX_PANES);
  // Once the dock has been drawn because of it, it stays for this mounted surface: a sheet shrinking back to four panes must not swap the renderer
  // under the surviving panes (their state would be lost). The next visit reads the setting again.
  const [dockLatched, setDockLatched] = useState(false);
  if (gridBlocked && !dockLatched) setDockLatched(true);
  const dock = engine === 'dock' || gridBlocked || dockLatched;
  const heading = useRef<HTMLHeadingElement>(null);
  const closeHint = useId();
  const [confirmLayout, setConfirmLayout] = useState<BoardLayout | null>(null);

  const sheet = board.sheets.find(s => s.id === requestedSheetId) ?? board.sheets.find(s => s.id === board.activeSheetId) ?? board.sheets[0];

  // Arriving at the board takes page-arrival focus like any screen (06 §26); the kernel left the request for it.
  // Not while minimized: the arrival then belongs to the ordinary screen that the address names.
  const arrived = useRef(false);
  useLayoutEffect(() => { if (!visible || windowed) arrived.current = false; }, [visible, windowed]);
  useArrivalFocus(() => { arrived.current = true; heading.current?.focus({ preventScroll: true }); }, { enabled: visible && !windowed, rereadKey: arrivalKey });

  // The chip names the sheet shown; the focus that was inside the visible board comes back with it (heading when that element is gone).
  useEffect(() => { rememberSheet(user.id, sheet.id, sheet.name); }, [user.id, sheet.id, sheet.name]);
  const root = useRef<HTMLDivElement>(null);
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    const returning = visible && !wasVisible.current;
    wasVisible.current = visible;
    // A restore that is also an arrival (`분석 보드에 열기…`) keeps the arrival's title focus.
    if (!returning || arrived.current) { arrived.current = false; return; }
    const before = recallFocus(user.id);
    const usable = before !== null && before.isConnected && root.current?.contains(before) === true && !before.closest('[inert], [hidden]');
    (usable ? before : heading.current)?.focus({ preventScroll: true });
  }, [visible, user.id]);

  // Undo closures write through `update`, so they must not outlive the user or the screen they were raised on.
  const raised = useRef(new Set<number>());
  const notifyRef = useRef<(message: string) => void>(() => {});
  const storageSaid = useRef<string | null>(null);
  const gridSaid = useRef<string | null>(null);
  // The once-markers reset with the toasts they stand for: a re-mount (StrictMode's probe included) says its notices again.
  useEffect(() => () => { for (const id of raised.current) dismissToast(id); raised.current.clear(); storageSaid.current = null; gridSaid.current = null; }, [user.id, dismissToast]);
  // Minimizing does not unmount, so its notices end here: an undo offered on a covered board would write to it unseen (docs/16 §4).
  useEffect(() => {
    if (visible) return;
    for (const id of raised.current) dismissToast(id);
    raised.current.clear();
  }, [visible, dismissToast]);
  /** Board notices go through the shell toast stack; the ids are kept so leaving the board or the user dismisses them. A covered board raises none. */
  const notify = (message: string, onUndo?: () => void) => {
    if (!visible) return;
    const id = onUndo
      ? toast(message, { action: { label: text.undo, onAction: onUndo }, durationMs: UNDO_WINDOW_MS })
      : toast(message);
    raised.current.add(id);
  };
  notifyRef.current = message => notify(message);
  const raiseUndo = (message: string, onUndo: () => void) => notify(message, onUndo);

  // The latest committed board, for undo to check against; closures raised earlier would otherwise see the board of their own render.
  const latest = useRef(board);
  useEffect(() => { latest.current = board; });

  // A stored value this build did not use (newer version, unreadable) is said once per user, in the toast every other board message uses.
  // Keyed by user and condition, not by the translated copy: a language switch must not raise it again (#886).
  useEffect(() => {
    const key = storageNotice === null ? null : `${user.id}:${storageNotice}`;
    // A covered board says nothing yet; it is said, once, when it is shown.
    if (key === null || storageSaid.current === key || !visible) return;
    storageSaid.current = key;
    notifyRef.current(storageNotice === 'failed' ? text.storageFailed : storageNotice === 'newer' ? text.storageNewer : text.storageCorrupt);
  }, [storageNotice, user.id, text, visible]);

  // Said once per user, in the board's toast; a covered board says it when shown.
  useEffect(() => {
    if (engine !== 'grid' || !gridBlocked || !visible || gridSaid.current === user.id) return;
    gridSaid.current = user.id;
    notifyRef.current(text.gridNeedsDock);
  }, [engine, gridBlocked, visible, user.id, text]);

  const sheetId = sheet.id;
  const layout = layoutOf(sheet);
  const paneScreens = screens(sheet);
  const onLeave = (href: string) => { navigate(href, { focus: 'page', via: 'board' }); };
  const copySources = useRef(new Map<string, CopySource>());
  // The menus read the sources while rendering, so a pane that becomes verified has to render them again.
  const [, setSourcesVersion] = useState(0);
  const registerCopySource = useCallback((paneId: string, source: CopySource) => {
    const sources = copySources.current;
    sources.set(paneId, source);
    setSourcesVersion(n => n + 1);
    return () => { if (sources.get(paneId) === source) { sources.delete(paneId); setSourcesVersion(n => n + 1); } };
  }, []);
  const readPaneSource: ReadPaneCopySource = (sourceSheet, slot) => {
    if (!slot?.screen || !canMountPaneScreen(registry, canOpen, slot.screen)) return null;
    const decision = copySources.current.get(paneIdOf(sourceSheet.id, slot.id));
    // The store may have reloaded a newer address since the pane registered its decision.
    if (!matchesCopySource(decision, { url: paneHref(registry, slot.screen), isCurrentGeneration })) return null;
    return paneGlobal(registry, slot.screen);
  };
  const recentValidation = useRef<AbortController | null>(null);
  const pendingSlots = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => {
    const controller = new AbortController();
    const slots = pendingSlots.current;
    recentValidation.current = controller;
    return () => {
      slots.clear();
      controller.abort();
    };
  }, [isCurrentGeneration, registry, sheetId, visible]);
  const withDefaultQuery = async (write: (query: string) => void, request?: AbortSignal) => {
    const lifetime = recentValidation.current?.signal;
    if (!visible || !lifetime || lifetime.aborted || !isCurrentGeneration()) return;
    const signal = request ? AbortSignal.any([lifetime, request]) : lifetime;
    const query = await defaultQuery(registry, readRecent(), { canOpen, validateScope: (id, signal) => adapter.validateScope(id, signal), signal });
    if (!signal.aborted && isCurrentGeneration()) write(query);
  };
  /** A confirmed choice owns this slot until it completes or a newer choice supersedes it. */
  const changeSlot = async (slotId: string, write: (query: string | null, canWrite: () => boolean) => boolean) => {
    const key = paneIdOf(sheetId, slotId);
    const slots = pendingSlots.current;
    const pending = new AbortController();
    const previous = slots.get(key);
    slots.set(key, pending);
    previous?.abort();
    const canWrite = () => slots.get(key) === pending && isCurrentGeneration();
    try {
      if (write(null, canWrite)) await withDefaultQuery(query => write(query, canWrite), pending.signal);
    } finally {
      if (slots.get(key) === pending) slots.delete(key);
    }
  };
  const writePane = (index: number, screen: PaneScreen | null) => {
    const slotId = sheet.panes[index].id;
    update(b => setPane(b, sheetId, slotId, screen));
  };
  const paneKey = (index: number) => paneIdOf(sheetId, sheet.panes[index].id);
  /** Selecting also puts the pane in front of its group in the dock renderer only: the grid reads a collapsed column's active tab as the open pane. */
  const select = (index: number) => update(b => (dock ? selectPaneActive : selectPane)(b, sheetId, index));

  /** Runs an undo only if nothing changed what it would restore (the model returns null); otherwise says so and changes nothing. */
  const undo = (restore: (b: Board) => Board | null): boolean => {
    if (restore(latest.current) === null) { notify(text.undoStale); return false; }
    update(b => restore(b) ?? b);
    return true;
  };
  const clearPane = (index: number) => {
    const previous = paneScreens[index];
    const slotId = sheet.panes[index].id;
    writePane(index, null);
    // The undo names the slot: a pane closed since renumbers the others, and `index` would then be another pane.
    if (previous) raiseUndo(text.paneCleared(index + 1), () => { undo(b => restorePane(b, sheetId, index, previous, slotId)); });
  };
  const applyLayout = (target: BoardLayout) => {
    const after = setLayout(board, sheetId, target).sheets.find(s => s.id === sheetId) ?? sheet;
    const change: LayoutChange = { sheetId, before: sheet, after, layout: target };
    const dropped = droppedPaneCount(sheet, target);
    update(b => setLayout(b, sheetId, target));
    if (dropped > 0) raiseUndo(text.shrunk(dropped), () => { undo(b => restoreLayout(b, change)); });
  };
  const requestLayout = (target: BoardLayout) => {
    if (target === layout) return;
    if (droppedPaneCount(sheet, target) > 0) setConfirmLayout(target); else applyLayout(target);
  };
  const deleteSheet = (id: string) => {
    // Every writer below derives its change from the board the store hands in (the freshest stored one, #2019) and keeps what it needs from inside that call.
    const made: { result: ReturnType<typeof removeSheet> } = { result: null };
    update(b => { made.result = removeSheet(b, id, text.sheetPrefix); return made.result?.board ?? b; });
    if (!made.result) return;
    const { removed } = made.result;
    raiseUndo(text.sheetDeleted(removed.sheet.name), () => {
      if (undo(b => restoreSheet(b, removed)) && removed.wasActive) onSheetChange(removed.sheet.id, { replace: true });
    });
  };
  const addNewSheet = () => {
    const made: { activeId: string | null } = { activeId: null };
    update(b => { const next = addSheet(b, text.sheetPrefix); if (next !== b) made.activeId = next.activeSheetId; return next; });
    if (made.activeId !== null) onSheetChange(made.activeId);
  };
  /** Compute edits after the store reloads, and undo only what this action wrote. */
  const editPanes = (plan: (b: Board) => PaneEdit[] | null, message: (edits: PaneEdit[]) => string, onSheet = sheetId, refused: () => string | null = () => text.boardChanged) => {
    const made: { edits: PaneEdit[] | null } = { edits: null };
    update(b => {
      const edits = plan(b);
      made.edits = edits;
      return edits?.length ? applyPaneEdits(b, onSheet, edits) : b;
    });
    const applied = made.edits;
    if (applied === null) { const why = refused(); if (why !== null) notify(why); return; }
    const notice = message(applied);
    if (!applied.length) { notify(notice); return; }
    raiseUndo(notice, () => { undo(b => revertPaneEdits(b, onSheet, applied)); });
  };
  const applyToAll = (index: number) => {
    const slotId = sheet.panes[index].id;
    let sourceUnverified = false;
    editPanes(b => {
      const live = b.sheets.find(s => s.id === sheetId);
      const at = live ? indexOfPane(live, slotId) : -1;
      sourceUnverified = !!live && at >= 0 && readPaneSource(live, live.panes[at]) === null;
      return live && at >= 0 ? applyContextToSheet(registry, canOpen, live, at, readPaneSource) : null;
    }, edits => edits.length ? text.applied(index + 1, paneNumbers(edits.map(e => e.index))) : text.appliedNothing, sheetId,
    () => sourceUnverified ? text.paneNotReady : text.boardChanged);
  };
  const copyContext = (targetId: string) => {
    const target = board.sheets.find(s => s.id === targetId);
    if (!target) return;
    const skipped = new Set<number>();
    editPanes(b => {
      skipped.clear();
      const from = b.sheets.find(s => s.id === sheetId);
      const to = b.sheets.find(s => s.id === targetId);
      return from && to ? copyContextToSheet(registry, canOpen, from, to, (source, slot) => {
        const global = readPaneSource(source, slot);
        if (global === null && slot.screen !== null) skipped.add(source.panes.indexOf(slot));
        return global;
      }) : null;
    }, edits => {
      const left = skipped.size ? paneNumbers([...skipped]) : null;
      if (!edits.length) return left === null ? text.copiedNothing(target.name) : text.copiedNone(target.name, left);
      const copied = text.copied(paneNumbers(edits.map(e => e.index)), target.name);
      return left === null ? copied : `${copied}. ${text.copySkipped(left)}`;
    }, targetId);
  };
  const replaceScreen = (index: number, menu: MenuEntry) => {
    const old = paneScreens[index];
    if (!old) return;
    const slotId = sheet.panes[index].id;
    void changeSlot(slotId, (freshQuery, canWrite) => {
      let needsDefault = false;
      let dropped = false;
      let superseded = false;
      editPanes(b => {
        superseded = !canWrite();
        if (superseded) return null;
        const live = b.sheets.find(s => s.id === sheetId);
        const at = live ? indexOfPane(live, slotId) : -1;
        const slot = live?.panes[at];
        if (!live || !slot || !samePane(slot.screen, old) || !canOpen(menu.id)) return null;
        const global = readPaneSource(live, slot);
        if (global === null && freshQuery === null) { needsDefault = true; return null; }
        dropped = global === null;
        const after = replacementScreen(menu, global, freshQuery ?? '');
        return [{ index: at, paneId: slotId, before: old, after, fresh: true }];
      }, () => dropped ? `${text.replaced(index + 1)}. ${text.conditionsNotCarried}` : text.replaced(index + 1), sheetId,
      // A newer choice for the same pane takes over quietly, and the default-conditions retry has not finished yet.
      () => needsDefault || superseded ? null : text.boardChanged);
      return needsDefault;
    });
  };
  const duplicate = (index: number) => {
    const sourceId = sheet.panes[index].id;
    const made: { edit: PaneEdit | null; grew: boolean; refused: boolean } = { edit: null, grew: false, refused: false };
    update(b => {
      const live = b.sheets.find(s => s.id === sheetId);
      const source = live?.panes.find(p => p.id === sourceId);
      const from = source?.screen;
      made.refused = false;
      if (!live || !source || !from) return b;
      if (readPaneSource(live, source) === null) { made.refused = true; return b; }
      let to = firstEmptyPane(live);
      let next = b;
      let slot: PaneSlot | undefined = live.panes[to];
      if (to === -1 && dock && live.panes.length < MAX_TABS) {
        next = addPane(b, sheetId, false);
        if (next === b) return b;
        to = live.panes.length;
        slot = next.sheets.find(s => s.id === sheetId)?.panes[to];
      }
      if (!slot) return b;
      made.grew = next !== b;
      made.edit = { index: to, paneId: slot.id, before: null, after: { ...from, params: { ...from.params } }, fresh: true };
      return applyPaneEdits(next, sheetId, [made.edit]);
    });
    const edit = made.edit;
    if (!edit) { notify(made.refused ? text.paneNotReady : text.boardChanged); return; }
    const slotId = edit.paneId;
    raiseUndo(text.duplicated(index + 1, edit.index + 1), () => {
      undo(b => {
        const reverted = revertPaneEdits(b, sheetId, [edit]);
        const at = made.grew ? reverted?.sheets.find(x => x.id === sheetId)?.panes.findIndex(p => p.id === slotId) ?? -1 : -1;
        return reverted && ((at >= 0 ? closePane(reverted, sheetId, at)?.board : null) ?? reverted);
      });
    });
  };
  const closeEmptyPane = (index: number) => {
    const result = closePane(board, sheetId, index);
    if (!result) return;
    update(b => closePane(b, sheetId, index)?.board ?? b);
    raiseUndo(text.paneClosed(index + 1, sheet.panes.length), () => { undo(b => restoreClosedPane(b, result.closed)); });
  };
  const openFull = (index: number) => {
    const screen = paneScreens[index];
    const menu = screen ? registry.menus.find(m => m.id === screen.menuId) : null;
    if (screen && menu) navigate(paneHref(registry, screen), { focus: 'page', via: 'board' });
  };
  // `Context 바에서 편집`: the bar row is keyed by the selected pane, so it remounts for the new one; focus its first control afterwards.
  const [editRequest, setEditRequest] = useState(0);
  const editContext = (index: number) => { select(index); setEditRequest(n => n + 1); };
  // A request is consumed when it runs: a restore (`visible` again) must not replay it over the focus remembered for the restore.
  const editHandled = useRef(0);
  useEffect(() => {
    if (editRequest === 0) { editHandled.current = 0; return; }
    if (!visible || editHandled.current === editRequest) return;
    const timer = setTimeout(() => {
      editHandled.current = editRequest;
      document.querySelector<HTMLElement>('[data-board-context-row] button:not(:disabled), [data-board-context-row] [tabindex="0"]')?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [editRequest, user.id, sheetId, layout, visible]);

  const unavailable = (index: number) => { const own = paneScreens[index]; return own !== null && !canMountPaneScreen(registry, canOpen, own); };
  const canGrow = dock && sheet.panes.length < MAX_TABS;
  const unverified = (index: number) => paneScreens[index] !== null && readPaneSource(sheet, sheet.panes[index]) === null;
  const duplicateOff = (index: number) => (unavailable(index) ? text.paneUnavailable : emptyIndex === -1 && !canGrow ? text.noEmptyPane : unverified(index) ? text.paneNotReady : null);
  const axes = useEquipmentAxes();
  const signals = paneSignals(registry, canOpen, paneScreens, text.noneValue, axes, lang, t('membershipAsOf'));
  const applyOff = (index: number) => (unavailable(index) ? text.paneUnavailable : !signals[index]?.compared ? text.applyToAllNone : unverified(index) ? text.paneNotReady : null);
  const emptyIndex = firstEmptyPane(sheet);
  const selectionHistory = useRef<{ session: typeof session; revision: number; slotsBySheet: Map<string, string[]> } | null>(null);
  const selectedSlot = sheet.panes[selectedIndex(sheet)];
  const selectedSlotId = selectedSlot?.screen ? selectedSlot.id : undefined;
  useLayoutEffect(() => {
    if (selectionHistory.current?.session !== session || selectionHistory.current.revision !== revision) {
      selectionHistory.current = { session, revision, slotsBySheet: new Map() };
    }
    if (!visible || selectedSlotId === undefined) return;
    const history = selectionHistory.current.slotsBySheet;
    history.set(sheetId, [selectedSlotId, ...(history.get(sheetId) ?? []).filter(id => id !== selectedSlotId)]);
  }, [session, revision, visible, selectedSlotId, sheetId]);

  const insert = (index: number, menu: MenuEntry, source: 'default' | 'current') => {
    const latestSelection = selectionHistory.current;
    const slotId = sheet.panes[index].id;
    void changeSlot(slotId, (freshQuery, canWrite) => {
      let needsDefault = false;
      let dropped = false;
      let moved = false;
      update(b => {
        dropped = false;
        moved = false;
        if (!canWrite()) return b;
        const destination = { menuId: menu.id, params: {}, query: '' };
        const currentSheet = b.sheets.find(candidate => candidate.id === sheetId);
        if (!currentSheet?.panes.some(slot => slot.id === slotId && slot.screen === null) || !canMountPaneScreen(registry, canOpen, destination)) { moved = true; return b; }
        let context: GlobalContext | null = null;
        if (source === 'current') {
          const remembered = latestSelection?.slotsBySheet.get(sheetId) ?? [];
          const candidates = new Set([...remembered, ...currentSheet.panes.map(slot => slot.id)]);
          for (const id of candidates) {
            const slot = currentSheet.panes.find(pane => pane.id === id);
            if (!slot) continue;
            context = readPaneSource(currentSheet, slot);
            if (context !== null) break;
          }
        }
        const query = context === null ? freshQuery : buildQuery(context);
        if (query === null) { needsDefault = true; return b; }
        dropped = source === 'current' && context === null && currentSheet.panes.some(pane => pane.screen !== null);
        return setPane(b, sheetId, slotId, { ...destination, query });
      });
      if (moved) notify(text.boardChanged);
      if (dropped) notify(`${text.inserted(index + 1)}. ${text.conditionsNotCarried}`);
      return needsDefault;
    });
  };

  const shrinkCount = confirmLayout ? droppedPaneCount(sheet, confirmLayout) : 0;
  const cancelShrink = useRef<HTMLButtonElement>(null);
  const selected = selectedIndex(sheet);
  const { rows, columns } = layoutShape(layout);
  const grid = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const guidance = useRef<HTMLElement>(null);
  const allEmpty = paneScreens.every(screen => screen === null);
  // A hidden board measures 0: that is not a narrow window, so neither measurement is taken until it is visible again.
  const height = useGridHeight(panel, guidance, allEmpty, visible);
  const width = useElementWidth(grid, visible);
  const drawn = drawnColumns(columns, width);
  const stacked = drawn !== columns;
  const arrangement = getArrangement(sheet);
  const tracks = effectiveTracks(layout, arrangement, width, height);
  const owner = `${user.id}.${sheetId}.${dock ? 'dock' : layout}`;
  const identity = `${owner}.${stacked}`;
  // The maximize intent belongs to the owner (user, sheet, layout), not to the drawn width: a narrow stacking only hides it, a wide board shows it again.
  const [presentation, setPresentation] = useState<{ identity: string; maximized: number | null; dockMaximized: string | null }>({ identity: owner, maximized: null, dockMaximized: null });
  const [seenIdentity, setSeenIdentity] = useState(identity);
  // Identity changes cancel transient presentation before children commit; no outgoing focus handoff survives.
  if (seenIdentity !== identity) {
    setSeenIdentity(identity);
    if (confirmLayout !== null) setConfirmLayout(null);
    if (editRequest !== 0) setEditRequest(0);
  }
  if (presentation.identity !== owner) setPresentation({ identity: owner, maximized: null, dockMaximized: null });
  const maximized = stacked || presentation.identity !== owner ? null : presentation.maximized;
  const dockMaximized = presentation.identity === owner ? presentation.dockMaximized : null;
  const toggleMaximize = (index: number) => {
    select(index);
    setPresentation({ identity: owner, maximized: maximized === index ? null : index, dockMaximized: null });
  };
  /** The dock renderer's maximize is a group command; the maximized pane is the one the user is working in, so it is selected. */
  const maximizeDock = (paneId: string | null) => {
    const index = paneId === null ? -1 : indexOfPane(sheet, paneId);
    if (index >= 0) select(index);
    setPresentation({ identity: owner, maximized: null, dockMaximized: index >= 0 ? paneId : null });
  };
  /** `칸 추가` (dock): ends a maximize so the new pane, which the model selects, is on screen, and tells the dock which tab to focus. */
  const dockKey = `${user.id}.${sheetId}`;
  const [newPane, setNewPane] = useState<{ id: string; dock: string } | null>(null);
  const addDockPane = () => {
    // The new pane's id is made here, so the dock can be told which tab to focus.
    const made: { id: string | null } = { id: null };
    update(b => {
      const grown = addPane(b, sheetId);
      made.id = grown === b ? null : grown.sheets.find(s => s.id === sheetId)?.panes.at(-1)?.id ?? null;
      return grown;
    });
    if (dockMaximized !== null) maximizeDock(null);
    if (made.id !== null) setNewPane({ id: made.id, dock: dockKey });
  };
  /**
   * The `+` after a group's last tab (docs/16 §4): the picker comes first and cancelling changes nothing. The whole target (user, sheet, anchor pane,
   * the panes of the stored group holding it) is recorded at the press and checked again at the pick; the state sits here, not in the dock, which is
   * rebuilt per sheet and per active tab.
   */
  const [groupAdd, setGroupAdd] = useState<{ userId: string; sheetId: string; anchorId: string; members: string; number: number; notice: string | null } | null>(null);
  const groupAddFocus = useRef<{ trigger: HTMLElement; anchorId: string } | null>(null);
  const groupAddPending = useRef<AbortController | null>(null);
  const groupAdded = useRef(false);
  const openGroupAdd = (anchorId: string, trigger: HTMLElement) => {
    if (sheet.panes.length >= MAX_TABS) { notify(text.groupAddLimit); return; }
    const group = groupHolding(sheet.tree, anchorId);
    if (!group) return;
    groupAddPending.current?.abort();
    groupAddPending.current = null;
    groupAddFocus.current = { trigger, anchorId };
    groupAdded.current = false;
    // The group's number is its lowest pane number, as in the `칸 N 동작` move targets.
    setGroupAdd({ userId: user.id, sheetId, anchorId, members: groupKey(group.panes), number: Math.min(...group.panes.map(id => indexOfPane(sheet, id) + 1)), notice: null });
  };
  const pickInGroup = (menu: MenuEntry) => {
    const target = groupAdd;
    if (!target) return;
    const holder = groupHolding(sheet.tree, target.anchorId);
    if (target.userId !== user.id || target.sheetId !== sheetId || !holder || groupKey(holder.panes) !== target.members) { setGroupAdd(null); notify(text.groupAddGone); return; }
    if (sheet.panes.length >= MAX_TABS) { setGroupAdd(null); notify(text.groupAddLimit); return; }
    const screen = { menuId: menu.id, params: {}, query: '' };
    if (!canMountPaneScreen(registry, canOpen, screen)) { setGroupAdd({ ...target, notice: text.groupAddUnavailable }); return; }
    groupAddPending.current?.abort();
    const pending = new AbortController();
    groupAddPending.current = pending;
    void withDefaultQuery(query => finishGroupAdd(target, menu, query), pending.signal);
  };
  const finishGroupAdd = (target: NonNullable<typeof groupAdd>, menu: MenuEntry, query: string) => {
    const made: { id: string | null } = { id: null };
    let groupPanes: readonly string[] = [];
    update(b => {
      if (!isCurrentGeneration()) return b;
      const live = b.sheets.find(s => s.id === sheetId);
      const group = live && groupHolding(live.tree, target.anchorId);
      if (!group || groupKey(group.panes) !== target.members) return b;
      groupPanes = group.panes;
      const grown = addPaneInGroup(b, sheetId, target.anchorId, { menuId: menu.id, params: {}, query });
      made.id = grown === b ? null : grown.sheets.find(s => s.id === sheetId)?.panes.at(-1)?.id ?? null;
      return grown;
    });
    if (made.id === null) { setGroupAdd(null); notify(text.groupAddGone); return; }
    // A maximized group stays maximized with the new tab, active in it, on screen (docs/16 §4); the dock focuses its tab.
    if (dockMaximized !== null) setPresentation(current => current.dockMaximized !== dockMaximized ? current
      : { identity: owner, maximized: null, dockMaximized: groupPanes.includes(dockMaximized) ? made.id : null });
    groupAdded.current = true;
    setGroupAdd(null);
    setNewPane({ id: made.id, dock: dockKey });
  };
  /** A picker closed without adding: focus goes back to the `+` it came from (rebuilt since, then the one of the group holding the anchor), else the heading. */
  const returnToGroupAdd = () => {
    const mark = groupAddFocus.current;
    groupAddFocus.current = null;
    if (groupAdded.current || !mark) return;
    const plus = mark.trigger.isConnected ? mark.trigger
      : Array.from(document.querySelectorAll<HTMLElement>('[data-board-dock] [data-group-add]')).find(button => button.dataset.groupAdd?.split(' ').includes(mark.anchorId));
    (plus ?? heading.current)?.focus({ preventScroll: true });
  };
  const lastGridFocus = useRef<EventTarget | null>(null);
  const focusPresentation = useRef<{ identity: string; owner: string; index: number; trigger: HTMLElement | null } | null>(null);
  useLayoutEffect(() => {
    if (dock) return;
    const previous = focusPresentation.current;
    const stackingRestore = stacked && previous?.owner === owner && previous.trigger === lastGridFocus.current
      && document.activeElement === document.body;
    const index = maximized ?? (previous !== null && (previous.identity === identity || stackingRestore) ? previous.index : null);
    if (index !== null) {
      const trigger = grid.current?.querySelector<HTMLElement>(`[data-pane-index="${index}"] [data-pane-maximize]`);
      if (trigger && !trigger.closest('[inert], [hidden]')) trigger.focus({ preventScroll: true });
      else {
        const pane = grid.current?.querySelector<HTMLElement>(`[data-pane-index="${index}"]`);
        if (pane && !pane.closest('[inert], [hidden]')) pane.focus({ preventScroll: true });
        else heading.current?.focus({ preventScroll: true });
      }
    }
    focusPresentation.current = maximized === null ? null : { identity, owner, index: maximized,
      trigger: grid.current?.querySelector<HTMLElement>(`[data-pane-index="${maximized}"] [data-pane-maximize]`) ?? null };
  }, [dock, maximized, identity, owner, stacked]);
  useEffect(() => {
    if (dock || maximized === null || !visible) return;
    // Radix handles Escape at document capture; React detail/consumer handlers run before window bubble.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setPresentation({ identity: owner, maximized: null, dockMaximized: null });
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [dock, maximized, owner, visible]);
  const saved = (change: Partial<typeof arrangement>, final = true) => update(b => {
    const current = b.sheets.find(s => s.id === sheetId);
    return current ? setArrangement(b, sheetId, layout, { ...getArrangement(current), ...change }) : b;
  }, { save: final });
  const collapse = (index: number) => saved({ collapsed: arrangement.collapsed.includes(index)
    ? arrangement.collapsed.filter(i => i !== index) : canCollapse(layout, arrangement.collapsed, index) ? [...arrangement.collapsed, index] : arrangement.collapsed });
  const stackedHeights = paneScreens.map((_, i) => PANE_HEADER_HEIGHT + (arrangement.collapsed.includes(i) ? 0 : STACKED_PANE_MIN_HEIGHT - PANE_HEADER_HEIGHT));
  const gridHeight = maximized !== null ? Math.max(height, PANE_HEADER_HEIGHT + PANE_BODY_MIN_HEIGHT)
    : stacked ? stackedHeights.reduce((a, b) => a + b, 0) + GRID_GAP * (paneScreens.length - 1) : tracks.height;
  const panePlacement = (index: number) => {
    if (maximized !== null) return { left: 0, top: 0, width: '100%', height: gridHeight };
    if (stacked) return { left: 0, width: '100%', top: stackedHeights.slice(0, index).reduce((a, b) => a + b + GRID_GAP, 0), height: stackedHeights[index] };
    const column = index % columns;
    const row = Math.floor(index / columns);
    return { left: column === 0 ? 0 : tracks.widths[0] + GRID_GAP,
      top: row === 0 ? 0 : tracks.heights[column][0] + GRID_GAP, width: tracks.widths[column], height: tracks.heights[column][row] };
  };

  /** What both renderers wire for a pane; each adds its own frame and sizing. */
  const paneProps = (index: number): DockPaneProps => {
    const slotId = sheet.panes[index].id;
    return ({
    paneId: paneKey(index), number: index + 1, screen: paneScreens[index], selected: index === selected, Outlet,
    signal: signals[index], hasPrevious: previousAt(sheet, index) !== null, applyAllOff: applyOff(index), duplicateOff: duplicateOff(index), replaceCarries: !unverified(index),
    onSelect: () => select(index), onChange: (next, how) => update(b => editPane(b, sheetId, slotId, next, how)), onLeave, registerCopySource,
    onInsert: (menu, source) => insert(index, menu, source), onClear: () => clearPane(index), onBack: () => update(b => goBackPane(b, sheetId, index)),
    onApplyAll: () => applyToAll(index), onOpenFull: () => openFull(index), onReplace: menu => replaceScreen(index, menu),
    onDuplicate: () => duplicate(index), onEditContext: () => editContext(index),
    });
  };

  // A covered board keeps its state (selection, drafts, drill, scroll) but not its transient UI: menus and dialogs close, and the detail slot is told
  // that the surface owning its registrants is paused (ADR-0088).
  const covered = useContext(DetailPanelFullscreenContext)?.expanded === true;
  return <SurfacePauseScope paused={!visible}><TransientOverlayScope active={visible}><div ref={root} data-board className="@container relative flex h-full min-h-0 flex-col"
    onFocusCapture={event => { if (visible && event.target instanceof HTMLElement && !event.target.closest('[data-board-leave]')) rememberFocus(user.id, event.target); }}>
    <header data-canvas-band className="flex h-[50px] shrink-0 items-center justify-between gap-3 overflow-x-auto border-b border-border-chrome bg-surface-band px-4">
      <div className="flex min-w-0 items-center gap-3">
        {windowed
          ? <h2 data-board-heading ref={heading} tabIndex={-1} className="min-w-28 truncate focus:outline-none text-sm font-semibold text-text-primary">{text.board}</h2>
          : <h1 data-page-heading data-board-heading ref={heading} tabIndex={-1} className="min-w-28 truncate focus:outline-none text-sm font-semibold text-text-primary">{text.board}</h1>}
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="shrink-0" aria-haspopup="dialog" title={text.browserOnly}>
              <HardDrive className="size-3.5 text-text-muted" aria-hidden /><span className="@max-[760px]:sr-only">{text.browserOnly}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" role="dialog" aria-label={text.browserOnly} className="w-72">
            <p className="text-xs text-text-secondary">{text.storageDetails}</p>
          </PopoverContent>
        </Popover>
      </div>
      {dock ? <div className="flex shrink-0 items-center gap-2">
        {!canGrow && <span id="board-add-pane-off" className="text-tiny text-text-muted">{text.paneLimit}</span>}
        <Button type="button" variant="ghost" size="sm" disabled={!canGrow} aria-describedby={canGrow ? undefined : 'board-add-pane-off'} onClick={() => addDockPane()}>{text.addPane}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => update(b => resetTree(b, sheetId))}>{text.defaultLayout}</Button>
      </div> : <div className="flex shrink-0 items-center gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={() => saved(defaultArrangement(layout))}>{text.resetSize}</Button>
      {/* Focus-only arrows: choosing a layout can drop panes behind a confirmation, so browsing must not choose (#2552). */}
      <ToggleGroup type="single" appearance="filter" aria-label={text.layout} value={layout} arrowSelects={false} onValueChange={value => { if (value) requestLayout(value as BoardLayout); }}>
        {BOARD_LAYOUTS.map(option => <ToggleGroupItem key={option} value={option} size="sm" appearance="selected-filter" aria-label={text.layoutOption(option)}>{option.replace('x', '×')}</ToggleGroupItem>)}
      </ToggleGroup>
      </div>}
      {(onMinimize || onFloat || onClose) && <div data-board-leave className="flex shrink-0 items-center gap-1 border-l border-border-subtle pl-2">
        {onFloat && <Button type="button" variant="ghost" size="sm" title={text.floatWindow} onClick={onFloat}><AppWindow className="size-3.5" aria-hidden /><span className="@max-[760px]:sr-only">{text.floatWindow}</span></Button>}
        {onMinimize && <Button type="button" variant="ghost" size="sm" title={text.minimize} onClick={onMinimize}><Minus className="size-3.5" aria-hidden /><span className="@max-[760px]:sr-only">{text.minimize}</span></Button>}
        {onClose && <>
          <Button type="button" variant="ghost" size="sm" title={text.closeBoard} aria-describedby={closeHint} onClick={onClose}><X className="size-3.5" aria-hidden /><span className="@max-[760px]:sr-only">{text.closeBoard}</span></Button>
          <span id={closeHint} className="sr-only">{text.closeHint}</span>
        </>}
      </div>}
    </header>
    {/* Below the preserved header, an expanded detail covers the board's own body (Context bar, panes, sheet tabs): make it inert like PlatformPage does for a menu body. */}
    <div data-board-body className="contents" inert={covered || undefined}>
    <PaneQueryDraftProvider key={sheetId} screens={Object.fromEntries(paneScreens.map((screen, index) => [paneKey(index), screen]))}>
    <QueryBarExtensionsProvider>
    <BoardContextBar key={paneKey(selected)} paneId={paneKey(selected)} number={selected + 1} screen={paneScreens[selected]} onChange={(next, how) => update(b => editPane(b, sheetId, sheet.panes[selected].id, next, how))} onLeave={onLeave} />
    <div ref={panel} id={PANEL_ID} role="tabpanel" aria-labelledby={`board-tab-${sheetId}`} className={cn('min-h-0 flex-1 overflow-auto p-3', dock && 'flex flex-col')}>
      {allEmpty && <section ref={guidance} aria-label={text.emptyGuidanceTitle} className="mb-3 rounded-md border border-border-subtle bg-surface-card px-4 py-3">
        <h2 className="text-sm font-semibold text-text-primary">{text.emptyGuidanceTitle}</h2>
        <p className="mt-1 text-xs text-text-secondary">{text.sheetGuidance}</p>
        <p className="text-xs text-text-secondary">{text.paneGuidance}</p>
      </section>}
      {dock ? <div className="relative min-h-(--dock-min) flex-1" style={{ '--dock-min': `${STACKED_PANE_MIN_HEIGHT}px` } as CSSProperties}>
        <div className="absolute inset-0">
          <BoardDock key={dockKey} sheet={sheet} update={update} paneProps={paneProps} onSelect={select} onClear={clearPane} onClosePane={closeEmptyPane}
            maximizedPaneId={dockMaximized} onMaximizedChange={maximizeDock} newPane={newPane?.dock === dockKey ? newPane : null} onNewPaneHandled={() => { setNewPane(null); }} heading={heading}
            onAddInGroup={openGroupAdd} groupAddOff={!canGrow} />
        </div>
      </div> : <div ref={grid} onFocusCapture={event => { lastGridFocus.current = event.target; }}
        onBlurCapture={event => { if (event.relatedTarget) lastGridFocus.current = event.relatedTarget; }} data-board-grid data-columns={drawn} data-rows={rows} style={{ '--board-height': `${gridHeight}px` } as CSSProperties} className="relative h-(--board-height)">
        {paneScreens.map((screen, index) => <BoardPane key={`${user.id}.${paneKey(index)}`} {...paneProps(index)}
          placement={panePlacement(index)} hidden={maximized !== null && maximized !== index} collapsed={arrangement.collapsed.includes(index)} maximized={maximized === index}
          sizing={paneScreens.length >= 2} canMaximize={!stacked} collapseOff={maximized !== null ? text.maximizedCollapseOff : !arrangement.collapsed.includes(index) && !canCollapse(layout, arrangement.collapsed, index) ? text.lastExpanded : null}
          onCollapse={() => collapse(index)} onMaximize={() => toggleMaximize(index)} />)}
        {!stacked && maximized === null && columns === 2 && <PaneSplitter key={`${identity}.columns`} label={text.columnSize} controls={`board-pane-${paneKey(0)}`}
          value={tracks.widths[0] / (tracks.widths[0] + tracks.widths[1]) * 100} bounds={tracks.columnBounds} extent={tracks.widths[0] + tracks.widths[1]}
          placement={{ left: tracks.widths[0], top: 0, width: GRID_GAP, height: tracks.height }} onChange={(values, final) => saved({ columns: values }, final)} />}
        {!stacked && maximized === null && rows === 2 && Array.from({ length: columns }, (_, c) => !arrangement.collapsed.includes(c) && !arrangement.collapsed.includes(c + columns)
          ? <PaneSplitter key={`${identity}.rows.${c}`} horizontal label={text.rowSize(c + 1, c + columns + 1)} controls={`board-pane-${paneKey(c)}`}
            value={tracks.heights[c][0] / (tracks.height - GRID_GAP) * 100} bounds={tracks.rowBounds[c]} extent={tracks.height - GRID_GAP}
            placement={{ left: c === 0 ? 0 : tracks.widths[0] + GRID_GAP, top: tracks.heights[c][0], width: tracks.widths[c], height: GRID_GAP }}
            onChange={(values, final) => saved({ rows: arrangement.rows.map((r, i) => i === c ? values : r) }, final)} /> : null)}
      </div>}
    </div>
    </QueryBarExtensionsProvider>
    </PaneQueryDraftProvider>
    <SheetTabs sheets={board.sheets} activeId={sheetId} panelId={PANEL_ID}
      onSwitch={id => { if (id !== sheetId) onSheetChange(id); }} onAdd={addNewSheet}
      onCopyContext={copyContext}
      onRename={(id, name) => update(b => renameSheet(b, id, name))} onMove={(id, to) => update(b => moveSheet(b, id, to))} onDelete={deleteSheet} />
    </div>
    {dock && <PanePicker open={groupAdd !== null} title={text.groupAddTitle(groupAdd?.number ?? 1)} notice={groupAdd?.notice}
      onOpenChange={open => {
        if (open) return;
        groupAddPending.current?.abort();
        setGroupAdd(null);
      }} onPick={pickInGroup}
      onCloseAutoFocus={event => { event.preventDefault(); returnToGroupAdd(); }} />}
    <AlertDialog open={confirmLayout !== null} onOpenChange={open => { if (!open) setConfirmLayout(null); }}>
      <AlertDialogContent role="alertdialog" onOpenAutoFocus={event => { event.preventDefault(); cancelShrink.current?.focus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{text.shrinkTitle(shrinkCount)}</AlertDialogTitle>
          <AlertDialogDescription>{text.shrinkBody}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelShrink} onClick={() => setConfirmLayout(null)}>{text.cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={() => { const next = confirmLayout; setConfirmLayout(null); if (next) applyLayout(next); }}>{text.shrinkConfirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div></TransientOverlayScope></SurfacePauseScope>;
}
