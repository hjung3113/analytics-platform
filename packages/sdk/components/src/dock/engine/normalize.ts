import { isRecord } from '@ap/contracts';
import { removePanels } from './edit';
import { CAP, UNIT, allot } from './shares';
import { flattenChild, isBranchRecord, validSizes, type FreeBranch, type FreeNode } from './tree';

/** Drop invalid or duplicate entries in reading input order. Missing IDs are handled by the caller. */
export function normalizeTree(
  input: unknown,
  allowed?: ReadonlySet<string>,
  readSizes?: (branch: Record<string, unknown>, count: number) => number[] | undefined,
): FreeNode | null {
  const known = new Set<string>();
  const unknown = new Set<string>();
  const visiting = new Set<object>();
  function visit(value: unknown): FreeNode | null {
    if (!isRecord(value) || visiting.has(value)) return null;
    if (value.type === 'group' && Array.isArray(value.panels)) {
      let accepted: string[] | undefined;
      for (let index = 0; index < value.panels.length; index++) {
        const id: unknown = value.panels[index];
        if (typeof id !== 'string' || known.has(id)) {
          accepted ??= value.panels.slice(0, index);
          continue;
        }
        known.add(id);
        if (allowed && !allowed.has(id)) unknown.add(id);
        accepted?.push(id);
      }
      const panels = accepted ?? value.panels;
      const first: unknown = panels[0];
      if (typeof first !== 'string') return null;
      const active = typeof value.active === 'string' && (!allowed || allowed.has(value.active)) && panels.includes(value.active)
        ? value.active
        : (allowed ? panels.find((id) => allowed.has(id)) : undefined) ?? first;
      if (!accepted && active === value.active && Object.keys(value).length === 3) {
        return value as FreeNode;
      }
      return { type: 'group', panels, active };
    }
    if (!isBranchRecord(value)) return null;
    const { children, dir, sizes } = value;
    const weights = readSizes ? readSizes(value, children.length) : validSizes(sizes, children.length) ? sizes : undefined;
    let kept: FreeNode[] | undefined;
    let keptSizes: number[] | undefined;
    let flatten = false;
    visiting.add(value);
    for (let index = 0; index < children.length; index++) {
      const child: unknown = children[index];
      const repaired = visit(child);
      if (!repaired) {
        kept ??= children.slice(0, index) as FreeNode[];
        keptSizes ??= weights?.slice(0, index) ?? Array<number>(index).fill(UNIT);
      } else {
        if (repaired !== child) kept ??= children.slice(0, index) as FreeNode[];
        kept?.push(repaired);
        keptSizes?.push(weights?.[index] ?? UNIT);
        flatten ||= repaired.type === 'branch' && repaired.dir === dir;
      }
    }
    visiting.delete(value);
    const nodes = kept ?? children as FreeNode[];
    if (nodes.length < 2) return nodes[0] ?? null;
    if (!kept && !flatten && weights && weights === sizes && Object.keys(value).length === 4) return value as FreeNode;
    const nextSizes = keptSizes ?? weights ?? Array<number>(nodes.length).fill(UNIT);
    const bounded = !weights && nextSizes.length * UNIT > CAP ? allot(CAP, nextSizes) : nextSizes;
    let branch: FreeBranch = { type: 'branch', dir, sizes: bounded, children: nodes };
    if (!flatten) return branch;
    for (let index = 0; index < branch.children.length; index += 1) {
      const child = branch.children[index];
      if (child?.type === 'branch' && child.dir === dir) {
        branch = flattenChild(branch, index, child).branch;
        index += child.children.length - 1;
      }
    }
    return branch;
  }
  const root = visit(input);
  if (!root || !unknown.size) return root;
  const { layout } = removePanels({ mode: 'fit', root }, unknown);
  return layout?.mode === 'fit' ? layout.root : null;
}
