import { expect, it } from 'vitest';
import { locatePanel, type FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { layoutWithRowPx } from '../rows';
import { readWorkspace } from '../read';
import type { Ctx, DepartureRecord, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir, sizes, children });
const a = group('a');
const b = group('b');
const c = group('c');
const d = group('d');
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const viewport = { visible: 900, fitBaseline: 1000, oneRow: 900 };
const context = (root: FreeNode, panelIds = ['a', 'b', 'c', 'd']): Ctx => ({
  spec: { panelIds, primaryId: 'a', initialMode: 'fit', initialPreset: 'base', presets: [{ id: 'base', layout: root }] },
  viewport,
});

it('pins on either side of a flattened sibling band using its original preset share', () => {
  for (const dir of ['row', 'column'] as const) {
    const cross = dir === 'row' ? 'column' : 'row';
    for (const before of [true, false]) {
      const band = branch(cross, [1, 1], c, d);
      const inner = before ? branch(dir, [1, 3], b, band) : branch(dir, [3, 1], band, b);
      const ctx = context(branch(cross, [1, 1], a, inner));
      const original = readWorkspace(null, ctx.spec, ctx);
      const hidden = applyCommand(original, { type: 'hide', panelId: 'b' }, ctx);
      const reopened = applyCommand(hidden, { type: 'pinOpen', panelId: 'b' }, ctx);
      const pair = before ? branch(dir, [250_000, 750_000], b, c) : branch(dir, [750_000, 250_000], c, b);
      expect(reopened.layout).toEqual({ mode: 'fit', root: branch(cross, [1_000_000, 500_000, 500_000], a, pair, d) });
    }
  }
});

it('returns a legacy hidden tab beside the primary preset peer without stealing activation', () => {
  const ctx = context({ ...a, panels: ['a', 'b'] }, ['a', 'b']);
  const start = readWorkspace(null, ctx.spec, ctx);
  const hidden = applyCommand(start, { type: 'hide', panelId: 'b' }, ctx);
  const { hiddenLayout: _hiddenLayout, ...legacy } = hidden;
  expect(applyCommand(legacy, { type: 'show', panelId: 'b' }, ctx)).toEqual(start);
});

it('uses the next available group when a hidden preset tab has no surviving peer', () => {
  const ctx = context(branch('row', [1, 1, 1], a, { ...b, panels: ['b', 'c'] }, d));
  const state = { ...fit(branch('row', [2, 1], a, d)), panels: {
    b: { place: { at: 'hidden' as const } }, c: { place: { at: 'hidden' as const } },
  } };
  const result = applyCommand(state, { type: 'show', panelId: 'b' }, ctx);
  expect(result.layout).toEqual({ mode: 'fit', root: branch('row', [2, 1], a, { ...d, panels: ['d', 'b'], active: 'b' }) });
  expect(result.panels).toEqual({ c: { place: { at: 'hidden' } } });
});

it('uses the live specification to reinstate a missing primary at the first tab, in front', () => {
  const ctx = context(a, ['a', 'b']);
  expect(readWorkspace(fit(b), ctx.spec, ctx)).toEqual({ ...fit({ ...b, panels: ['a', 'b'], active: 'a' }), arranged: false });
  expect(readWorkspace(fit(c), ctx.spec, ctx)).toEqual({ ...fit({ ...a, panels: ['a', 'b'] }), arranged: true });
  const stack = { ...fit(a), layout: { mode: 'stack', rows: [{ node: c, px: 450 }] } };
  expect(readWorkspace(stack, ctx.spec, ctx).layout).toEqual({ mode: 'stack', rows: [{ node: { ...a, panels: ['a', 'b'] } }] });
});

it.each(['its saved tab slot', 'a slot that no longer matches'])(
  'opens a returning primary in front of the tab the user left in %s', (slot) => {
    const linked = context(branch('row', [1, 1, 1], a, b, c), ['a', 'b', 'c']);
    const away: Ctx = { viewport, spec: { ...linked.spec, panelIds: ['b', 'c'], primaryId: 'c',
      presets: [{ id: 'base', layout: branch('row', [1, 1], b, c) }] } };
    const moved = applyCommand(readWorkspace(null, linked.spec, linked), { type: 'move', panelId: 'a', target: { panelId: 'b', position: 'center' } }, linked);
    const reading = applyCommand(moved, { type: 'engineEdit', edit: { kind: 'activate', panelId: 'b' } }, linked);
    const departed = readWorkspace(reading, away.spec, away);
    const saved = slot === 'its saved tab slot' ? departed
      : applyCommand(departed, { type: 'move', panelId: 'c', target: { panelId: 'b', position: 'center' } }, away);
    const reopened = readWorkspace(saved, linked.spec, linked);
    expect(locatePanel(reopened.layout, 'a')?.group.active).toBe('a');
  });

it('keeps the tab the user put in front across reload, drill and restore while the primary is in the layout', () => {
  const linked = context(branch('row', [1, 1, 1], a, b, c), ['a', 'b', 'c']);
  const moved = applyCommand(readWorkspace(null, linked.spec, linked), { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, linked);
  const reading = applyCommand(moved, { type: 'engineEdit', edit: { kind: 'activate', panelId: 'b' } }, linked);
  const front = (state: WorkspaceState) => locatePanel(state.layout, 'a')?.group.active;
  expect(front(reading)).toBe('b');
  // Reload.
  expect(front(readWorkspace(reading, linked.spec, linked))).toBe('b');
  // Drill to a step whose primary is another panel, then back.
  const drilled: Ctx = { viewport, spec: { ...linked.spec, primaryId: 'c' } };
  const down = readWorkspace(reading, drilled.spec, drilled);
  expect(front(down)).toBe('b');
  expect(front(readWorkspace(down, linked.spec, linked))).toBe('b');
  // A panel that left with its step is restored elsewhere without moving the front tab.
  const without: Ctx = { viewport, spec: { ...linked.spec, panelIds: ['a', 'b'] } };
  const restored = readWorkspace(readWorkspace(reading, without.spec, without), linked.spec, linked);
  expect(front(restored)).toBe('b');
  expect(locatePanel(restored.layout, 'c')).not.toBeNull();
});

// [x, old, result]: the user reads `old`, and `old` leaves with its step.
it.each([
  ['becomes primary', 'a', 'c'],
  ['was primary already', 'c', 'c'],
])('brings the result forward when the front tab of its group leaves and it %s', (_, before, after) => {
  const tabs: FreeNode = { type: 'group', panels: ['b', 'a', 'c'], active: 'a' };
  const full: Ctx = { viewport, spec: { ...context(branch('row', [1, 1], tabs, d), ['a', 'b', 'c', 'd']).spec, primaryId: before } };
  const left: Ctx = { viewport, spec: { ...full.spec, panelIds: ['b', 'c', 'd'], primaryId: after } };
  const reading = applyCommand(readWorkspace(null, full.spec, full), { type: 'engineEdit', edit: { kind: 'activate', panelId: 'a' } }, full);
  expect(locatePanel(reading.layout, 'c')?.group.active).toBe('a');
  expect(locatePanel(readWorkspace(reading, left.spec, left).layout, 'c')?.group.active).toBe('c');
});

it('shows the first tab, as before, when the front tab of a group without the primary leaves', () => {
  const tabs: FreeNode = { type: 'group', panels: ['b', 'd', 'c'], active: 'd' };
  const full = context(branch('row', [1, 1], a, tabs), ['a', 'b', 'c', 'd']);
  const left = context(branch('row', [1, 1], a, tabs), ['a', 'b', 'c']);
  const saved = readWorkspace(null, full.spec, full);
  expect(locatePanel(readWorkspace(saved, left.spec, left).layout, 'c')?.group.active).toBe('b');
});

it('preserves the edge when renderer read-back docks a floating panel', () => {
  const ctx = context(branch('row', [1, 1], a, b), ['a', 'b']);
  const root = branch('row', [1, 1], a, b);
  const original = fit(root);
  const collapsed = applyCommand(original, { type: 'collapse', panelId: 'b', edge: 'left' }, ctx);
  const floating = applyCommand(collapsed, { type: 'moveFloat', panelId: 'b', box: { x: 5, y: 6, width: 220, height: 300 } }, ctx);
  const readback = applyCommand(floating, { type: 'engineEdit', edit: { kind: 'structure', root } }, ctx);
  expect(readback).toEqual({ ...original, arranged: true, panels: { b: { place: { at: 'free' }, edge: 'left' } } });
  const tabbed = applyCommand(readback, { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, ctx);
  const activated = applyCommand(tabbed, { type: 'engineEdit', edit: { kind: 'activate', panelId: 'a' } }, ctx);
  expect(activated.layout).toEqual({ mode: 'fit', root: { ...a, panels: ['a', 'b'] } });
  expect(applyCommand(activated, { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, ctx).layout)
    .toEqual({ mode: 'fit', root: { ...b, panels: ['a', 'b'] } });
});

it('remembers an edge across reset and clears a departed receiver from the delete ledger', () => {
  const root = branch('row', [1, 1, 1], a, b, c);
  const ctx = context(root, ['a', 'b', 'c']);
  const moved = applyCommand(fit(root), { type: 'move', panelId: 'b', target: { panelId: 'c', position: 'center' } }, ctx);
  const deleted = applyCommand(moved, { type: 'delete', panelId: 'c' }, ctx);
  expect(deleted.memory?.receivers).toBeUndefined();
  expect(deleted.memory?.marked).toEqual(['b']);
  const collapsed = applyCommand(deleted, { type: 'collapse', panelId: 'b', edge: 'left' }, ctx);
  const reset = applyCommand(collapsed, { type: 'reset' }, ctx);
  expect(reset.panels).toEqual({ b: { place: { at: 'free' }, edge: 'left' } });
  expect(reset.memory).toBeUndefined();
});

it('retains the preferred companion height when automatic rows cannot both fit', () => {
  const twoRows = branch('column', [1, 1], a, b);
  const base = context(twoRows, ['a', 'b']);
  const ctx: Ctx = {
    spec: { ...base.spec, initialMode: 'stack', below: ['b'], rowMinimum: () => 250, rowPreferred: (node) => node === b ? 390 : undefined },
    viewport: { visible: 400, fitBaseline: 400, oneRow: 400 },
  };
  const stack: WorkspaceState = { ...fit(a), layout: { mode: 'stack', rows: [{ node: a }, { node: b }] } };
  expect(layoutWithRowPx(stack, ctx)).toEqual({
    mode: 'stack', rows: [{ node: a, px: 400 }, { node: b, px: 390 }],
  });
  expect(layoutWithRowPx({ ...stack, layout: { mode: 'stack', rows: [{ node: a }] } }, ctx)).toEqual({
    mode: 'stack', rows: [{ node: a, px: 400 }],
  });
});

it('bounds weights when converting tall stack rows to fit and keeps their proportions', () => {
  const ctx = context(branch('column', [1, 3], a, b), ['a', 'b']);
  const stack: WorkspaceState = { ...fit(a), layout: { mode: 'stack', rows: [{ node: a, px: 500_000 }, { node: b, px: 1_500_000 }] } };
  expect(applyCommand(stack, { type: 'mode', mode: 'fit' }, ctx)).toEqual({ ...fit(branch('column', [250_000, 750_000], a, b)), arranged: true });
});

it('apportions independently saved fit-row fractions to a bounded, positive integer vector', () => {
  const base = context(a, ['a', 'b', 'c']);
  const spec = { ...base.spec, sharedRows: [{ id: 'one', panels: ['b'] }, { id: 'two', panels: ['c'] }] };
  const sharedRows = {
    one: { share: { w: 123_457, of: 1_000_003 } },
    two: { share: { w: 234_569, of: 1_000_033 } },
  };
  const result = readWorkspace({ ...fit(a), sharedRows }, spec, { ...base, spec });
  expect(result).toEqual({ ...fit(branch('column', [641_981, 123_457, 234_562], a, b, c)), arranged: true, sharedRows });
});

it('returns multiple saved stack slots from the end toward the start', () => {
  const base = context(a, ['a', 'b', 'c', 'd']);
  const state: WorkspaceState = {
    ...fit(a), layout: { mode: 'stack', rows: [{ node: a }, { node: d }] },
    memory: { departures: [
      { panelId: 'b', slot: { panels: ['b'], path: [], index: 1, share: { px: 410 }, rowsAfter: [a, d] } },
      { panelId: 'c', slot: { panels: ['c'], path: [], index: 2, share: { px: 470 }, rowsAfter: [a, d] } },
    ] },
  };
  const restored = readWorkspace(state, base.spec, { ...base, viewport: null });
  expect(restored.layout).toEqual({ mode: 'stack', rows: [{ node: a }, { node: b, px: 410 }, { node: d }, { node: c, px: 470 }] });
  expect(restored.memory).toBeUndefined();
});

it('retains original row heights while restoring nested slots in different rows', () => {
  const base = context(a, ['a', 'b', 'c', 'd']);
  const state: WorkspaceState = {
    ...fit(a), layout: { mode: 'stack', rows: [{ node: a, px: 400 }, { node: c, px: 500 }] },
    memory: { departures: [
      { panelId: 'b', slot: { panels: ['b'], path: [], row: 0, index: 1, remaining: a, tab: { group: ['a', 'b'], at: 1 } } },
      { panelId: 'd', slot: { panels: ['d'], path: [], row: 1, index: 1, remaining: c, tab: { group: ['c', 'd'], at: 1 } } },
    ] },
  };
  const restored = readWorkspace(state, base.spec, { ...base, viewport: null });
  expect(restored.layout).toEqual({ mode: 'stack', rows: [
    { node: { ...a, panels: ['a', 'b'] }, px: 400 }, { node: { ...c, panels: ['c', 'd'] }, px: 500 },
  ] });
  expect(restored.memory).toBeUndefined();
});

it('raises saved pixels only for a new row preference and stores the new measurement', () => {
  const start: WorkspaceState = {
    ...fit(a), layout: { mode: 'stack', rows: [{ node: a, px: 400 }, { node: b, px: 380 }] },
    preferredSeen: { a: 350 },
  };
  const base = context(a, ['a', 'b']);
  const ctx: Ctx = {
    ...base,
    spec: {
      ...base.spec, preferredHeights: new Map([['a', 620], ['b', 470]]),
      rowPreferred: node => node === a ? 620 : undefined,
    },
  };
  const measured = applyCommand(start, { type: 'constraints' }, ctx);
  expect(measured).toEqual({
    ...start, layout: { mode: 'stack', rows: [{ node: a, px: 620 }, { node: b, px: 380 }] },
    preferredSeen: { a: 620, b: 470 },
  });
  expect(applyCommand(measured, { type: 'constraints' }, ctx)).toBe(measured);
});

it('credits the nearest surviving left track when the destination and right track both depart', () => {
  const base = context(a, ['a', 'd']);
  const state: WorkspaceState = {
    ...fit(branch('row', [7, 11, 13, 17], a, d, b, c)),
    memory: { marked: ['b'], receivers: { b: ['c'] } },
  };
  const result = readWorkspace(state, base.spec, { ...base, viewport: null });
  expect(result.layout).toEqual(fit(branch('row', [7, 24], a, d)).layout);
  expect(result.memory?.departures?.map(({ panelId, slot }) => ({
    panelId, recipient: 'recipient' in slot ? slot.recipient : undefined, share: slot.share,
  }))).toEqual([{ panelId: 'b', recipient: 'd', share: { w: 13, of: 31 } }]);
});

it('restores a tab before a saved row can shift its addressed row index', () => {
  const base = context(a, ['a', 'b', 'c', 'd']);
  const state: WorkspaceState = {
    ...fit(a), layout: { mode: 'stack', rows: [{ node: a, px: 400 }, { node: c, px: 500 }] },
    memory: { departures: [
      { panelId: 'b', slot: { panels: ['b'], path: [], index: 0, share: { px: 410 }, rowsAfter: [a, c] } },
      { panelId: 'd', slot: { panels: ['d'], path: [], row: 1, index: 1, remaining: c, tab: { group: ['c', 'd'], at: 1 } } },
    ] },
  };
  const restored = readWorkspace(state, base.spec, { ...base, viewport: null });
  expect(restored.layout).toEqual({ mode: 'stack', rows: [
    { node: b, px: 410 }, { node: a, px: 400 }, { node: { ...c, panels: ['c', 'd'] }, px: 500 },
  ] });
  expect(restored.memory).toBeUndefined();
});

it('keeps the newest flattened departure when the remaining history has one spare slot', () => {
  const root = branch('row', [2, 1, 1], a, b, c);
  const base = context(root);
  const spec = { ...base.spec, below: ['d'] };
  const tabs: DepartureRecord[] = Array.from({ length: 15 }, (_, index) => {
    const panelId = `tab-${index}`;
    return { panelId, slot: { panels: [panelId], path: [0], index: 1, remaining: a, tab: { group: ['a', panelId], at: 1 } } };
  });
  const splits: DepartureRecord[] = Array.from({ length: 3 }, (_, index) => {
    const panelId = `split-${index}`;
    const original = branch('column', [1, 1], group(panelId), branch('row', [1, 1], b, c));
    return {
      panelId, outside: ['d'], slot: {
        panels: [panelId], path: [], index: 0, remaining: root, branch: original,
        collapsed: original, share: { w: 1, of: 2 }, flatten: { k: 2, before: [1, 1, 1] }, after: [2, 1, 1], flattenAt: 1,
      },
    };
  });
  const loaded = readWorkspace({ ...fit(root), memory: { departures: [...tabs, ...splits] } }, spec, { ...base, spec });
  expect(loaded.layout).toEqual(fit(branch('column', [500_000, 500_000], root, d)).layout);
  expect(loaded.memory?.departures).toEqual([...tabs, splits[2]]);
});

it('restores the top edge and its saved order when a legacy popout has no remembered edge', () => {
  const base = context(a, ['a', 'b']);
  const state: WorkspaceState = {
    ...fit(a), panels: { b: { place: { at: 'popout', box: null, edgeOrder: 3 }, home: 'edge' } },
  };
  const loaded = readWorkspace(state, base.spec, base);
  expect(applyCommand(loaded, { type: 'popin', panelId: 'b' }, base)).toEqual({
    ...fit(a), arranged: false, panels: { b: { place: { at: 'edge', edge: 'top', order: 3, open: 'closed' }, edge: 'top' } },
  });
});
