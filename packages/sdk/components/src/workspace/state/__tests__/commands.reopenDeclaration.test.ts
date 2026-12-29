import { expect, it } from 'vitest';
import { panelOrder, type FreeGroup } from '../../../dock/engine/tree';
import { DOCK_GAP } from '../../../dock/layoutGeometry';
import { rowPreferredOf } from '../../../dock/workspaceGeometry';
import { applyCommand } from '../commands';
import { initializedWorkspace, restoreWorkspace } from '../read';
import { layoutRows } from '../rows';
import { settleViewport } from '../scope';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Ctx, WorkspaceState } from '../types';

const viewport = { visible: 800, fitBaseline: 740, oneRow: 760 };
const previousChart = 'previous-l1';
const hidePrevious = { type: 'hide', panelId: previousChart } as const;
const showPrevious = { type: 'show', panelId: previousChart } as const;
const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });

function comparisonContext(visibleTargets: number, hiddenTargets = visibleTargets): Ctx {
  // RCC uses a 400px floor, 80px of panel chrome, and 24px per target plus 60px for the chart axes.
  const bodyHeight = (targets: number) => Math.max(400, 80 + targets * 24 + 60);
  const preferredHeights = new Map([['layers', bodyHeight(visibleTargets)], [previousChart, bodyHeight(hiddenTargets)]]);
  return { viewport, spec: {
    panelIds: ['tree', 'layers', previousChart], primaryId: 'layers', initialPreset: 'comparison',
    presets: [{ id: 'comparison', layout: { type: 'branch', dir: 'column', sizes: [55, 45], children: [
      { type: 'branch', dir: 'row', sizes: [18, 82], children: [group('tree'), group('layers')] },
      group(previousChart),
    ] } }],
    preferredHeights, rowPreferred: rowPreferredOf(preferredHeights, new Map(), DOCK_GAP),
  } };
}

function rowsOf(state: WorkspaceState) {
  return layoutRows(state.layout).map(({ node, px }) => ({ panels: panelOrder(node), px }));
}

function reloadHidden(state: WorkspaceState, ctx: Ctx): WorkspaceState {
  const wire = new Map<string, string>();
  const storage = {
    getItem: (key: string) => wire.get(key) ?? null,
    setItem: (key: string, value: string) => { wire.set(key, value); },
  };
  const keys = standaloneWorkspaceKeys('reopen-declaration');
  writeRawBaseRecord(storage, keys, state);
  const opened = restoreWorkspace(readRawRecord(storage, keys), { ...ctx, viewport: null });
  expect(opened.hasStoredState).toBe(true);
  expect(opened.state.hiddenLayout).toEqual(state.hiddenLayout);
  return settleViewport(opened.state, opened, ctx);
}

it.each(['live', 'after reading stored state'] as const)('keeps the visible RCC row at 468px on reopen %s', (origin) => {
  const ctx = comparisonContext(10);
  const initial = initializedWorkspace(ctx);
  expect(rowsOf(initial)).toEqual([
    { panels: ['tree', 'layers'], px: 440 }, { panels: [previousChart], px: 440 },
  ]);
  const hidden = applyCommand(initial, hidePrevious, ctx);
  expect(hidden.hiddenLayout).toBeDefined();

  const grownCtx = comparisonContext(12);
  const grown = origin === 'live' ? applyCommand(hidden, { type: 'stage' }, grownCtx) : reloadHidden(hidden, grownCtx);
  expect(rowsOf(grown)).toEqual([{ panels: ['tree', 'layers'], px: 468 }]);

  const reopened = applyCommand(grown, showPrevious, grownCtx);
  expect(rowsOf(reopened)[0]?.px).toBe(468);
  expect(rowsOf(reopened).flatMap(({ panels }) => panels)).toContain(previousChart);
  expect(grown.hiddenLayout).toBeUndefined();
});

it('restores the exact layout after the viewport changes at the same declarations', () => {
  const ctx = comparisonContext(10);
  const initial = initializedWorkspace(ctx);
  const hidden = applyCommand(initial, hidePrevious, ctx);
  expect(hidden.hiddenLayout).toBeDefined();

  const shorterViewport = { ...ctx, viewport: { visible: 420, fitBaseline: 360, oneRow: 380 } };
  const measured = applyCommand(hidden, { type: 'measure' }, shorterViewport);
  expect(measured.hiddenLayout).toEqual(hidden.hiddenLayout);
  expect(applyCommand(measured, showPrevious, shorterViewport).layout).toEqual(initial.layout);
});

it('keeps the record and reopens at the saved height when only the hidden panel grows', () => {
  const ctx = comparisonContext(10);
  const hidden = applyCommand(initializedWorkspace(ctx), hidePrevious, ctx);
  expect(hidden.hiddenLayout).toBeDefined();

  const grownCtx = comparisonContext(10, 12);
  const grown = applyCommand(hidden, { type: 'stage' }, grownCtx);
  expect(grown.hiddenLayout).toEqual(hidden.hiddenLayout);
  expect(rowsOf(grown)).toEqual([{ panels: ['tree', 'layers'], px: 440 }]);

  const reopened = applyCommand(grown, showPrevious, grownCtx);
  expect(rowsOf(reopened)).toEqual([
    { panels: ['tree', 'layers'], px: 440 }, { panels: [previousChart], px: 440 },
  ]);
});
