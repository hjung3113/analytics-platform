// Random steps of one stored workspace (#4493): each step has other panels, another main result and another preset, and a person edits at any of them.
// Only commands and stored records are used, so the properties read what a person can see.
import { itemAt } from '../../../itemAt';
import { removePanels } from '../../../dock/engine/edit';
import { panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Command, Ctx, WorkspaceState } from '../types';

export const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: itemAt(panels, 0) });
export const branch = (dir: 'row' | 'column', sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir, sizes, children });
export const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);
export const column = (sizes: number[], ...children: FreeNode[]) => branch('column', sizes, ...children);
export const box = { x: 0, y: 0, width: 400, height: 300 };
export const layoutOf = (mode: Layout['mode'], root: FreeNode): Layout => mode === 'fit' ? { mode, root }
  : { mode, rows: root.type === 'branch' && root.dir === 'column' ? root.children.map((node, index) => ({ node, px: 300 + index * 50 })) as never : [{ node: root as never, px: 400 }] };
export const nodesOf = (layout: Layout): FreeNode[] => layout.mode === 'fit' ? [layout.root] : layout.rows.map(({ node }) => node);
export const panelsOf = (layout: Layout) => nodesOf(layout).flatMap(panelOrder);
export const stage = (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'stage' }, ctx);
/** Stored and read again, as another mount does. */
export const reload = (state: WorkspaceState, ctx: Ctx) => readWorkspace(JSON.parse(JSON.stringify(state)), ctx.spec, ctx);
/** The step `ctx` with a reload on the way, from whatever step `state` was stored at. */
export const visit = (state: WorkspaceState, ctx: Ctx) => reload(stage(state, ctx), ctx);

const total = (sizes: readonly number[]) => sizes.reduce((sum, size) => sum + size, 0);
/** «(a* b)» is a tab group with `a` in front; shares are percentages and rows are pixels. */
export function draw(layout: Layout | null, { sizes = true, digits = 1 } = {}): string {
  const node = (part: FreeNode): string => part.type === 'group' ? `(${part.panels.join(' ')})`
    : `${part.dir}[${part.children.map((child, at) => `${sizes ? `${(itemAt(part.sizes, at) / total(part.sizes) * 100).toFixed(digits)} ` : ''}${node(child)}`).join(' | ')}]`;
  if (!layout) return '-';
  return layout.mode === 'fit' ? node(layout.root) : layout.rows.map(({ node: part, px }) => `${sizes ? `${px ?? 'auto'} ` : ''}${node(part)}`).join(' // ');
}

/** The same groups in the same order and, with `sizes`, the same shares: the same share may be stored at another scale. */
export function alike(left: Layout | null, right: Layout | null, { sizes = true } = {}): boolean {
  if (!left || !right) return left === right;
  const same = (a: FreeNode, b: FreeNode): boolean => {
    if (a.type === 'group') return b.type === 'group' && a.panels.join() === b.panels.join();
    return b.type === 'branch' && a.dir === b.dir && a.children.length === b.children.length && a.children.every((child, at) => same(child, itemAt(b.children, at))
      && (!sizes || Math.abs(itemAt(a.sizes, at) / total(a.sizes) - itemAt(b.sizes, at) / total(b.sizes)) < 1e-4));
  };
  const [mine, theirs] = [nodesOf(left), nodesOf(right)];
  return left.mode === right.mode && mine.length === theirs.length && mine.every((node, at) => same(node, itemAt(theirs, at)))
    && (!sizes || left.mode === 'fit' || right.mode === 'fit' || left.rows.every(({ px = 0 }, at) => Math.abs(px - (itemAt(right.rows, at).px ?? 0)) <= 1));
}

export function randomFrom(seed: number) {
  let value = seed;
  return (limit: number) => {
    value = (Math.imul(value, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor(value / 2 ** 32 * limit);
  };
}
type Random = ReturnType<typeof randomFrom>;
export const shuffled = (ids: readonly string[], random: Random) => ids.map(id => ({ id, at: random(1000) })).sort((left, right) => left.at - right.at).map(({ id }) => id);
export function randomTree(ids: string[], random: Random, dir: 'row' | 'column'): FreeNode {
  if (ids.length === 1 || random(4) === 0) return group(...ids);
  const cuts = [...new Set([0, 1 + random(ids.length - 1), 1 + random(ids.length - 1), ids.length])].sort((left, right) => left - right);
  const parts = cuts.slice(1).map((end, index) => ids.slice(cuts[index], end));
  return branch(dir, parts.map(() => 1000 + random(100_000)), ...parts.map(part => randomTree(part, random, dir === 'row' ? 'column' : 'row')));
}

type Step = { ctx: Ctx; preset: FreeNode };
function randomStep(all: readonly string[], viewport: Ctx['viewport'], random: Random): Step {
  const primaryId = itemAt(all, random(all.length));
  const away = all.filter(id => id !== primaryId && random(3) === 0);
  const own = shuffled(all, random).filter(id => !away.includes(id));
  const preset = randomTree(own, random, 'row');
  const lots = own.map(id => ({ id, lot: random(6) }));
  const sharedRows = [0, 1].map(lot => ({ id: `shared${lot}`, panels: lots.filter(item => item.lot === lot).map(({ id }) => id) })).filter(({ panels }) => panels.length);
  return { preset, ctx: { viewport, spec: {
    panelIds: all.filter(id => !away.includes(id)), awayIds: new Set(away), primaryId, initialPreset: 'base', presets: [{ id: 'base', layout: preset }],
    ...(sharedRows.length ? { sharedRows } : {}),
  } } };
}

function randomCommand(state: WorkspaceState, { spec }: Ctx, random: Random): Command | undefined {
  const open = panelsOf(state.layout);
  const [panelId, target] = [itemAt(open, random(open.length)), itemAt(open, random(open.length))];
  const closed = spec.panelIds.filter(id => !open.includes(id));
  const other = closed.length ? closed[random(closed.length)] : undefined;
  const main = panelId === spec.primaryId;
  const position = itemAt(['left', 'right', 'top', 'bottom', 'center'] as const, random(5));
  const resize = (): Command | undefined => {
    if (state.layout.mode === 'stack') return { type: 'resizeRow', index: random(state.layout.rows.length), px: 220 + random(400) };
    const { root } = state.layout;
    return root.type === 'group' ? undefined : { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] },
      index: random(root.children.length - 1), delta: 1000 * (1 + random(20)), minimums: [1, 1] } };
  };
  const choices: (() => Command | undefined)[] = [
    () => ({ type: 'hide', panelId }), () => main ? undefined : { type: 'float', panelId, box }, () => main ? undefined : { type: 'collapse', panelId, edge: 'left' },
    () => other ? { type: 'show', panelId: other } : undefined, () => other ? { type: 'dock', panelId: other } : undefined,
    () => panelId === target ? undefined : { type: 'move', panelId, target: { panelId: target, position } },
    () => panelId === target ? undefined : { type: 'move', panelId, target: { panelId: target, position } },
    () => ({ type: 'moveBelow', panelId }), resize, resize, () => ({ type: 'activate', panelId }),
    () => random(3) ? undefined : { type: 'mode', mode: state.layout.mode === 'fit' ? 'stack' : 'fit' },
    () => random(4) ? undefined : { type: 'preset', id: 'base' }, () => random(4) ? undefined : { type: 'reset' },
  ];
  return itemAt(choices, random(choices.length))();
}

export type Turn = {
  name: string;
  /** The step the person is at, and the one it is compared with. */
  here: Step; there: Step; steps: readonly Step[];
  before: WorkspaceState;
  /** `there` as it opens before the command, and `here` again from it without and with a reload. */
  visited: WorkspaceState; live: WorkspaceState; back: WorkspaceState;
  command?: Command; after: WorkspaceState;
  /** `there` as it opens after the command. */
  seen: WorkspaceState;
  /** Panels a person or a preset has placed so far: any other opens at its declared place on each visit. */
  placed: ReadonlySet<string>;
  /** Tab pairs that have been on screen so far. */
  pairs: ReadonlySet<string>;
};

/** Every two panels of `layout` that share a tab group. */
export function tabPairs(layout: Layout): string[] {
  const walk = (node: FreeNode): string[] => node.type === 'branch' ? node.children.flatMap(walk)
    : node.panels.flatMap(left => node.panels.filter(right => left < right).map(right => `${left}+${right}`));
  return nodesOf(layout).flatMap(walk);
}

export function play(seed: number): Turn[] {
  const random = randomFrom(seed);
  const all = Array.from({ length: 4 + random(5) }, (_, index) => `x${index}`);
  const viewport = random(3) === 0 ? { visible: 700, fitBaseline: 600, oneRow: 300 } : null;
  const steps = [0, 1, 2].map(() => randomStep(all, viewport, random));
  const first = layoutOf(random(2) ? 'fit' : 'stack', randomTree(shuffled(all, random), random, 'column'));
  let at = 0;
  let state = stage({ version: 2, preset: 'base', layout: first }, itemAt(steps, 0).ctx);
  let placed: ReadonlySet<string> = new Set(all);
  let pairs: ReadonlySet<string> = new Set(tabPairs(first));
  const turns: Turn[] = [];
  for (let turn = 0; turn < 8; turn++) {
    const [here, there] = [itemAt(steps, at), itemAt(steps, (at + 1 + random(2)) % 3)];
    const before = state;
    const visited = visit(before, there.ctx);
    const command = randomCommand(before, here.ctx, random);
    state = command ? applyCommand(before, command, here.ctx) : before;
    pairs = new Set([...pairs, ...[before, visited, state].flatMap(({ layout }) => tabPairs(layout))]);
    turns.push({ name: `seed ${seed} turn ${turn} ${JSON.stringify(command)}`, here, there, steps, before, visited, live: stage(visited, here.ctx), back: reload(visited, here.ctx),
      command, after: state, seen: reload(state, there.ctx), placed, pairs });
    if (state === before) continue;
    if (command?.type === 'preset' || command?.type === 'reset') placed = new Set();
    placed = new Set([...placed, ...panelsOf(state.layout)]);
    if (random(3) === 0) {
      at = (at + 1 + random(2)) % 3;
      state = visit(state, itemAt(steps, at).ctx);
    }
  }
  return turns;
}

export const without = (layout: Layout, ids: ReadonlySet<string>) => removePanels(layout, ids).layout;
