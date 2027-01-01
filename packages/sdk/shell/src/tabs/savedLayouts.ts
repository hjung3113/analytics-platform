import type { Registry } from '@ap/kernel';
import type { PaneScreen } from '@ap/kernel/host';
import { groupsOf, reconcileSelection } from './layout/dockTree';
import { layoutWithSuccessors } from './layout/menus';
import { layoutVersionFor, MAX_SHEETS, newSheet, removeSheet, renameSheet, restoreSheet, samePane, sameSheet, selectedAs, type PaneSlot, type RemovedSheet, type Sheet, type TabLayoutDoc } from './layout/model';
import { commitTabLayoutSession, readTabLayoutSession } from './layout/session';
import type { StorageNotice } from './layout/store';
import { dockSheetOf, linkOf, projectionOf, sameProjection, sameTree, sheetFromTab, tabProjection, withLink, type LayoutLink, type LiveTabs, type Projection } from './liveTabs';
import { hasRemoved, listNow, openTabOf, removedBeyond, type HasMenu, type TabsState } from './tabMoves';

/**
 * Saved layouts (#4523): a layout is a sheet of the saved Board, and a tab is linked to the one it was opened from or saved as (`LayoutLink`). This file
 * decides what a save, a rename, a delete and their undo write; `planMove` decides what opening one does. The table of both is `__tests__/layoutTable.ts`.
 */
type Link = Omit<LayoutLink, 'tab'>;
/** What puts a change back, as long as the sheet is as that change left it. `link`: the one the tab had before. */
export type LayoutUndo =
  | { of: 'save'; tab: string; link: Link | null; before: Sheet; after: Sheet }
  | { of: 'save-as'; tab: string; link: Link | null; after: Sheet }
  /** `alike`: the sheets that shared its name already then. `active`: the active sheet that the delete left. */
  | { of: 'delete'; removed: RemovedSheet; alike: readonly string[]; active: string };
export type LayoutAction =
  /** Both take the shown tab. */
  | { do: 'save' } | { do: 'save-as'; name: string }
  | { do: 'rename'; id: string; name: string } | { do: 'delete'; id: string }
  | { do: 'undo'; step: LayoutUndo };
/**
 * Why nothing was written. `needs-name`: the tab has no layout to save over. `conflict`: another window, or the board, changed the layout since the tab saw
 * it. `changed`: the same for an undo. `removed`: the layout has a screen whose menu the app no longer has, which the tab does not show and a save over it would drop. `gone`: the
 * sheet is no longer there. `nothing`: no menu is shown.
 */
type Refusal = 'unchanged' | 'nothing' | 'needs-name' | 'blank' | 'duplicate' | 'full' | 'conflict' | 'removed' | 'gone' | 'changed';
type Change = { board: TabLayoutDoc; list?: LayoutAnswer['list']; undo?: LayoutUndo };
/** `newer`: the Board was saved by a newer build, so this one never writes it. `failed`: the browser refused. `list`: the live tabs then, from the ones there are. */
export type LayoutAnswer = { answer: 'saved' | Refusal | 'newer' | 'failed'; list: (held: LiveTabs | null) => LiveTabs | null; undo: LayoutUndo | null };

const sheetIn = (board: TabLayoutDoc, id: string | undefined) => board.sheets.find(sheet => sheet.id === id);
const named = (sheets: readonly Sheet[], name: string) => sheets.filter(sheet => sheet.name.trim() === name.trim());
/** The sheet is what a change left, with the previous screen of each pane, which an undo would drop. A click on a pane or a tab of the board says nothing. */
const isStill = (board: TabLayoutDoc, after: Sheet) => {
  const now = sheetIn(board, after.id);
  return now !== undefined && sameSheet(selectedAs(now, after), after) && now.panes.every((pane, i) => samePane(pane.previous, after.panes[i].previous));
};
/** `next` in the place of sheet `id`, selected if that one was. */
const replaced = (board: TabLayoutDoc, next: Sheet, id = next.id): TabLayoutDoc => {
  const sheets = board.sheets.map(sheet => (sheet.id === id ? next : sheet));
  return { ...board, v: layoutVersionFor(sheets), activeSheetId: board.activeSheetId === id ? next.id : board.activeSheetId, sheets };
};

/** The layout of an open tab; null without a link and when the sheet is gone. `elsewhere`: it is neither what the tab saw nor what the tab shows. */
export function layoutOfTab(tabs: LiveTabs, id: string, board: TabLayoutDoc): { sheet: Sheet; changed: boolean; elsewhere: boolean } | null {
  const link = linkOf(tabs, id);
  const [tab, sheet] = [sheetIn(tabs.board, id), sheetIn(board, link?.sheet)];
  if (!link || !tab || !sheet) return null;
  const saved = projectionOf(sheet);
  const changed = !sameProjection(saved, tabProjection(tab));
  return { sheet, changed, elsewhere: changed && !sameProjection(saved, link.seen) };
}

function mergeSlot(pane: PaneSlot, screen: PaneScreen, slot: PaneSlot | undefined): PaneSlot {
  if (slot?.screen && samePane(slot.screen, screen)) return { ...pane, screen: slot.screen, previous: slot.previous };
  return { ...pane, screen, previous: slot?.screen && slot.screen.menuId !== screen.menuId ? slot.screen : slot?.previous ?? null };
}

/** The ids of the panes that hold a screen, in the order the arrangement draws them. */
const placesOf = ({ panes, tree }: Sheet) => groupsOf(tree).flatMap(group => group.panes).filter(id => panes.some(pane => pane.id === id && pane.screen)).join('\n');

/** `before` with what the tab shows. One screen and a plain pair go into the stored panes by their order, any other arrangement by pane id. A stored empty pane stays only while the arrangement is unchanged. */
function overwritten(before: Sheet, shown: Sheet, seen: Projection): Sheet {
  const was = projectionOf(before);
  if (!was.tree && !seen.tree && dockSheetOf(before) === null && dockSheetOf(shown) === null) {
    const kept = before.panes.filter(({ screen }) => screen);
    const fits = was.screens.length === seen.screens.length && was.share === seen.share;
    const after = fits ? before : sheetFromTab(shown, before.id, before.name);
    let at = 0;
    const selected = kept.findIndex(({ id }) => id === before.selectedPaneId);
    return { ...after, selectedPaneId: fits ? before.selectedPaneId : after.panes.at(Math.max(selected, 0))?.id ?? after.selectedPaneId, panes: after.panes.map(pane => {
      if (fits && !pane.screen) return pane;
      const [screen, slot] = [seen.screens[at], kept.at(at)];
      at += 1;
      return mergeSlot(pane, screen, slot);
    }) };
  }

  // The trees name panes by number, so the panes' ids say whether each one still has its place.
  const next = sheetFromTab(shown, before.id, before.name);
  if (sameTree(was.tree, seen.tree) && was.share === seen.share && placesOf(before) === placesOf(next)) {
    const byId = new Map(next.panes.map(({ id, screen }) => [id, screen]));
    return { ...before, panes: before.panes.map(pane => {
      const screen = byId.get(pane.id);
      return screen ? mergeSlot(pane, screen, pane) : pane;
    }) };
  }

  const beforeById = new Map(before.panes.map(p => [p.id, p]));
  const selectedPaneId = next.panes.some(p => p.id === before.selectedPaneId) ? before.selectedPaneId : next.panes[0].id;
  return reconcileSelection({
    ...next,
    selectedPaneId,
    panes: next.panes.map(pane => (pane.screen ? mergeSlot(pane, pane.screen, beforeById.get(pane.id)) : pane)),
  });
}

function planSave(board: TabLayoutDoc, state: TabsState, name: string | null, hasMenu: HasMenu): Change | Refusal {
  const { tab, screens } = state.shown;
  const now = listNow(state);
  const shown = sheetIn(now.board, tab);
  if (!shown || screens.length === 0) return 'nothing';
  const seen = tabProjection(shown);
  const link = linkOf(now, tab);
  const linked = (sheet: string): LayoutAnswer['list'] => held => withLink(held ?? now, tab, { sheet, seen });
  if (name === null) {
    const layout = layoutOfTab(now, tab, board);
    if (!link || !layout) return 'needs-name';
    if (!layout.changed) return 'unchanged';
    if (removedBeyond(projectionOf(layout.sheet).screens, seen.screens, hasMenu)) return 'removed';
    if (layout.elsewhere) return 'conflict';
    const { sheet: before } = layout;
    const after = overwritten(before, shown, seen);
    return { board: replaced(board, after), list: linked(after.id), undo: { of: 'save', tab, link, before, after } };
  }
  if (name.trim() === '') return 'blank';
  if (named(board.sheets, name).length > 0) return 'duplicate';
  // Always a new id: another window may still have a tab linked to a layout that stood here before.
  const after = sheetFromTab(shown, newSheet('', new Set(board.sheets.map(({ id }) => id))).id, name.trim());
  if (board.sheets.length >= MAX_SHEETS) {
    const empty = board.sheets.find(sheet => sheet.panes.every(({ screen }) => screen === null));
    if (!empty) return 'full';
    return { board: replaced(board, after, empty.id), list: linked(after.id), undo: { of: 'save', tab, link: link ?? null, before: empty, after } };
  }
  const sheets = [...board.sheets, after];
  return { board: { ...board, v: layoutVersionFor(sheets), sheets }, list: linked(after.id), undo: { of: 'save-as', tab, link: link ?? null, after } };
}

function planUndo(board: TabLayoutDoc, step: LayoutUndo, prefix: string): Change | Refusal {
  if (step.of === 'delete') {
    const { removed: { sheet }, alike, active } = step;
    const back = restoreSheet(board, step.removed);
    // Another sheet was selected since.
    const selected = board.activeSheetId !== active && back?.sheets.some(({ id }) => id === board.activeSheetId);
    return back && named(back.sheets, sheet.name).every(({ id }) => id === sheet.id || alike.includes(id)) ? { board: selected ? { ...back, activeSheetId: board.activeSheetId } : back } : 'changed';
  }
  const { tab, link, after } = step;
  if (!isStill(board, after)) return 'changed';
  // With the link comes what the tab had seen, so it can save over the earlier sheet again. A tab linked to another layout since keeps that one.
  const list: LayoutAnswer['list'] = held => (held && linkOf(held, tab)?.sheet === after.id ? withLink(held, tab, link) : held);
  if (step.of === 'save') {
    const now = sheetIn(board, after.id);
    return { board: replaced(board, now ? selectedAs(step.before, now) : step.before, after.id), list };
  }
  const without = removeSheet(board, after.id, prefix);
  return without ? { board: without.doc, list } : 'changed';
}

/** `prefix` names an empty sheet. */
type Place = { prefix: string; hasMenu: HasMenu; registry: Registry };

/** Typed saved-board read shared by the layouts list and the legacy `/board` redirect. */
export type SavedBoardRead = { board: TabLayoutDoc; storageNotice: StorageNotice | null; unreadable: boolean };

/** Reads the saved Board and its storage outcome, with retired menu ids moved to their successors. */
export const readSavedBoardOutcome = (userId: string, prefix: string, registry: Registry): SavedBoardRead => {
  const session = readTabLayoutSession(userId, prefix);
  return { board: layoutWithSuccessors(registry, session.doc), storageNotice: session.notice, unreadable: session.unreadable };
};

/** Reads the saved Board for tabs with retired menu ids moved to their successors. */
export const readSavedBoard = (userId: string, prefix: string, registry: Registry): TabLayoutDoc =>
  readSavedBoardOutcome(userId, prefix, registry).board;

/** What `action` makes of the Board as it is stored now, or why it makes nothing. */
function planLayout(board: TabLayoutDoc, state: TabsState, action: LayoutAction, { prefix, hasMenu }: Place): Change | Refusal {
  switch (action.do) {
    case 'save': return planSave(board, state, null, hasMenu);
    case 'save-as': return planSave(board, state, action.name, hasMenu);
    case 'rename': {
      const sheet = sheetIn(board, action.id);
      if (!sheet) return 'gone';
      if (action.name.trim() === '') return 'blank';
      if (action.name.trim() === sheet.name.trim()) return 'unchanged';
      return named(board.sheets, action.name).length > 0 ? 'duplicate' : { board: renameSheet(board, sheet.id, action.name) };
    }
    case 'delete': {
      const result = removeSheet(board, action.id, prefix);
      if (!result) return 'gone';
      const { sheet } = result.removed;
      return { board: result.doc, undo: { of: 'delete', active: result.doc.activeSheetId, removed: result.removed, alike: named(board.sheets, sheet.name).flatMap(({ id }) => (id === sheet.id ? [] : id)) } };
    }
    case 'undo': return planUndo(board, action.step, prefix);
  }
}

/** Carries `action` out on the person's saved Board: written, or nothing is changed and the answer says why. */
export function changeLayouts({ userId, registry, ...place }: Place & { userId: string }, state: TabsState, action: LayoutAction): LayoutAnswer {
  const made: { plan: Change | Refusal } = { plan: 'unchanged' };
  const outcome = commitTabLayoutSession(userId, place.prefix, board => {
    const projected = layoutWithSuccessors(registry, board);
    made.plan = planLayout(projected, state, action, { ...place, registry });
    if (typeof made.plan === 'string') return board;
    const rawById = new Map(board.sheets.map(sheet => [sheet.id, sheet]));
    const projectedById = new Map(projected.sheets.map(sheet => [sheet.id, sheet]));
    const sheets = made.plan.board.sheets.map(sheet => (projectedById.get(sheet.id) === sheet ? (rawById.get(sheet.id) ?? sheet) : sheet));
    return { ...made.plan.board, v: layoutVersionFor(sheets), sheets };
  });
  const { plan } = made;
  const refused = (answer: LayoutAnswer['answer']): LayoutAnswer => ({ answer, list: held => held, undo: null });
  if (outcome === 'newer' || outcome === 'failed') return refused(outcome);
  return typeof plan === 'string' ? refused(plan) : { answer: 'saved', list: plan.list ?? (held => held), undo: plan.undo ?? null };
}

/** `tab`: the open tab linked to it, and whether that one is `changed`. `removed`: one of its screens is of a menu that is gone; `opens`: another one is not, so it can be opened. */
export type LayoutItem = { id: string; name: string; screens: readonly PaneScreen[]; tab: string | null; changed: boolean; opens: boolean; removed: boolean };
/** The layouts of the Board in its order. A sheet without a screen is none. */
export const layoutList = (board: TabLayoutDoc, tabs: LiveTabs | null, hasMenu: HasMenu, canFirst: HasMenu = hasMenu): LayoutItem[] => board.sheets.flatMap(sheet => {
  const { screens } = projectionOf(sheet);
  if (screens.length === 0) return [];
  const tab = tabs && openTabOf(tabs, sheet.id, screens, hasMenu, canFirst);
  return { id: sheet.id, name: sheet.name, screens, tab: tab ?? null, changed: !!tab && layoutOfTab(tabs, tab, board)?.changed === true, opens: screens.some(canFirst), removed: hasRemoved(screens, hasMenu) };
});

/** `name`, or with the smallest number that no sheet has yet: `name (2)`. */
export function unusedName(sheets: readonly Sheet[], name: string): string {
  const base = name.trim();
  let next = base;
  for (let n = 2; named(sheets, next).length > 0; n += 1) next = `${base} (${n})`;
  return next;
}
