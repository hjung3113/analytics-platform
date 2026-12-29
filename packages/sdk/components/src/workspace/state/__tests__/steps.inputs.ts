// Random steps of one stored workspace (#4493): each step has other panels, another main result and another preset, and a person edits at any of them.
// Only commands and stored records are used, so the properties read what a person can see.
import { itemAt } from '../../../itemAt';
import { removePanels, type Target } from '../../../dock/engine/edit';
import { locatePanel, nodeAt, panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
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
export const reload = (state: WorkspaceState, ctx: Ctx) => restoreWorkspace(JSON.parse(JSON.stringify(state)), ctx, 'opened').state;
/** The step `ctx` with a reload on the way, from whatever step `state` was stored at. */
export const visit = (state: WorkspaceState, ctx: Ctx) => reload(stage(state, ctx), ctx);

const total = (sizes: readonly number[]) => sizes.reduce((sum, size) => sum + size, 0);
/** «(a b)» is a tab group, with `fronts` «(a* b)» when `a` is in front; shares are percentages and rows are pixels. */
export function draw(layout: Layout | null, { sizes = true, digits = 1, fronts = false } = {}): string {
  const node = (part: FreeNode): string => part.type === 'group' ? `(${part.panels.map(id => fronts && id === part.active ? `${id}*` : id).join(' ')})`
    : `${part.dir}[${part.children.map((child, at) => `${sizes ? `${(itemAt(part.sizes, at) / total(part.sizes) * 100).toFixed(digits)} ` : ''}${node(child)}`).join(' | ')}]`;
  if (!layout) return '-';
  return layout.mode === 'fit' ? node(layout.root) : layout.rows.map(({ node: part, px }) => `${sizes ? `${px ?? 'auto'} ` : ''}${node(part)}`).join(' // ');
}

/** Whether a tab may be in front in `right` though another one is in `left`. */
export type Lead = (front:{ left: string; right: string; panels: readonly string[] }) => boolean;
type Compare = { sizes?: boolean; lead?: Lead };
/**
 * What differs between two layouts, or nothing. The groups and their order come first, then every split track by track, every row that has a height
 * in both (a row gets one the first time it is measured), and the tab in front of every group.
 */
export function difference(left: Layout | null, right: Layout | null, { sizes = true, lead = () => false }: Compare = {}): 'groups' | 'share' | 'height' | 'front' | undefined {
  if (!left || !right) return left === right ? undefined : 'groups';
  if (draw(left, { sizes: false }) !== draw(right, { sizes: false }) || left.mode !== right.mode) return 'groups';
  const inside = (a: FreeNode, b: FreeNode): 'share' | 'front' | undefined => {
    if (a.type === 'group' || b.type === 'group') return a.type === 'group' && b.type === 'group' && a.active !== b.active && !lead({ left: a.active, right: b.active, panels: b.panels }) ? 'front' : undefined;
    // The same share may be stored at another scale.
    if (sizes && a.sizes.some((size, at) => Math.abs(size / total(a.sizes) - itemAt(b.sizes, at) / total(b.sizes)) >= 1e-4)) return 'share';
    return a.children.map((child, at) => inside(child, itemAt(b.children, at))).find(Boolean);
  };
  const height = sizes && left.mode === 'stack' && right.mode === 'stack' && left.rows.some(({ px }, at) => Math.abs((px ?? itemAt(right.rows, at).px ?? 0) - (itemAt(right.rows, at).px ?? px ?? 0)) > 1);
  return height ? 'height' : nodesOf(left).map((node, at) => inside(node, itemAt(nodesOf(right), at))).find(Boolean);
}
export const alike = (left: Layout | null, right: Layout | null, options?: Compare) => !difference(left, right, options);

/** The tab in front of the group of `id`. */
export const frontOf = (layout: Layout, id: string) => locatePanel(layout, id)?.group.active;
/**
 * The only tabs that lead without a person's choice. The main result leads when it arrives at a step, and when the front tab of its group is not
 * there. In any other group whose front tab is not there, the nearest tab on its left leads, or else on its right. `chosen` is the arrangement a
 * person made, with the tabs they chose and their order. A tab it does not hold counts right before the one that follows it on screen, or else right
 * after the one before it. In a group it does not hold, the first one leads.
 */
export const leads = (chosen: Layout, main: string) => (id: string, panels: readonly string[]) => {
  const held = panels.map(each => locatePanel(chosen, each)?.group).find(Boolean);
  if (id === held?.active || id === main) return true;
  if (!held) return panels[0] === id;
  const tabs = [...held.panels];
  for (const [at, each] of panels.entries()) {
    if (tabs.includes(each)) continue;
    const next = panels.slice(at + 1).find(other => tabs.includes(other));
    tabs.splice(next === undefined ? tabs.indexOf(itemAt(panels, at - 1)) + 1 : tabs.indexOf(next), 0, each);
  }
  const [front, there] = [tabs.indexOf(held.active), (each: string) => panels.includes(each)];
  return !there(held.active) && id === (tabs.slice(0, front).filter(there).at(-1) ?? tabs.slice(front).find(there));
};
/** The arrangement with the places of all panels. */
export const wholeOf = ({ wholeLayout, layout }: WorkspaceState) => wholeLayout ?? layout;
/** The rows with their splits and groups, whichever height mode lays them out. */
export const rowsOf = (layout: Layout) => nodesOf(layout).flatMap(node => node.type === 'branch' && node.dir === 'column' ? node.children : [node])
  .map(node => draw({ mode: 'fit', root: node }, { sizes: false })).join(' // ');
/** The panels of the nearest tracks on both sides of `id`, which may lend it space or take its own. `gone` are not on screen. */
export function neighbours(layout: Layout, id: string, gone: (id: string) => boolean): string[] {
  const found = locatePanel(layout, id);
  if (!found) return [];
  const root = itemAt(nodesOf(layout), layout.mode === 'fit' ? 0 : found.row);
  const beside: string[] = [];
  for (let depth = found.path.length; depth > 0; depth--) {
    const parent = nodeAt(root, found.path.slice(0, depth - 1));
    if (parent?.type !== 'branch') break;
    const at = itemAt(found.path, depth - 1);
    const tracks = parent.children.map(child => panelOrder(child).filter(other => other !== id && !gone(other)));
    if (itemAt(tracks, at).length) break;
    beside.push(...tracks.slice(0, at).filter(ids => ids.length).at(-1) ?? [], ...tracks.slice(at + 1).find(ids => ids.length) ?? []);
  }
  return beside;
}

/**
 * What `layout` shows otherwise than `whole` without the panels that are not on screen, or nothing. It uses none of the code under test: the splits
 * and groups that are left are those of the screen, and a shown track weighs its own part and that of the absent ones beside it, whichever of the
 * shown tracks have it, one or several in their own ratio.
 */
export function unlike(whole: Layout, layout: Layout): 'groups' | 'share' | undefined {
  const held = panelsOf(whole);
  const visitors = new Set(panelsOf(layout).filter(id => !held.includes(id)));
  const view = visitors.size ? without(layout, visitors) : layout;
  if (!view) return undefined;
  const shown = panelsOf(view);
  /** What is left of a node; a split in a split of the same direction joins it. */
  const left = (node: FreeNode): FreeNode | undefined => {
    if (node.type === 'group') {
      const panels = node.panels.filter(id => shown.includes(id));
      return panels.length ? group(...panels) : undefined;
    }
    const children = node.children.flatMap(child => {
      const part = left(child);
      return part?.type === 'branch' && part.dir === node.dir ? part.children : part ? [part] : [];
    });
    return children.length > 1 ? branch(node.dir, children.map(() => 1), ...children) : children[0];
  };
  const parts = nodesOf(whole).flatMap(node => left(node) ?? []);
  const rows = (nodes: FreeNode[]) => nodes.flatMap(node => view.mode === 'stack' && node.type === 'branch' && node.dir === 'column' ? node.children : [node]);
  const text = (nodes: FreeNode[]) => nodes.map(node => draw({ mode: 'fit', root: node }, { sizes: false })).join(' // ');
  if (text(rows(parts)) !== text(nodesOf(view))) return 'groups';
  // A visitor took its space from its neighbours, so only a screen without one has the exact shares.
  if (visitors.size) return undefined;
  const all = (node: FreeNode): FreeNode[] => node.type === 'group' ? [] : [node, ...node.children.flatMap(all)];
  const drawn = nodesOf(view).flatMap(all);
  const weighs = (node: FreeNode): boolean => {
    if (node.type === 'group') return true;
    const tracks = node.children.map((child, at) => ({ part: left(child), weight: itemAt(node.sizes, at) }));
    const living = tracks.flatMap(({ part, weight }) => part ? [{ part, weight }] : []);
    const screen = drawn.find(each => each.type === 'branch' && each.dir === node.dir && text(each.children) === text(living.map(({ part }) => part)));
    // Its tracks are not one split on screen when some joined another, and a lone one has no share.
    if (living.length < 2 || screen?.type !== 'branch') return true;
    const own = living.map(({ weight }) => weight);
    const takers = Array.from({ length: 2 ** own.length - 1 }, (_, bits) => own.map((weight, at) => (bits + 1) >> at & 1 ? weight : 0));
    const lent = (sums: number[], [next, ...rest]: number[]): boolean => next === undefined
      ? sums.every((sum, at) => Math.abs(sum / total(sums) - itemAt(screen.sizes, at) / total(screen.sizes)) < 1e-3)
      : lent(sums, rest) || takers.some(parts => lent(sums.map((sum, at) => sum + next * itemAt(parts, at) / total(parts)), rest));
    return lent(own, tracks.flatMap(({ part, weight }) => part ? [] : [weight]));
  };
  return nodesOf(whole).flatMap(all).every(weighs) ? undefined : 'share';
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
  /** Tab pairs of the arrangement before the command and after it. It takes in what is on screen at a command; a visit alone adds none. */
  joined: ReadonlySet<string>; joinedAfter: ReadonlySet<string>;
};

/** Every two panels of `layout` that share a tab group. */
export function tabPairs(layout: Layout): string[] {
  const walk = (node: FreeNode): string[] => node.type === 'branch' ? node.children.flatMap(walk)
    : node.panels.flatMap(left => node.panels.filter(right => left < right).map(right => `${left}+${right}`));
  return nodesOf(layout).flatMap(walk);
}

/** The pairs after a command. A panel the person moved leaves its group and joins all of the new one, also those that are not on screen. */
function joinedBy(joined: ReadonlySet<string>, before: Layout, after: Layout, command: Command | undefined): ReadonlySet<string> {
  if (command?.type === 'preset' || command?.type === 'reset') return new Set(tabPairs(after));
  // A move to where the panel already is takes it out of no group.
  const moved = (command?.type === 'move' || command?.type === 'moveBelow') && rowsOf(before) !== rowsOf(after) ? command.panelId : undefined;
  const groups: Set<string>[] = [];
  for (const pair of [...[...joined, ...tabPairs(before)].filter(each => moved === undefined || !each.split('+').includes(moved)), ...tabPairs(after)]) {
    const ids = pair.split('+');
    const met = groups.filter(each => ids.some(id => each.has(id)));
    for (const each of met) groups.splice(groups.indexOf(each), 1);
    groups.push(new Set([...ids, ...met.flatMap(each => [...each])]));
  }
  return new Set(groups.flatMap(ids => tabPairs({ mode: 'fit', root: group(...ids) })));
}

export function play(seed: number): Turn[] {
  const random = randomFrom(seed);
  const all = Array.from({ length: 4 + random(5) }, (_, index) => `x${index}`);
  const viewport = random(3) === 0 ? { visible: 700, fitBaseline: 600, oneRow: 300 } : null;
  const steps = [0, 1, 2].map(() => randomStep(all, viewport, random));
  // Some panels ask for a height, so an edit gives the automatic rows the height they have on screen.
  if (seed % 4 === 0) for (const { ctx } of steps) {
    ctx.viewport = { visible: 700, fitBaseline: 600, oneRow: 300 };
    ctx.spec.rowPreferred = node => 260 + 20 * panelOrder(node).length;
  }
  const first = layoutOf(random(2) ? 'fit' : 'stack', randomTree(shuffled(all, random), random, 'column'));
  let at = 0;
  let state = stage({ version: 2, preset: 'base', layout: first }, itemAt(steps, 0).ctx);
  let placed: ReadonlySet<string> = new Set(all);
  let joined: ReadonlySet<string> = new Set(tabPairs(first));
  const turns: Turn[] = [];
  for (let turn = 0; turn < 8; turn++) {
    const [here, there] = [itemAt(steps, at), itemAt(steps, (at + 1 + random(2)) % 3)];
    const before = state;
    const visited = visit(before, there.ctx);
    const command = randomCommand(before, here.ctx, random);
    state = command ? applyCommand(before, command, here.ctx) : before;
    const joinedAfter = state === before ? joined : joinedBy(joined, before.layout, state.layout, command);
    turns.push({ name: `seed ${seed} turn ${turn} ${JSON.stringify(command)}`, here, there, steps, before, visited, live: stage(visited, here.ctx), back: reload(visited, here.ctx),
      command, after: state, seen: reload(state, there.ctx), placed, joined, joinedAfter });
    joined = joinedAfter;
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

/** Every way a person gives a panel a place: by the menu, or by dragging a tab or, with «group», a whole tab group. */
export const placementKinds = ['menu side', 'menu tab', 'menu last row', 'menu edge', 'drop side', 'drop tab', 'drop tab position', 'drop edge', 'drop last row', 'drop group'] as const;
const groupOf = (layout: Layout, id: string) => locatePanel(layout, id)?.group.panels ?? [];
/** `whole` is a drag of the group itself, by its handle, also when it shows one tab. */
type Placing = { panels: string[]; whole: boolean; target: Target; tabIndex?: number };
const lastRow = { rowAt: 99 };
function randomPlacing(kind: typeof placementKinds[number], layout: Layout, random: Random): Placing | undefined {
  const open = panelsOf(layout);
  const pick = <T>(items: readonly T[]) => items[random(items.length)];
  const panel = itemAt(open, random(open.length));
  const whole = kind === 'drop group';
  const panels = whole ? groupOf(layout, panel) : [panel];
  const how = whole ? itemAt(['side', 'tab', 'tab position', 'edge'], random(4)) : kind;
  const side = itemAt(['left', 'right', 'top', 'bottom'] as const, random(4));
  const beside = pick(open.filter(id => !panels.includes(id)));
  if (how.endsWith('last row')) return kind === 'menu last row' || layout.mode === 'stack' ? { panels, whole, target: lastRow } : undefined;
  if (how.endsWith('edge')) return { panels, whole, target: { root: side } };
  if (beside === undefined) return undefined;
  if (how.endsWith('tab')) return { panels, whole, target: { panelId: beside, position: 'center' } };
  if (!how.endsWith('tab position')) return { panels, whole, target: { panelId: beside, position: side } };
  return { panels, whole, target: { panelId: beside, position: 'center' }, tabIndex: random(groupOf(layout, beside).filter(id => !panels.includes(id)).length + 1) };
}
/** The command as a person gives it. «아래 새 줄로 옮기기» and the bottom band count the rows on screen. */
function placingCommand(kind: string, { panels, whole, target, tabIndex }: Placing, rows: number): Command {
  const named = target === lastRow ? kind.startsWith('drop') ? { below: rows } : { rowAt: rows } : target;
  if (kind === 'menu last row') return { type: 'moveBelow', panelId: itemAt(panels, 0) };
  return kind.startsWith('menu') ? { type: 'move', panelId: itemAt(panels, 0), target: named }
    : { type: 'engineEdit', edit: { kind: 'drop', panels, whole, target: named, ...(tabIndex === undefined ? {} : { tabIndex }) } };
}

/** `layout` after the command alone: a workspace without steps, which has no other arrangement to carry anything into. */
function byDock(layout: Layout, command: Command, primaryId: string): Layout {
  const ids = panelsOf(layout);
  return applyCommand({ version: 2, preset: 'base', layout }, command, { viewport: null, spec: { panelIds: ids, primaryId: ids.includes(primaryId) ? primaryId : itemAt(ids, 0), initialPreset: 'base', presets: [{ id: 'base', layout: group(...ids) }] } }).layout;
}
/**
 * The dock's own result when the person first opens every panel and then names the same place. The same place is
 * - beside a panel, or in its group: that panel. A tab position is before the same visible tab, or right after the last one.
 * - the last row: the last of all rows. It is named past the end, because the dock counts the rows before the panel leaves its own. When that row
 *   then becomes several, `moveBelow` misses the last one, also without steps (#4493, its own change).
 * - an outer edge: the same edge. In Stack a side edge is that of the first row on screen, so of the row that holds it.
 * - in Stack, above or below a panel that is a row by itself: a row of its own, above or below the row that holds the panel. Between two rows of
 *   one column it is that place in the column.
 * A group dragged by its handle is the group as it is in `whole`: `placing` then names all of its tabs, in their order there.
 */
function samePlace(screen: Layout, whole: Layout, kind: string, placing: Placing, primaryId: string): Layout {
  const { panels, target, tabIndex } = placing;
  const run = (layout: Layout, named: Partial<Placing> = {}) => byDock(layout, placingCommand(kind === 'menu last row' ? 'menu' : kind, { ...placing, ...named }, 99), primaryId);
  const [seen, rest] = [screen, whole].map(layout => without(layout, new Set(panels)));
  if (!seen || !rest) return whole;
  if ('panelId' in target && tabIndex !== undefined) {
    const [tabs, all] = [seen, rest].map(layout => groupOf(layout, target.panelId)) as [string[], string[]];
    const next = tabs[tabIndex];
    return run(whole, { tabIndex: next === undefined ? all.indexOf(itemAt(tabs, tabs.length - 1)) + 1 : all.indexOf(next) });
  }
  if (seen.mode === 'fit' || rest.mode === 'fit') return run(whole);
  const holding = (id: string) => rest.rows.findIndex(({ node }) => panelOrder(node).includes(id));
  if ('root' in target && (target.root === 'left' || target.root === 'right')) {
    const at = holding(itemAt(panelsOf(seen), 0));
    const alone = run({ mode: 'stack', rows: [itemAt(rest.rows, at), { node: { ...group(...panels), active: panels.find(id => id === frontOf(whole, id)) ?? itemAt(panels, 0) } }] });
    return { mode: 'stack', rows: [...rest.rows.slice(0, at), ...(alone.mode === 'stack' ? alone.rows : []), ...rest.rows.slice(at + 1)] };
  }
  if ('panelId' in target && (target.position === 'top' || target.position === 'bottom')) {
    const above = target.position === 'top';
    const own = seen.rows.findIndex(({ node }) => panelOrder(node).includes(target.panelId));
    const beside = seen.rows[own + (above ? -1 : 1)];
    const row = holding(target.panelId);
    if (itemAt(seen.rows, own).node.type === 'group' && !(beside && holding(itemAt(panelOrder(beside.node), 0)) === row)) return run(whole, { target: { below: above ? row : row + 1 } });
  }
  return run(whole);
}

/** A command that places panels while others are absent. `all` is the arrangement it ran on, `opened` and `expected` that of the full step after it. */
export type Placement = { name: string; kind: typeof placementKinds[number]; visitors: string[]; before: WorkspaceState; after: WorkspaceState; still: boolean; whole: boolean; absent: number; all: Layout; opened: Layout; expected: Layout };
export function placementsOf({ name, before, here: { ctx } }: Turn): Placement[] {
  const old = wholeOf(before);
  const visitors = panelsOf(before.layout).filter(id => !panelsOf(old).includes(id));
  // Any command takes in the panels nobody placed.
  const all = visitors.length ? wholeOf(applyCommand(before, { type: 'resizeEdge', edge: 'left', px: 123 }, ctx)) : old;
  if (panelsOf(all).length === panelsOf(before.layout).length) return [];
  const random = randomFrom([...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 1_000_003, 7));
  return placementKinds.flatMap(kind => {
    const placing = randomPlacing(kind, before.layout, random);
    if (!placing) return [];
    const command = placingCommand(kind, placing, nodesOf(before.layout).length);
    const after = applyCommand(before, command, ctx);
    // Such as a tab that is in front of that group already. Then nothing takes in the panels nobody placed either.
    if (after === before) return [];
    const still = alike(before.layout, byDock(before.layout, command, ctx.spec.primaryId), { sizes: false, lead: () => true });
    const { panels: _putAway, ...open } = after;
    const panels = placing.whole ? groupOf(all, itemAt(placing.panels, 0)) : placing.panels;
    const ids = panelsOf(all);
    const opened = stage(open, { viewport: null, spec: { ...ctx.spec, panelIds: ids, awayIds: new Set() } }).layout;
    return [{ name: `${name.split(' {')[0]} ${JSON.stringify(command)}`, kind, visitors, before, after, still, whole: placing.whole, absent: panels.length - placing.panels.length,
      all, opened, expected: still ? all : samePlace(before.layout, all, kind, { ...placing, panels }, ctx.spec.primaryId) }];
  });
}

/** The smallest part of `layout` that holds all of `ids`. */
function smallest(layout: Layout, ids: readonly string[]): FreeNode | undefined {
  const holds = (node: FreeNode) => ids.every(id => panelOrder(node).includes(id));
  let part = nodesOf(layout).find(holds);
  while (part?.type === 'branch') {
    const inner: FreeNode | undefined = part.children.find(holds);
    if (!inner) break;
    part = inner;
  }
  return part;
}
/**
 * The visitor that `all` holds inside a split of `whole`, though the screen does not show it among the panels of that split. Such a split shows less
 * on `screen` than it has, so a visitor beside what is left of it may seem to be in it. After its last track, or before its first, it is not in it.
 * A split that another visitor joined there shows others too, so the next one may stand between its tracks. The splits in it are still looked at.
 */
export function opensSplit(whole: Layout, screen: Layout, all: Layout, visitors: readonly string[]): string | undefined {
  const splits = (node: FreeNode): FreeNode[] => node.type === 'group' ? [] : [node, ...node.children.flatMap(splits)];
  const open = panelsOf(screen);
  return nodesOf(whole).flatMap(splits).flatMap(split => {
    const own = panelOrder(split);
    const left = own.filter(id => open.includes(id));
    if (!left.length || left.length === own.length) return [];
    const [seen, now] = [smallest(screen, left), smallest(all, own)];
    const tracks = now?.type === 'branch' ? now.children.map(panelOrder) : [];
    const held = tracks.map(ids => ids.some(id => own.includes(id)));
    if (held[0] === false || held.at(-1) === false) return [];
    const inside = tracks.flat();
    return visitors.filter(id => inside.includes(id) && seen && !panelOrder(seen).includes(id));
  })[0];
}
