import { cellOf } from '@ap/kernel/host';
import { liveTabsKey } from './liveTabsKey';

/** `new`: this pair is not remembered and the tab has one screen, so the list puts the two side by side. */
export type StoredPairArrangement = { kind: 'pair'; share: number } | { kind: 'dock' } | { kind: 'new' };

type RawNode = { type?: string; dir?: string; active?: string; panes?: string[]; children?: RawNode[]; sizes?: number[] };
type RawSheet = { id?: string; panes?: { id?: string }[]; tree?: RawNode; arrangements?: RawNode[]; first?: string; originalPane?: string };
type RawDoc = { v?: number; board?: { v?: number; sheets?: RawSheet[] }; closed?: { sheet?: RawSheet }[] };

const lonePane = (node: RawNode | undefined): string | null =>
  node?.type === 'group' && Array.isArray(node.panes) && node.panes.length === 1 && node.active === node.panes[0] ? node.panes[0] : null;

const classify = (node: RawNode | undefined, first: string, side: string): StoredPairArrangement | null => {
  if (!node) return null;
  if (node.type === 'group') {
    const p = node.panes;
    return Array.isArray(p) && p.length === 2 && ((p[0] === first && p[1] === side) || (p[0] === side && p[1] === first))
      && (node.active === first || node.active === side) ? { kind: 'dock' } : null;
  }
  if (node.type !== 'branch' || (node.dir !== 'row' && node.dir !== 'column')
    || !Array.isArray(node.children) || node.children.length !== 2
    || !Array.isArray(node.sizes) || node.sizes.length !== 2) return null;
  const [s0, s1] = node.sizes;
  if (typeof s0 !== 'number' || typeof s1 !== 'number' || !Number.isFinite(s0) || !Number.isFinite(s1)
    || s0 <= 0 || s1 <= 0 || Math.abs(s0 + s1 - 100) > 0.01) return null;
  const l = lonePane(node.children[0]);
  const r = lonePane(node.children[1]);
  if (l === first && r === side) return node.dir === 'row' ? { kind: 'pair', share: s0 } : { kind: 'dock' };
  return l === side && r === first ? { kind: 'dock' } : null;
};

/** The panes of a stored tree, null where it is no tree. */
const leavesOf = (node: RawNode | undefined): string[] | null => {
  if (node?.type === 'group') return Array.isArray(node.panes) ? node.panes : null;
  if (node?.type !== 'branch' || !Array.isArray(node.children)) return null;
  const parts = node.children.map(leavesOf);
  return parts.includes(null) ? null : parts.flatMap(part => part ?? []);
};

/**
 * Small read-only start-up reader (#4978): reads one side screen's stored arrangement from `sessionStorage`
 * Null is «not certain»: `pair` and `new` are said only where the list ends with the two side by side. It works
 * without importing `liveTabsSession`, `liveTabs`, or any board code at run time.
 */
export function readStoredPairArrangement(owner: string, tab: string, side: string, promoted?: string): StoredPairArrangement | null {
  if (!tab || !side) return null;
  try {
    const raw = sessionStorage.getItem(liveTabsKey(owner));
    if (raw === null) return { kind: 'new' };
    const data = JSON.parse(raw) as RawDoc;
    if (data?.v !== 1 || (data.board?.v !== 2 && data.board?.v !== 3)) return null;
    const sheet = data.board.sheets?.find(s => s?.id === tab) ?? data.closed?.find(c => c?.sheet?.id === tab)?.sheet;
    if (!sheet) return Array.isArray(data.board.sheets) ? { kind: 'new' } : null;
    const panes = sheet.panes;
    const first = promoted ?? sheet.originalPane ?? (sheet.first === undefined ? panes?.[0]?.id : undefined);
    if (!Array.isArray(panes) || typeof first !== 'string' || !first || first === side) return null;
    // Current tree of this exact pair: an invalid one makes the full reader refuse the list, so stop with null.
    if (panes.length === 2 && panes[0]?.id === first && panes[1]?.id === side) return classify(sheet.tree, first, side);
    const remembered = Array.isArray(sheet.arrangements) ? sheet.arrangements : [];
    for (const tree of remembered) {
      const found = classify(tree, first, side);
      if (found) return found;
    }
    // Two screens or more: the list goes on from their arrangement. The cell of the first one: the list gives that another id.
    if (panes.length > 1 || cellOf(first) === cellOf(side)) return null;
    // Any remembered tree holding the side's cell (or unreadable) can shape this pair, so only say `new` when none does.
    const sideCell = cellOf(side);
    return remembered.some(tree => { const leaves = leavesOf(tree); return leaves === null || leaves.some(id => cellOf(id) === sideCell); }) ? null : { kind: 'new' };
  } catch {
    // Unreadable storage or text falls back to default split.
  }
  return null;
}
