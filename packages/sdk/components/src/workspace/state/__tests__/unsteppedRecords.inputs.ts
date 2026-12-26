// The workspaces of the menus that declare no `awayPanels` (Configuration, cycle time and RCC), reduced to what the stored record depends on.
import { itemAt } from '../../../itemAt';
import { panelOrder, type FreeNode } from '../../../dock/engine/tree';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: itemAt(panels, 0) });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir, sizes: sizes.map(size => size * 10_000), children });
const box = { x: 10, y: 20, width: 400, height: 300 };
const viewport = { visible: 720, fitBaseline: 640, oneRow: 320 };
const resize = (index: number, delta: number): Command => ({ type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index, delta, minimums: [1, 1] } });

function context(spec: WorkspaceSpec, heights: Record<string, number>): Ctx {
  const preferredHeights = new Map(Object.entries(heights));
  return { viewport, spec: { ...spec, preferredHeights, rowPreferred: (node: FreeNode) => {
    const declared = panelOrder(node).flatMap(id => heights[id] ?? []);
    return declared.length ? Math.max(...declared) : undefined;
  } } };
}

/** The panels of the page change with `at`; without one the command is given to the same page. */
type Step = { command?: Command; at?: number };
export type Workspace = { contexts: readonly Ctx[]; steps: readonly Step[] };

const configuration = (trends: string[]) => context({
  panelIds: ['matrix', ...trends], primaryId: 'matrix', initialMode: 'stack', initialPreset: 'comparison', presets: [{ id: 'comparison', layout: group('matrix') }],
  sharedRows: trends.length ? [{ id: 'trends', panels: trends }] : [],
}, Object.fromEntries(trends.map(id => [id, 420])));

const cycleTrees = [
  { id: 'balanced', layout: branch('row', [68, 32], group('trend'), branch('column', [38, 62], group('summary'), group('distribution', 'slow'))) },
  { id: 'column', layout: branch('column', [34, 33, 33], group('trend'), branch('row', [40, 60], group('summary'), group('distribution')), group('slow')) },
];
const cycleTime = context({ panelIds: ['summary', 'trend', 'distribution', 'slow'], primaryId: 'trend', initialPreset: 'balanced', stackPreset: 'column', presets: cycleTrees },
  { summary: 360, trend: 420, distribution: 440, slow: 420 });

const rcc = (withLayers: boolean) => {
  const top = branch('row', [22, 78], group('tree'), group('steps', 'matrix'));
  return context({ panelIds: ['steps', 'matrix', ...(withLayers ? ['layers'] : []), 'tree'], primaryId: 'steps', initialMode: 'fit', initialPreset: 'comparison',
    presets: [{ id: 'comparison', layout: withLayers ? branch('column', [55, 45], top, group('layers')) : top }] }, { steps: 380, layers: 320 });
};

export const workspaces: Record<'configuration' | 'cycleTime' | 'rcc', Workspace> = {
  configuration: { contexts: [configuration([]), configuration(['trend-1']), configuration(['trend-1', 'trend-2'])], steps: [
    { at: 1 }, { at: 2 }, { command: { type: 'resizeRow', index: 1, px: 512 } }, { command: { type: 'move', panelId: 'trend-2', target: { panelId: 'trend-1', position: 'center' } } },
    { at: 0 }, { at: 2 }, { command: { type: 'hide', panelId: 'trend-1' } }, { command: { type: 'show', panelId: 'trend-1' } }, { command: { type: 'delete', panelId: 'trend-2' }, at: 1 },
    { command: { type: 'mode', mode: 'fit' } }, { command: { type: 'mode', mode: 'stack' } }, { command: { type: 'reset' } },
  ] },
  cycleTime: { contexts: [cycleTime], steps: [
    { command: { type: 'mode', mode: 'fit' } }, { command: resize(0, 40_000) }, { command: { type: 'hide', panelId: 'summary' } }, { command: { type: 'show', panelId: 'summary' } },
    { command: { type: 'move', panelId: 'slow', target: { panelId: 'trend', position: 'bottom' } } }, { command: { type: 'float', panelId: 'distribution', box } }, { command: { type: 'dock', panelId: 'distribution' } },
    { command: { type: 'mode', mode: 'stack' } }, { command: { type: 'resizeRow', index: 0, px: 480 } }, { command: { type: 'moveBelow', panelId: 'summary' } }, { command: { type: 'mode', mode: 'fit' } },
    { command: { type: 'preset', id: 'column' } }, { command: { type: 'activate', panelId: 'slow' } },
  ] },
  rcc: { contexts: [rcc(false), rcc(true)], steps: [
    { command: resize(0, 30_000) }, { at: 1 }, { command: { type: 'move', panelId: 'layers', target: { panelId: 'steps', position: 'right' } } }, { at: 0 }, { at: 1 },
    { command: { type: 'collapse', panelId: 'tree', edge: 'left' } }, { at: 0 }, { command: { type: 'pinOpen', panelId: 'tree' } }, { at: 1 }, { command: { type: 'hide', panelId: 'matrix' } },
    { command: { type: 'mode', mode: 'stack' } }, { command: { type: 'show', panelId: 'matrix' } }, { command: { type: 'mode', mode: 'fit' } }, { command: { type: 'reset' } },
  ] },
};

/** The stored record after each step. Every other one is read back first, as a new mount does. */
export function recordsOf({ contexts, steps }: Workspace, state: {
  apply: (state: WorkspaceState, command: Command, ctx: Ctx) => WorkspaceState; read: (input: unknown, spec: WorkspaceSpec, ctx: Ctx) => WorkspaceState;
}): WorkspaceState[] {
  let ctx = itemAt(contexts, 0);
  let current = state.read(null, ctx.spec, ctx);
  return steps.map(({ command, at }, index) => {
    if (at !== undefined) ctx = itemAt(contexts, at);
    if (command?.type === 'delete') current = state.apply(current, command, ctx);
    current = index % 2 ? state.read(JSON.parse(JSON.stringify(current)), ctx.spec, ctx) : state.apply(current, { type: 'stage' }, ctx);
    if (command && command.type !== 'delete') current = state.apply(current, command, ctx);
    return JSON.parse(JSON.stringify(current)) as WorkspaceState;
  });
}
