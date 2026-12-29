// #4493 (c): an answer nobody placed opens where the preset puts it among other panels, not in a new bottom row.
import { expect, it } from 'vitest';
import type { FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Ctx, WorkspaceState } from '../types';

const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const row = (sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir: 'row' as const, sizes, children });
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const answers = ['lead', 'spread', 'list'];
const linked: Ctx = { viewport: null, spec: { panelIds: ['tree', 'current', ...answers], awayIds: new Set(), primaryId: 'lead', initialPreset: 'base',
  presets: [{ id: 'base', layout: row([20, 25, 23, 32], group('tree'), group('lead', 'current'), group('spread'), group('list')) }],
  sharedRows: [{ id: 'answers', panels: answers }] } };
const classic: Ctx = { viewport: null, spec: { panelIds: ['tree', 'current'], primaryId: 'current', initialPreset: 'base', awayIds: new Set(answers),
  presets: [{ id: 'base', layout: row([20, 80], group('tree'), group('current')) }] } };
const stage = (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx);
const root = ({ layout }: { layout: Layout }) => layout.mode === 'fit' ? layout.root : undefined;

it('divides only the space of the group the answers share a split with, and gives it back', () => {
  const start = fit(row([300_000, 700_000], group('tree'), group('current')));
  const arrived = stage(start, linked);
  const placed = root(arrived)!;
  expect(placed).toMatchObject({ dir: 'row', children: [group('tree'), group('lead', 'current'), group('spread'), group('list')] });
  const sizes = placed.type === 'branch' ? placed.sizes : [];
  const total = sizes.reduce((sum, size) => sum + size, 0);
  expect(sizes.map(size => Math.round(size / total * 1000))).toEqual([300, 219, 201, 280]);
  expect(root(stage(arrived, classic))).toEqual(start.layout.mode === 'fit' && start.layout.root);
});

it('keeps an answer in its shared row when the preset does not mix it with other panels', () => {
  const apart: Ctx = { ...linked, spec: { ...linked.spec, primaryId: 'current',
    presets: [{ id: 'base', layout: { type: 'branch', dir: 'column', sizes: [60, 40], children: [group('current', 'tree'), row([1, 1, 2], ...answers.map(id => group(id)))] } }] } };
  expect(root(stage(fit(group('current', 'tree')), apart))).toMatchObject({ dir: 'column', children: [group('current', 'tree'), { dir: 'row', children: answers.map(id => group(id)) }] });
  // One that opened earlier is joined by the others in that row, at the row's own widths.
  const first = stage(fit(group('current', 'tree')), { ...apart, spec: { ...apart.spec, panelIds: ['tree', 'current', 'lead'] } });
  const joined = stage(first, apart);
  const placed = root(joined);
  const shared = placed?.type === 'branch' ? placed.children[1] : undefined;
  const sizes = shared?.type === 'branch' ? shared.sizes : [];
  expect(sizes).toHaveLength(3);
  expect(new Set(sizes).size).toBe(1);
  expect(joined.memory?.receivers).toBeUndefined();
});

it('opens a tab of the preset in the group of its neighbour, also when the neighbour declares a shared row or arrives with it', () => {
  const presets = [{ id: 'base', layout: row([20, 25, 23, 32], group('tree', 'before'), group('lead', 'current'), group('spread', 'added'), group('list')) }];
  const added: Ctx = { ...linked, spec: { ...linked.spec, panelIds: [...linked.spec.panelIds, 'added'], presetIds: ['added'], presets } };
  const groups = { children: [group('tree'), group('lead', 'current'), group('spread', 'added'), group('list')] };
  const start = fit(row([300_000, 700_000], group('tree'), group('current')));
  expect(root(stage(stage(start, linked), added))).toMatchObject(groups);
  expect(root(stage(start, added))).toMatchObject(groups);
});

it('opens a panel with a declared split as the tab the preset makes it, and otherwise beside the panel the split names', () => {
  const spec = { panelSplits: { before: { before: 'current', share: 340_000 } } };
  const start = fit(row([200_000, 800_000], group('tree'), group('current')));
  const tab: Ctx = { ...linked, spec: { ...linked.spec, ...spec, panelIds: [...linked.spec.panelIds, 'before'],
    presets: [{ id: 'base', layout: row([20, 25, 23, 32], group('tree', 'before'), group('lead', 'current'), group('spread'), group('list')) }] } };
  expect(root(stage(start, tab))).toMatchObject({ children: [group('tree', 'before'), group('lead', 'current'), group('spread'), group('list')] });
  const track: Ctx = { ...classic, spec: { ...classic.spec, ...spec, panelIds: ['tree', 'before', 'current'],
    presets: [{ id: 'base', layout: row([200_000, 272_000, 528_000], group('tree'), group('before'), group('current')) }] } };
  expect(root(stage(start, track))).toEqual(row([200_000, 272_000, 528_000], group('tree'), group('before'), group('current')));
});
