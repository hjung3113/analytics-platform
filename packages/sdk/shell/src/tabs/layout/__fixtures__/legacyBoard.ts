import { gridOf } from '../grid';
import type { Sheet, TabLayoutDoc } from '../model';
import { migrateV1, type BoardV1, type SheetV1 } from '../migrate';

/**
 * Legacy-board fixtures describe a board the way it was stored before the Dockview layout (a grid layout, pane arrays by pane number),
 * so migration and storage tests can build V1 values and compare migrated V2 documents back in V1 terms.
 */
export const V1_KEY = 'platform:board:u1';
export const V2_KEY = 'platform:board:v2:u1';

export const legacySheet = (id: string, over: Partial<SheetV1> = {}): SheetV1 => ({ id, name: id, layout: '1x1', selected: 0, panes: [null], ...over });
export const legacyBoard = (sheets: SheetV1[], active = sheets[0].id): BoardV1 => ({ v: 1, activeSheetId: active, sheets });

/** The V2 layout document a legacy V1 board description migrates to. */
export const v2Doc = (board: BoardV1): TabLayoutDoc => {
  const migrated = migrateV1(board);
  if (migrated === null) throw new Error('fixture: a V1 board description always migrates');
  return migrated;
};
/** One V2 sheet from a legacy V1 sheet description. */
export const v2Sheet = (id: string, over: Partial<SheetV1> = {}): Sheet => v2Doc(legacyBoard([legacySheet(id, over)])).sheets[0];

export function toLegacySheet(sheet: Sheet): SheetV1 {
  const previous = sheet.panes.map(p => p.previous);
  return {
    ...(sheet.gridMemory ? { arrangement: sheet.gridMemory } : {}), id: sheet.id, name: sheet.name, layout: gridOf(sheet).layout, selected: Math.max(0, sheet.panes.findIndex(p => p.id === sheet.selectedPaneId)), panes: sheet.panes.map(p => p.screen),
    ...(previous.some(p => p !== null) ? { previous } : {}),
  };
}
export const toLegacy = (doc: TabLayoutDoc): BoardV1 => ({ v: 1, activeSheetId: doc.activeSheetId, sheets: doc.sheets.map(toLegacySheet) });
