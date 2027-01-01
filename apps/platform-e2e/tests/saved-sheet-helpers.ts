import type { Locator, Page } from '@playwright/test';
import { expect } from './origin-guard';
import { signInAs, type Role } from './support';

export type SheetScreen = { menuId: string; params: Record<string, string>; query: string };
export type SheetPane = { id: string; previous: SheetScreen | null; screen: SheetScreen | null };
export type SheetNode =
  | { type: 'group'; panes: string[]; active: string }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: SheetNode[] };
export type SavedSheet = { id: string; name: string; panes: SheetPane[]; selectedPaneId: string; tree: SheetNode };
export type SavedBoard = { v: 2 | 3; activeSheetId: string; sheets: SavedSheet[] };

export const sheetScreen = (menuId: string, query: string, params: Record<string, string> = {}): SheetScreen => ({
  menuId,
  params,
  query: query.startsWith('?') || query === '' ? query : `?${query}`,
});

export const sheetGroup = (...panes: string[]): SheetNode => ({ type: 'group', panes, active: panes[0]! });

export const sheetSplit = (dir: 'row' | 'column', children: SheetNode[], sizes?: number[]): SheetNode => ({
  type: 'branch',
  dir,
  sizes: sizes ?? children.map(() => 100 / children.length),
  children,
});

export function savedSheet(
  id: string,
  name: string,
  screens: (SheetScreen | null)[],
  options: { tree?: SheetNode; selectedPaneId?: string } = {},
): SavedSheet {
  const panes: SheetPane[] = screens.map((screen, index) => ({ id: `p${index}`, previous: null, screen }));
  const tree = options.tree ?? (panes.length === 1
    ? sheetGroup('p0')
    : sheetSplit('row', panes.map(pane => sheetGroup(pane.id))));
  return { id, name, panes, selectedPaneId: options.selectedPaneId ?? panes[0]!.id, tree };
}

export function savedBoardKey(role: Role = 'engineer') {
  return `platform:board:v2:${role}`;
}

export function buildSavedBoard(sheets: SavedSheet[], activeSheetId = sheets[0]!.id): SavedBoard {
  const maxPanes = Math.max(...sheets.map(sheet => sheet.panes.length));
  return { v: maxPanes > 4 ? 3 : 2, activeSheetId, sheets };
}

/** Seeds saved layouts into `platform:board:v2:<role>` once per browser session (if not already present). */
export async function seedSavedSheets(
  page: Page,
  sheets: SavedSheet[],
  options: { role?: Role; activeSheetId?: string; signIn?: boolean } = {},
) {
  const role = options.role ?? 'engineer';
  if (options.signIn !== false) await signInAs(page, role);
  const key = savedBoardKey(role);
  const value = JSON.stringify(buildSavedBoard(sheets, options.activeSheetId ?? sheets[0]!.id));
  await page.addInitScript(({ storageKey, payload }) => {
    if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, payload);
  }, { storageKey: key, payload: value });
  return { key, value };
}

/**
 * Opens a saved layout at its old address and waits for `content`, the first thing the test needs. Several screens load their code and draw their charts
 * at once here, which took a CI runner just over its usual 5 s (#4523), so the first content has a longer wait there. What follows keeps the usual one.
 */
export async function openSavedSheet(page: Page, sheetId: string, content: Locator) {
  await page.goto(`/board?sheet=${sheetId}`);
  await expect(content).toBeVisible(process.env.CI ? { timeout: 20_000 } : undefined);
}

/** A 2×2 tree of p0/p1 on the top row and p2/p3 on the bottom row. */
export const twoByTwoTree = (): SheetNode => sheetSplit('column', [
  sheetSplit('row', [sheetGroup('p0'), sheetGroup('p1')]),
  sheetSplit('row', [sheetGroup('p2'), sheetGroup('p3')]),
]);

/** Locates a pane card in a multi-screen tab: `0` is `#platform-main`, `n > 0` is `#platform-side-p<n>`. */
export const tabPane = (page: Page, index: number) =>
  page.locator(index === 0 ? '#platform-main' : `#platform-side-p${index}`);
