// Who has the space of an absent panel in a workspace whose steps lack some (#4493). One rule: it goes to the panels on screen that had it, in their own
// ratio. `memory.receivers` names them for each panel, and one without a name there is shared by all tracks beside it.
// A name stands for its track, so the list follows the commands: a panel that splits a named one had a part of the space and joins it (`withNames`); one
// that moves away or is deleted leaves it to those that stay in its track (`withoutNames`). A new track at an outer edge took its space from all and
// had none of what was lent, so the others are named then.
import { itemAt } from '../../itemAt';
import { FULL, allot, refine, sumWeights } from '../../dock/engine/shares';
import { locate, panelOrder, type FreeBranch, type FreeNode, type Layout } from '../../dock/engine/tree';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import type { WorkspaceSpec, WorkspaceState } from './types';

/** The absent panels of a layout, and the panels that `id`, a panel of a track of `parent`, lends its space to. */
export type Absence = { ids: ReadonlySet<string>; namesOf: (id: string, parent: FreeBranch) => readonly string[] };

const isAbsent = (node: FreeNode, { ids }: Absence) => panelOrder(node).every(id => ids.has(id));
const holds = (node: FreeNode, ids: readonly string[]) => ids.some(id => locate(node, id));

/** The panels the space of `id` is lent to: those it was taken from, or for a panel nobody placed the one it is declared beside. */
export function namesOf({ memory }: WorkspaceState, spec: WorkspaceSpec, id: string, parent: FreeBranch): readonly string[] {
  const { receivers } = memory ?? {};
  const split = spec.panelSplits?.[id];
  return (receivers && Object.hasOwn(receivers, id) ? receivers[id] : undefined) ?? (parent.dir === 'row' && split && 'before' in split ? [split.before] : []);
}

const isFree = (state: WorkspaceState, id: string) => (intentOf(state, id)?.place.at ?? 'free') === 'free';
/** All share the space of a panel the user placed and then put away. This reads the state and not the step's declaration, because every step must see the same arrangement. */
const mayLend = (state: WorkspaceState, id: string) => isFree(state, id) || !state.memory?.marked?.includes(id);
/** The names that count while `id` is absent. A panel that is put away gives its space back only to those it was taken from, not to the declared one. */
export const lendsTo = (state: WorkspaceState, spec: WorkspaceSpec, id: string, parent: FreeBranch) =>
  mayLend(state, id) && (isFree(state, id) || state.memory?.receivers?.[id]) ? namesOf(state, spec, id, parent) : [];

/** The tracks of `parent` that have the space of the absent one at `index`; none when all share it. */
export function takersOf(parent: FreeBranch, index: number, absent: Absence): number[] {
  const names = panelOrder(itemAt(parent.children, index)).flatMap(id => absent.namesOf(id, parent));
  return parent.children.flatMap((child, at) => holds(child, names) && !isAbsent(child, absent) ? [at] : []);
}

/** `node` with the space of its absent tracks given to those that have it. Tracks that all share are left, as taking them out does the same. */
export function lent(node: FreeNode, absent: Absence): FreeNode {
  if (node.type === 'group' || !panelOrder(node).some(id => absent.ids.has(id))) return node;
  const children = node.children.map(child => lent(child, absent));
  const loans = isAbsent(node, absent) ? [] : node.children.flatMap((child, index) => {
    const takers = isAbsent(child, absent) ? takersOf(node, index, absent) : [];
    return takers.length ? [{ index, takers }] : [];
  });
  // The parts of a loan are whole weights, so they need weights as fine as `sameRatios` compares. Finer ones would hide how coarse the stored ones are.
  const own = loans.some(({ takers }) => takers.length > 1) ? refine(node.sizes, Math.max(1, Math.ceil(FULL / 10 / sumWeights(node.sizes)))) : node.sizes;
  const sizes = [...own];
  for (const { index, takers } of loans) {
    const parts = allot(itemAt(own, index), takers.map(at => itemAt(own, at)));
    takers.forEach((at, part) => { sizes[at] = itemAt(sizes, at) + itemAt(parts, part); });
  }
  return { ...node, sizes, children };
}

/** The split in which `id` and `other` stand in two tracks, and the numbers of these. */
function apart(layout: Layout, id: string, other: string): { parent: FreeBranch; own: number; at: number } | undefined {
  let node = layout.mode === 'fit' ? layout.root : layout.rows.find(row => locate(row.node, id))?.node;
  while (node?.type === 'branch') {
    const { children } = node;
    const [own, at] = [id, other].map(panel => children.findIndex(child => locate(child, panel))) as [number, number];
    if (own < 0 || at < 0) return undefined;
    if (own !== at) return { parent: node, own, at };
    node = children[own];
  }
  return undefined;
}

function withLists(state: WorkspaceState, lists: readonly (readonly [string, readonly string[]])[]): WorkspaceState {
  if (!lists.length) return state;
  const { receivers, ...memory } = state.memory ?? {};
  const entries = Object.entries({ ...receivers, ...Object.fromEntries(lists.map(([id, names]) => [id, [...new Set(names)]])) }).filter(([, names]) => names.length);
  return { ...state, memory: { ...memory, ...(entries.length ? { receivers: Object.fromEntries(entries) } : {}) } };
}

/** `state` once `gone` leave their places in `whole`: what stays in the track of a name stands in for it. */
export function withoutNames(state: WorkspaceState, whole: Layout, gone: readonly string[]): WorkspaceState {
  return withLists(state, Object.entries(state.memory?.receivers ?? {}).flatMap(([id, names]) => gone.includes(id) || !names.some(name => gone.includes(name)) ? []
    : [[id, names.flatMap(name => {
      const found = gone.includes(name) ? apart(whole, id, name) : undefined;
      return found ? panelOrder(itemAt(found.parent.children, found.at)) : [name];
    }).filter(name => !gone.includes(name))] as const]));
}

/** Panels a command gave a place: beside or with the panel `target`, or without one at an outer edge. */
type Added = { ids: readonly string[]; native?: boolean; target?: string };

/**
 * `state` once `added` have their place in `whole`. In a track with others they have a part of whatever is lent to it, so only a new track may need a name.
 * After a `native` drop at an outer edge all tracks weigh the same, so the new one took its part of the lent space too.
 */
export function withNames(state: WorkspaceState, spec: WorkspaceSpec, whole: Layout, { ids: added, native, target }: Added): WorkspaceState {
  const shown = layoutPanelOrder(state.layout);
  return withLists(state, layoutPanelOrder(whole).flatMap(id => {
    const found = added.includes(id) ? undefined : apart(whole, id, itemAt(added, 0));
    if (!found) return [];
    const { parent, own, at } = found;
    const names = lendsTo(state, spec, id, parent);
    const others = parent.children.filter((_, index) => index !== own && index !== at);
    const named = others.filter(child => holds(child, names));
    if (named.length) return target !== undefined && named.some(child => locate(child, target)) ? [[id, [...names, ...added]] as const] : [];
    const isLent = mayLend(state, id) && !holds(itemAt(parent.children, own), shown);
    return target === undefined && !native && isLent && others.length ? [[id, [...names, ...others.flatMap(panelOrder)]] as const] : [];
  }));
}
