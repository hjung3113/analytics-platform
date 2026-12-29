import { describe, expect, it } from 'vitest';
import { heightAt, LIMIT } from '../../../dock/engine/rowLimit';
import type { FreeGroup, StackRow } from '../../../dock/engine/tree';
import { answerRow, clampRow, drawnPx, drawnRows, fitFromStack, keepRowPx, layoutForDisplay, raiseRow } from '../rows';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const node: FreeGroup = { type: 'group', panels: ['a'], active: 'a' };
const spec: WorkspaceSpec = {
  panelIds: ['a'],
  primaryId: 'a',
  presets: [{ id: 'default', layout: node }],
  initialPreset: 'default',
  initialMode: 'stack',
};
const ctx: Ctx = { spec, viewport: { visible: 400, fitBaseline: 400, oneRow: 400 } };
const storedRow: StackRow = { node, px: 700, [LIMIT]: 400 };
const storedState: WorkspaceState = {
  version: 2,
  preset: 'default',
  layout: { mode: 'stack', rows: [storedRow] },
};

// Held by `ap-tsc --noEmit`: every `@ts-expect-error` must catch a real type error.
export function _rowHeightTypeContract(row: StackRow, state: WorkspaceState) {
  const height = heightAt(row, 400);
  // @ts-expect-error heightAt returns DrawnPx, which cannot be stored in StackRow.px
  const badHeightRow: StackRow = { node, px: height };
  // @ts-expect-error heightAt returns DrawnPx, which cannot be passed to answerRow
  answerRow(row, height, ctx);
  // @ts-expect-error heightAt returns DrawnPx, which cannot be passed to raiseRow
  raiseRow(row, height, [row], ctx);
  // @ts-expect-error heightAt returns DrawnPx, which cannot be passed to keepRowPx
  keepRowPx(height, node, spec);
  // @ts-expect-error heightAt returns DrawnPx, which cannot be stored in sharedRows[].height
  const badSharedFromHeight: WorkspaceState = { ...state, sharedRows: { s: { height } } };
  // @ts-expect-error heightAt returns DrawnPx, which cannot be stored in preferredSeen
  const badSeenFromHeight: WorkspaceState = { ...state, preferredSeen: { a: height } };

  const drawn = drawnPx(row, spec, 400);
  if (drawn !== undefined) {
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be stored in StackRow.px
    const badDrawnRow: StackRow = { node, px: drawn };
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be passed to answerRow
    answerRow(row, drawn, ctx);
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be passed to raiseRow
    raiseRow(row, drawn, [row], ctx);
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be passed to keepRowPx
    keepRowPx(drawn, node, spec);
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be stored in sharedRows[].height
    const badSharedFromDrawn: WorkspaceState = { ...state, sharedRows: { s: { height: drawn } } };
    // @ts-expect-error drawnPx returns DrawnPx, which cannot be stored in preferredSeen
    const badSeenFromDrawn: WorkspaceState = { ...state, preferredSeen: { a: drawn } };
    void [badDrawnRow, badSharedFromDrawn, badSeenFromDrawn];
  }

  const displayed = layoutForDisplay(state, ctx, 400);
  // @ts-expect-error layoutForDisplay returns DrawnLayout, which cannot be stored as WorkspaceState.layout
  const badLayoutState: WorkspaceState = { ...state, layout: displayed };
  // @ts-expect-error layoutForDisplay returns DrawnLayout, which cannot be stored as WorkspaceState.wholeLayout
  const badWholeState: WorkspaceState = { ...state, wholeLayout: displayed };

  const displayRows = drawnRows([row], spec, 400);
  // @ts-expect-error drawnRows returns DrawnRow[], which cannot be stored as StackRow[]
  const badRows: StackRow[] = displayRows;

  // @ts-expect-error a drawn height is not the height a resize asks for
  const badResize: Command = { type: 'resizeRow', index: 0, px: height };
  // @ts-expect-error a drawn height is not the height a resize in the dock asks for
  const badDockResize: Command = { type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [height] } };
  // @ts-expect-error a drawn height is no declared preference of a row
  const badPreferred: WorkspaceSpec = { ...spec, rowPreferred: () => height };
  // @ts-expect-error a drawn height is no declared preference of a panel
  const badPreferredHeights: WorkspaceSpec = { ...spec, preferredHeights: new Map([['a', height]]) };

  // Accepted: plain numbers and another row's stored px.
  const resize: Command = { type: 'resizeRow', index: 0, px: 500 };
  const plainRow: StackRow = { node, px: 500 };
  const copiedRow: StackRow = { node, px: row.px };
  answerRow(row, 500, ctx);
  raiseRow(row, 500, [row], ctx);
  keepRowPx(500, node, spec);
  clampRow(500, node, ctx);
  if (row.px !== undefined) {
    answerRow(row, row.px, ctx);
    raiseRow(row, row.px, [row], ctx);
    keepRowPx(row.px, node, spec);
    clampRow(row.px, node, ctx);
    const okState: WorkspaceState = {
      ...state,
      sharedRows: { fromRow: { height: row.px }, plain: { height: 500 } },
      preferredSeen: { fromRow: row.px, plain: 500 },
    };
    void okState;
  }

  // Accepted: reading drawn heights for proportions.
  fitFromStack(displayRows);
  fitFromStack([row]);

  void [badHeightRow, badSharedFromHeight, badSeenFromHeight, badLayoutState, badWholeState, badRows, badResize, badDockResize, badPreferred, badPreferredHeights, resize, plainRow, copiedRow];
}

describe('row height types', () => {
  it('draws a limited row lower than its stored height without changing the stored height', () => {
    const displayed = layoutForDisplay(storedState, ctx, 400);
    expect(displayed.mode).toBe('stack');
    if (displayed.mode === 'stack') {
      expect(displayed.rows.map(({ px }) => px)).toEqual([400]);
    }
    expect(storedState.layout.mode).toBe('stack');
    if (storedState.layout.mode === 'stack') {
      expect(storedState.layout.rows.map(({ px }) => px)).toEqual([700]);
    }
  });
});
