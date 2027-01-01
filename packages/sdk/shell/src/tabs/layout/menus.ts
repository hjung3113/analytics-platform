import type { Registry } from '@ap/kernel';
import { successorScreen, type PaneScreen } from '@ap/kernel/host';
import type { TabLayoutDoc } from './types';

export { admitPaneScreen, hasPaneAddress as hasAddress } from '@ap/kernel/host';

/** The layout document with every pane screen (and the screen `뒤로` returns to) of a retired id moved to its successor; the same document when none is. */
export function layoutWithSuccessors(registry: Registry, doc: TabLayoutDoc): TabLayoutDoc {
  const move = (screen: PaneScreen | null) => (screen === null ? null : successorScreen(registry, screen));
  if (!doc.sheets.some(sheet => sheet.panes.some(slot => move(slot.screen) !== slot.screen || move(slot.previous) !== slot.previous))) return doc;
  return { ...doc, sheets: doc.sheets.map(sheet => ({ ...sheet, panes: sheet.panes.map(slot => ({ ...slot, screen: move(slot.screen), previous: move(slot.previous) })) })) };
}
