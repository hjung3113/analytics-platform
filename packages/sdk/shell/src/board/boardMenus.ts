import type { Registry } from '@ap/kernel';
import { successorScreen, type PaneScreen } from '@ap/kernel/host';
import type { Board } from './boardTypes';

export { admitPaneScreen, canMountPaneScreen, hasPaneAddress as hasAddress } from '@ap/kernel/host';

/** The board with every pane screen (and the screen `뒤로` returns to) of a retired id moved to its successor; the same board when none is. */
export function boardWithSuccessors(registry: Registry, board: Board): Board {
  const move = (screen: PaneScreen | null) => (screen === null ? null : successorScreen(registry, screen));
  if (!board.sheets.some(sheet => sheet.panes.some(slot => move(slot.screen) !== slot.screen || move(slot.previous) !== slot.previous))) return board;
  return { ...board, sheets: board.sheets.map(sheet => ({ ...sheet, panes: sheet.panes.map(slot => ({ ...slot, screen: move(slot.screen), previous: move(slot.previous) })) })) };
}
