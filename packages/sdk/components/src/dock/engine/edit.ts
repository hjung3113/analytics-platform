import { drawTracks, type Limits } from './draw';
import { CAP, FULL, allot, divmod, rebase, refine, roundProduct, sumWeights } from './shares';
import { flattenChild, isStackRowNode, layoutAddress, locate, locatePanel, panelOrder, type Edge, type FlattenShares, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type LayoutAddress, type StackRow } from './tree';

type Fraction = { w: number; of: number };
type SlotBase = {
  panels: string[];
  path: number[];
  index: number;
  row?: number;
  remaining?: FreeNode;
  rowsAfter?: FreeNode[];
};
export type Slot = SlotBase & (
  | { tab: { group: string[]; at: number }; share?: undefined }
  | { share: { px?: number } }
  | {
    share: Fraction;
    recipient?: string;
    branch: FreeBranch;
    collapsed?: FreeBranch;
    survivorWeight?: number;
    flatten?: FlattenShares;
    after?: number[];
    flattenAt?: number;
  }
);

export function flattenOf(slot: Slot | undefined): FlattenShares | undefined {
  return slot && 'flatten' in slot ? slot.flatten : undefined;
}

export type Target =
  | { rowAt: number; px?: number }
  | { panelId: string; position: 'center' | Edge }
  | { root: Edge }
  | { below: number; px?: number };

/**
 * A part of a layout: a whole row (in Fit the whole), or the `tracks` from one index up to another, but not all, of the split at `path` in it.
 * The commands have no such target. It places a panel nobody placed (`withPlacesOf`).
 */
export type Part = { row: number; path: readonly []; tracks?: undefined } | { row: number; path: readonly number[]; tracks: readonly [number, number] };
type PartTarget = { part: Part; position: Edge };

export type Share =
  | { ofTarget: number }
  | { ofBranch: number }
  | { exact: Fraction };

type CreditOf = (child: FreeNode, parent: FreeBranch) => number | undefined;
type EditResult = { layout: Layout; rebased: boolean };

function trackWeight(sizes: readonly number[], index: number): number {
  const weight = sizes[index];
  if (weight === undefined) throw new RangeError('dock: missing track weight');
  return weight;
}

export function removePanels(
  layout: Layout,
  ids: ReadonlySet<string>,
  creditOf?: CreditOf,
  { activeFallback = 'adjacent' }: { activeFallback?: 'first' | 'adjacent' | 'left' } = {},
): { layout: Layout | null; slots: Slot[]; rebased: boolean } {
  const slots: Slot[] = [];
  let rebased = false;
  const path: number[] = [];
  const location = (row?: number) => row === undefined ? { path: [...path] } : { path: [...path], row };

  function remove(node: FreeNode, row?: number): FreeNode | null {
    if (node.type === 'group') {
      const [only] = node.panels;
      if (node.panels.length === 1 && only !== undefined) return ids.has(only) ? null : node;
      if (!node.panels.some(id => ids.has(id))) return node;
      const panels = node.panels.filter((id) => !ids.has(id));
      const [first] = panels;
      if (first === undefined) return null;
      const previous = node.panels.indexOf(node.active);
      const next = node.panels.slice(0, previous).reduce((count, id) => count + Number(!ids.has(id)), 0);
      // `next` is the nearest remaining tab on the right of the front one, and the one before it the nearest on the left. With none there it is the first.
      const fallbackIndex = activeFallback === 'first' ? 0 : activeFallback === 'left' ? next - 1 : Math.min(next, panels.length - 1);
      const active = panels.includes(node.active) ? node.active : panels[fallbackIndex] ?? first;
      const remaining: FreeGroup = { type: 'group', panels, active };
      for (const [index, id] of node.panels.entries()) {
        if (ids.has(id)) slots.push({ ...location(row), panels: [id], index, remaining, tab: { group: node.panels, at: index } });
      }
      return remaining;
    }

    const removedAt = slots.length;
    let children: (FreeNode | null)[] | undefined;
    let survivors = node.children.length;
    for (const [index, child] of node.children.entries()) {
      path.push(index);
      const next = remove(child, row);
      path.pop();
      if (next === child && !children) continue;
      children ??= node.children.slice(0, index);
      children.push(next);
      if (!next) survivors--;
    }
    if (!children) return node;
    if (survivors === 0) return null;
    const direct = slots.length;
    let branch: FreeBranch;
    if (survivors === children.length) {
      branch = { ...node, children: children as FreeNode[] };
    } else {
      const sizes = creditOf ? [...node.sizes] : node.sizes;
      const total = sumWeights(sizes);
      const remaining: FreeNode[] = [];
      const indices: number[] = [];
      for (const [index, departed] of node.children.entries()) {
        const child = children[index];
        if (child) {
          remaining.push(child);
          indices.push(index);
          continue;
        }
        const recipientIndex = creditOf?.(departed, node);
        const receiver = recipientIndex === undefined ? undefined : children[recipientIndex];
        const recipient = receiver ? panelOrder(receiver)[0] : undefined;
        const weight = trackWeight(node.sizes, index);
        if (recipientIndex !== undefined && receiver) sizes[recipientIndex] = trackWeight(sizes, recipientIndex) + weight;
        slots.push({
          ...location(row), panels: panelOrder(departed), index, share: { w: weight, of: total },
          branch: node, ...(survivors === 1 ? { collapsed: node } : {}), ...(recipient ? { recipient } : {}),
        });
      }
      const keptSizes = indices.map(index => trackWeight(sizes, index));
      if (creditOf) {
        // The saved branch contains the surviving tracks and their credits.
        // Departures without a recipient no longer contribute to its budget.
        const creditedTotal = sumWeights(keptSizes);
        for (let index = direct; index < slots.length; index++) {
          const slot = slots[index];
          if (slot && 'branch' in slot && slot.recipient) slot.share.of = creditedTotal;
        }
      }
      if (survivors === 1) {
        const [child] = remaining;
        const [index] = indices;
        if (!child || index === undefined) throw new RangeError('dock: missing surviving track');
        for (const slot of slots.slice(direct)) {
          slot.remaining = child;
          if ('collapsed' in slot && slot.collapsed) {
            // Reopening this slot repays only its own credit, leaving the other departures' credits in place.
            const survivorWeight = trackWeight(sizes, index) - (slot.recipient ? slot.share.w : 0);
            if (survivorWeight !== node.sizes[index]) slot.survivorWeight = survivorWeight;
          }
        }
        return child;
      }
      branch = { ...node, children: remaining, sizes: keptSizes };
    }
    for (let index = 0; index < branch.children.length; index += 1) {
      const child = branch.children[index];
      if (child?.type !== 'branch' || child.dir !== branch.dir) continue;
      const flattened = flattenChild(branch, index, child);
      for (const slot of slots.slice(removedAt)) {
        if (!('collapsed' in slot) || !slot.collapsed || slot.path.length !== path.length + 1 || slot.remaining !== child) continue;
        const collapsed = slot.collapsed;
        const [lead] = panelOrder(child);
        if (lead === undefined) continue;
        slot.collapsed = { ...collapsed, children: collapsed.children.map(original => locate(original, lead) ? child : original) };
        slot.flatten = { k: flattened.k, before: [...branch.sizes, ...collapsed.sizes] };
        slot.after = flattened.branch.sizes;
        slot.flattenAt = index;
        slot.remaining = flattened.branch;
      }
      branch = flattened.branch;
      rebased ||= flattened.rebased;
      index += child.children.length - 1;
    }
    for (const slot of slots.slice(direct)) slot.remaining = branch;
    return branch;
  }

  if (layout.mode === 'fit') {
    const root = remove(layout.root);
    return { layout: root && (root === layout.root ? layout : { mode: 'fit', root }), slots, rebased };
  }

  const rows: StackRow[] = [];
  for (const [index, row] of layout.rows.entries()) {
    const node = remove(row.node, index);
    if (node && isStackRowNode(node)) {
      rows.push(node === row.node ? row : { ...row, node });
    } else if (node) {
      // A collapsed column branch becomes top-level stack rows in the same order.
      const heights = row.px === undefined ? [] : allot(row.px, node.sizes);
      for (const [at, child] of node.children.entries()) {
        if (!isStackRowNode(child)) continue;
        const px = heights[at];
        rows.push(px ? { node: child, px } : { node: child });
      }
    } else {
      slots.push({ panels: panelOrder(row.node), path: [], index: rows.length, share: row.px === undefined ? {} : { px: row.px } });
    }
  }
  const rowsAfter = rows.map(({ node }) => node);
  for (const slot of slots) {
    if (slot.share && !('w' in slot.share)) slot.rowsAfter = rowsAfter;
  }
  const next = rows.length === layout.rows.length && rows.every((row, index) => row === layout.rows[index])
    ? layout : { mode: 'stack' as const, rows };
  return { layout: rows.length ? next : null, slots, rebased };
}

function splitWeight(weight: number, share: number): number {
  return Math.max(1, Math.min(weight - 1, roundProduct(weight, share, FULL)));
}

function appendWeight(total: number, share: Share): number {
  if ('exact' in share) return Math.max(1, roundProduct(total, share.exact.w, share.exact.of - share.exact.w));
  const percent = 'ofBranch' in share ? share.ofBranch : share.ofTarget;
  return Math.max(1, roundProduct(total, percent, FULL - percent));
}

function shareOfTarget(share: Share): number {
  if ('ofTarget' in share) return share.ofTarget;
  if ('ofBranch' in share) return share.ofBranch;
  return roundProduct(FULL, share.exact.w, share.exact.of);
}

function replaceAt<T>(items: T[], index: number, item: T): T[] {
  const result = [...items];
  result[index] = item;
  return result;
}

function replaceNode(
  node: FreeNode,
  path: readonly number[],
  update: (node: FreeNode) => FreeNode,
  flatten?: (parent: FreeBranch, index: number, child: FreeBranch) => FreeBranch,
): FreeNode {
  if (path.length === 0) return update(node);
  if (node.type !== 'branch') return node;
  const [index] = path;
  if (index === undefined) return node;
  const oldChild = node.children[index];
  if (!oldChild) return node;
  const child = replaceNode(oldChild, path.slice(1), update, flatten);
  if (child === oldChild) return node;
  const parent = { ...node, children: replaceAt(node.children, index, child) };
  return flatten && child.type === 'branch' && child.dir === parent.dir ? flatten(parent, index, child) : parent;
}

function updateLayout(layout: Layout, row: number, update: (root: FreeNode) => FreeNode): Layout {
  if (layout.mode === 'fit') {
    const root = update(layout.root);
    return root === layout.root ? layout : { mode: 'fit', root };
  }
  const old = layout.rows[row];
  if (!old) return layout;
  const node = update(old.node);
  if (node === old.node || !isStackRowNode(node)) return layout;
  return { mode: 'stack', rows: replaceAt(layout.rows, row, { ...old, node }) };
}

export function activate(layout: Layout, panelId: string): Layout {
  const match = locatePanel(layout, panelId);
  if (!match || match.group.active === panelId) return layout;
  return updateLayout(layout, match.row, (root) =>
    replaceNode(root, match.path, () => ({ ...match.group, active: panelId })),
  );
}

type RestoreTarget =
  | { slot: Slot; row: number; path: number[]; index: number; deferFlatten?: boolean }
  | { slot: Slot; below: number };

function insertAt<T>(items: T[], index: number, ...added: T[]): T[] {
  return [...items.slice(0, index), ...added, ...items.slice(index)];
}

export function insert(
  layout: Layout,
  group: FreeNode,
  target: Target | PartTarget | RestoreTarget,
  share: Share,
  at?: { tabIndex: number },
): EditResult {
  if ('slot' in target) {
    return group.type === 'group' ? insertAtSlot(layout, group, target) : { layout, rebased: false };
  }
  let rebased = false;
  if ('below' in target || ('rowAt' in target && layout.mode === 'stack')) {
    if (layout.mode !== 'stack' || !isStackRowNode(group)) return { layout, rebased };
    const row = target.px === undefined ? { node: group } : { node: group, px: target.px };
    const index = 'below' in target ? target.below : target.rowAt;
    return { layout: { mode: 'stack', rows: insertAt(layout.rows, index, row) }, rebased };
  }
  const found = 'panelId' in target ? locatePanel(layout, target.panelId) : undefined;
  if ('panelId' in target && !found) return { layout, rebased };
  const match = 'part' in target ? target.part : found;
  const position = 'rowAt' in target ? 'bottom' : 'root' in target ? target.root : target.position;
  if (position === 'center' && found && group.type === 'group') {
    const { group: old, row, path } = found;
    const tabIndex = at?.tabIndex ?? old.panels.length;
    return {
      layout: updateLayout(layout, row, (root) => replaceNode(root, path, () => ({
        type: 'group', panels: insertAt(old.panels, tabIndex, ...group.panels), active: at ? old.active : group.active,
      }))),
      rebased,
    };
  }

  const tracks = 'part' in target ? target.part.tracks : undefined;
  if (layout.mode === 'stack' && (position === 'top' || position === 'bottom') && !tracks && (match?.path.length ?? 0) === 0) {
    const row = match?.row ?? (position === 'top' ? 0 : layout.rows.length - 1);
    return insert(layout, group, { below: position === 'top' ? row : row + 1 }, share);
  }

  const dir: FreeBranch['dir'] = position === 'left' || position === 'right' ? 'row' : 'column';
  const before = position === 'left' || position === 'top';

  function siblings(branch: FreeBranch, index: number, split?: number): FreeBranch {
    let sizes = branch.sizes;
    let weight: number;
    if (split === undefined) {
      let total = sumWeights(sizes);
      weight = appendWeight(total, share);
      if (total + weight > CAP) {
        sizes = rebase(sizes);
        total = FULL;
        weight = appendWeight(total, share);
        rebased = true;
      }
      if (total + weight > CAP) {
        weight = splitWeight(FULL - sizes.length, shareOfTarget(share));
        sizes = allot(FULL - sizes.length - weight, sizes).map((entry) => entry + 1);
      }
    } else {
      const targetWeight = sizes[split];
      if (targetWeight === undefined) return branch;
      if (targetWeight === 1 && sumWeights(sizes) * 2 > CAP) {
        sizes = rebase(sizes);
        rebased = true;
      }
      if (sizes[split] === 1) sizes = refine(sizes, 2);
      const adjusted = trackWeight(sizes, split);
      weight = splitWeight(adjusted, shareOfTarget(share));
      sizes = replaceAt(sizes, split, adjusted - weight);
    }
    return {
      ...branch,
      sizes: insertAt(sizes, index, weight),
      children: insertAt(branch.children, index, group),
    };
  }

  function wrap(node: FreeNode): FreeBranch {
    const weight = splitWeight(FULL, shareOfTarget(share));
    const sizes = before ? [weight, FULL - weight] : [FULL - weight, weight];
    const children = before ? [group, node] : [node, group];
    return { type: 'branch', dir, sizes, children };
  }

  function joined(parent: FreeBranch, index: number, child: FreeNode): FreeBranch {
    if (child.type !== 'branch' || child.dir !== parent.dir) return parent;
    const flattened = flattenChild(parent, index, child);
    rebased ||= flattened.rebased;
    return flattened.branch;
  }

  /** The tracks give the space together, and keep their ratios. */
  function besideTracks(branch: FreeBranch, [from, to]: readonly [number, number]): FreeBranch {
    const sizes = branch.sizes.slice(from, to);
    const children = branch.children.slice(from, to);
    const [first] = children;
    if (!first) return branch;
    const part = children.length === 1 ? first : { ...branch, sizes, children };
    const unit = joined(wrap(part), before ? 1 : 0, part);
    return joined({
      ...branch,
      sizes: [...branch.sizes.slice(0, from), sumWeights(sizes), ...branch.sizes.slice(to)],
      children: [...branch.children.slice(0, from), unit, ...branch.children.slice(to)],
    }, from, unit);
  }

  const next = updateLayout(layout, match?.row ?? 0, (root) => {
    const path = match?.path ?? [];
    if (tracks) return replaceNode(root, path, (node) => node.type === 'branch' ? besideTracks(node, tracks) : node);
    if (path.length === 0) {
      if (root.type === 'branch' && root.dir === dir) {
        const index = 'rowAt' in target ? target.rowAt : before ? 0 : root.children.length;
        return siblings(root, index);
      }
      if ('rowAt' in target && target.rowAt === 0) {
        const wrapped = wrap(root);
        return { ...wrapped, sizes: [...wrapped.sizes].reverse(), children: [...wrapped.children].reverse() };
      }
      return wrap(root);
    }
    const index = path.at(-1);
    if (index === undefined) return root;
    return replaceNode(root, path.slice(0, -1), (parent) => {
      if (parent.type !== 'branch') return parent;
      const child = parent.children[index];
      if (!child) return parent;
      if (parent.dir === dir) return siblings(parent, before ? index : index + 1, index);
      return { ...parent, children: replaceAt(parent.children, index, wrap(child)) };
    });
  });
  return { layout: next, rebased };
}

/** Native Dockview read-back kept the shares of every branch whose ordered shape survived a drop. */
export function insertDrop(
  before: Layout,
  removed: Layout,
  group: FreeGroup,
  target: Target,
  at?: { tabIndex: number },
): Layout {
  const placed = insert(removed, group, target, { ofTarget: FULL / 2 }, at).layout;
  if (placed === removed) return removed;

  const shapes = new Map<string, number>();
  const known = new Map<number, number[]>();
  const priorShapes = new WeakMap<FreeNode, number>();
  function intern(key: string): number {
    const existing = shapes.get(key);
    if (existing !== undefined) return existing;
    const id = shapes.size;
    shapes.set(key, id);
    return id;
  }
  const groupShape = (node: FreeGroup) => intern(JSON.stringify([...node.panels].sort()));
  const branchShape = (node: FreeBranch, children: number[]) => intern(JSON.stringify([node.dir, ...children]));
  function collect(node: FreeNode): number {
    const id = node.type === 'group' ? groupShape(node) : branchShape(node, node.children.map(collect));
    priorShapes.set(node, id);
    if (node.type === 'branch') known.set(id, node.sizes);
    return id;
  }
  function size(node: FreeNode): { node: FreeNode; shape: number } {
    const previous = priorShapes.get(node);
    if (previous !== undefined) return { node, shape: previous };
    if (node.type === 'group') return { node, shape: groupShape(node) };
    const children = node.children.map(size);
    const shape = branchShape(node, children.map(child => child.shape));
    const equalWeight = Math.max(1, divmod(FULL, 1, children.length).q);
    const sizes = known.get(shape) ?? Array<number>(children.length).fill(equalWeight);
    return { node: { ...node, sizes, children: children.map(child => child.node) }, shape };
  }

  if (before.mode === 'fit') collect(before.root);
  else before.rows.forEach(({ node }) => collect(node));
  if (placed.mode === 'fit') return { ...placed, root: size(placed.root).node };
  return { ...placed, rows: placed.rows.map(row => {
    const next = size(row.node).node;
    return next !== row.node && isStackRowNode(next) ? { ...row, node: next } : row;
  }) };
}

function allotSurvivors(total: number, weights: number[]): number[] {
  const result = allot(total, weights);
  if (result.every((weight) => weight >= 1)) return result;
  return allot(total - weights.length, weights).map((weight) => weight + 1);
}

/** Add back a recorded branch entry. The credited survivor repays before any other sibling. */
function repay(weights: number[], share: Fraction, recipient?: number, recipientFloor = 1) {
  let sizes = weights;
  let total = sumWeights(sizes);
  const divisor = recipient === undefined ? share.of - share.w : share.of;
  const returned = (extent: number) => Math.max(1, roundProduct(extent, share.w, divisor));
  let value = returned(total);
  let rebased = false;
  if (recipient === undefined) {
    if (total + value <= CAP) return { sizes, value, rebased };
    sizes = rebase(sizes);
    total = FULL;
    value = returned(total);
    if (total + value > CAP) {
      value = Math.min(CAP - sizes.length, roundProduct(CAP, share.w, share.of));
      sizes = allotSurvivors(CAP - value, sizes);
    }
    return { sizes, value, rebased: true };
  }

  // Binary search the first scale with enough remaining units to leave every sibling positive.
  const floor = sizes.length - 1 + recipientFloor;
  const feasible = (factor: number) => factor * total - returned(factor * total) >= floor;
  if (!feasible(1)) {
    let low = 1;
    let high = Math.floor(CAP / total);
    if (!feasible(high)) {
      sizes = rebase(sizes);
      total = FULL;
      high = Math.floor(CAP / total);
      rebased = true;
    }
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (feasible(middle)) high = middle;
      else low = middle + 1;
    }
    sizes = refine(sizes, low);
    total *= low;
    value = Math.min(total - floor, returned(total));
    if (!feasible(1)) rebased = true;
  }

  const donor = trackWeight(sizes, recipient);
  const paid = Math.min(value, donor - recipientFloor);
  const shortfall = value - paid;
  if (!shortfall) return { sizes: replaceAt(sizes, recipient, donor - paid), value, rebased };

  const others = sizes.flatMap((weight, index) => index === recipient ? [] : [weight]);
  let remaining = shortfall;
  let balance = [...others];
  // Reallocate a clipped debit among the siblings still able to pay.
  while (remaining > 0) {
    const available = balance.map((size) => size > 1 ? size : 0);
    const debits = allot(remaining, available);
    balance = balance.map((size, index) => {
      const debit = Math.min(size - 1, trackWeight(debits, index));
      remaining -= debit;
      return size - debit;
    });
  }
  return { sizes: insertAt(balance, recipient, donor - paid), value, rebased };
}

function repayBranch(current: FreeBranch, slot: Extract<Slot, { branch: FreeBranch }>) {
  const { recipient } = slot;
  if (recipient === undefined) return repay(current.sizes, slot.share);
  const receiver = slot.branch.children.find((child) => Boolean(locate(child, recipient)));
  if (!receiver) return undefined;
  const members = new Set(panelOrder(receiver));
  // A recipient may have collapsed and flattened into several consecutive siblings.
  const start = current.children.findIndex((child) => panelOrder(child).some((id) => members.has(id)));
  if (start < 0) return undefined;
  let end = start + 1;
  let child = current.children[end];
  while (child && panelOrder(child).every((id) => members.has(id))) {
    end++;
    child = current.children[end];
  }
  if (end === start + 1) return repay(current.sizes, slot.share, start);
  const live = current.sizes.slice(start, end);
  const weights = [...current.sizes.slice(0, start), sumWeights(live), ...current.sizes.slice(end)];
  const result = repay(weights, slot.share, start, live.length);
  const remaining = allotSurvivors(trackWeight(result.sizes, start), live);
  return {
    ...result,
    sizes: [...result.sizes.slice(0, start), ...remaining, ...result.sizes.slice(start + 1)],
  };
}

function insertAtSlot(layout: Layout, group: FreeGroup, target: RestoreTarget): EditResult {
  const { slot } = target;
  if ('below' in target) {
    if (layout.mode !== 'stack' || !slot.share || 'w' in slot.share) return { layout, rebased: false };
    const row = slot.share.px === undefined ? { node: group } : { node: group, px: slot.share.px };
    return { layout: { mode: 'stack', rows: insertAt(layout.rows, target.below, row) }, rebased: false };
  }

  let rebased = false;
  const next = updateLayout(layout, target.row, (root) => replaceNode(root, target.path, (current) => {
    if ('tab' in slot) {
      if (current.type !== 'group') return current;
      return { ...current, panels: insertAt(current.panels, target.index, ...group.panels) };
    }
    if (!('branch' in slot)) return current;
    const { branch, share, collapsed, survivorWeight, flatten, after, flattenAt } = slot;
    if (flatten && after && flattenAt !== undefined && collapsed && current.type === 'branch') {
      const head = current.children[flattenAt];
      const lead = head && panelOrder(head)[0];
      const survivorIndex = lead === undefined ? -1 : collapsed.children.findIndex((node) => Boolean(locate(node, lead)));
      const sibling = collapsed.children[survivorIndex];
      if (sibling?.type !== 'branch') return current;
      const outer = flatten.before.slice(0, -collapsed.sizes.length);
      const count = after.length - outer.length + 1;
      if (count !== sibling.children.length) return current;
      const end = flattenAt + count;
      const inner = current.sizes.slice(flattenAt, end);
      const children = current.children.slice(flattenAt, end);
      if (inner.length !== count || children.length !== count) return current;
      const untouched = after.length === current.sizes.length && after.every((weight, i) => weight === current.sizes[i]);
      const child: FreeBranch = { ...sibling, sizes: untouched ? sibling.sizes : inner, children };
      const live = sumWeights(inner);
      const inside = repay([live], share, slot.recipient === undefined ? undefined : 0);
      const beforeIndex = slot.index < survivorIndex ? 0 : 1;
      let innerSizes = insertAt(inside.sizes, beforeIndex, inside.value);
      if (untouched) {
        const savedWeight = survivorWeight ?? collapsed.sizes[survivorIndex];
        if (savedWeight === undefined) return current;
        innerSizes = insertAt([savedWeight], beforeIndex, share.w);
      }
      rebased ||= inside.rebased;
      const reopened: FreeBranch = {
        ...collapsed,
        sizes: innerSizes,
        children: insertAt<FreeNode>([child], beforeIndex, group),
      };
      const sizes = untouched
        ? outer
        : [...current.sizes.slice(0, flattenAt), live, ...current.sizes.slice(end)];
      return { ...current, sizes, children: [...current.children.slice(0, flattenAt), reopened, ...current.children.slice(end)] };
    }
    if (collapsed) {
      // The sole surviving child took the original branch's place, so its relative weight
      // inside that branch could not be resized. Keep its independently edited descendants.
      const [lead] = panelOrder(slot.remaining ?? current);
      if (lead === undefined) return current;
      const survivor = collapsed.children.findIndex((node) => Boolean(locate(node, lead)));
      const savedWeight = survivorWeight ?? collapsed.sizes[survivor];
      if (survivor < 0 || savedWeight === undefined) return current;
      const index = slot.index < survivor ? 0 : 1;
      const reopened = {
        ...collapsed,
        sizes: insertAt([savedWeight], index, share.w),
        children: insertAt([current], index, group),
      };
      if (target.deferFlatten || current.type !== 'branch' || current.dir !== reopened.dir) return reopened;
      const flattened = flattenChild(reopened, 1 - index, current);
      rebased ||= flattened.rebased;
      return flattened.branch;
    }
    if (current.type !== 'branch') return current;
    const next = repayBranch(current, slot);
    if (!next) return current;
    rebased ||= next.rebased;
    return {
      ...branch,
      sizes: insertAt(next.sizes, target.index, next.value),
      children: insertAt(current.children, target.index, group),
    };
  }, target.deferFlatten ? undefined : (parent, index, child) => {
    const flattened = flattenChild(parent, index, child);
    rebased ||= flattened.rebased;
    return flattened.branch;
  }));
  return { layout: next, rebased };
}

export function resizePair(sizes: number[], index: number, delta: number, minimum: [number, number]): number[] {
  const before = sizes[index];
  const after = sizes[index + 1];
  if (before === undefined || after === undefined) return sizes;
  const total = before + after;
  const low = Math.max(1, minimum[0]);
  const high = total - Math.max(1, minimum[1]);
  if (low > high || !Number.isSafeInteger(delta)) return sizes;
  const next = Math.max(low, Math.min(high, before + delta));
  if (next === before) return sizes;
  const updated = replaceAt(sizes, index, next);
  updated[index + 1] = total - next;
  return updated;
}

/** Invert a pair when possible, otherwise retain every reported track. */
export function resizeWeights(
  weights: number[],
  extent: number,
  limits: readonly Limits[],
  px: readonly number[],
  pair?: { index: number },
): { sizes: number[]; fallback: boolean; rebased: boolean } {
  const unchanged = { sizes: weights, fallback: false, rebased: false };
  const matches = (sizes: number[]) => drawTracks(sizes, extent, limits).every((size, index) => size === px[index]);
  if (extent < 1 || extent > CAP || px.length !== weights.length ||
      px.some((size, index) => {
        const limit = limits[index];
        return !limit || !Number.isInteger(size) || size < limit.minimum || size > limit.maximum;
      }) || sumWeights(px) !== extent) return unchanged;
  const total = sumWeights(weights);
  if (total <= 0 || matches(weights)) return unchanged;

  const reported = pair && px[pair.index];
  if (pair && reported !== undefined && pair.index >= 0 && pair.index + 1 < weights.length) {
    const index = pair.index;
    const factor = Math.ceil(2 * extent / total);
    const scaled = total >= 2 * extent ? weights : refine(weights, factor);
    const sum = sumWeights(scaled);
    if (sum <= CAP) {
      const width = trackWeight(scaled, index) + trackWeight(scaled, index + 1);
      if (width > 1) {
        const left = Math.max(1, Math.min(width - 1, roundProduct(sum, reported, extent)));
        const sizes = replaceAt(replaceAt(scaled, index, left), index + 1, width - left);
        if (matches(sizes)) return { sizes, fallback: false, rebased: false };
      }
    }
  }

  const scale = 2 * extent <= CAP ? 2 : 1;
  const sizes = px.map((size) => Math.max(1, size * scale));
  return sumWeights(sizes) <= CAP && matches(sizes) ? { sizes, fallback: true, rebased: false } : unchanged;
}

export function resizeLayout(
  layout: Layout,
  path: readonly number[] | LayoutAddress,
  px: number[],
  index = 0,
  limits: readonly Limits[] = px.map(() => ({ minimum: 0, maximum: Infinity })),
): EditResult {
  const address = 'row' in path ? path : layoutAddress(layout, path, 'drawing');
  if (address === undefined) return { layout, rebased: false };
  const { row, path: branch } = address;
  let rebased = false;
  const next = updateLayout(layout, row, (root) => replaceNode(root, branch, (node) => {
    if (node.type !== 'branch' || node.sizes.length !== px.length || px.some(value => !Number.isFinite(value) || value < 1)) return node;
    // Round cumulative edges, so the integer track vector keeps the rounded total.
    let edge = 0;
    const whole = px.map(track => {
      const start = Math.round(edge);
      edge += track;
      return Math.round(edge) - start;
    });
    const edit = resizeWeights(node.sizes, Math.round(edge), limits, whole, { index });
    rebased = edit.rebased;
    return edit.sizes === node.sizes ? node : { ...node, sizes: edit.sizes };
  }));
  return { layout: next, rebased };
}

/** Keyboard separators report a delta and minimums in integer units of FULL. */
export function resizeBranchBoundary(layout: Layout, path: readonly number[] | LayoutAddress, index: number, delta: number, minimums: [number, number]): Layout {
  const address = 'row' in path ? path : layoutAddress(layout, path, 'drawing');
  if (address === undefined) return layout;
  const { row, path: branch } = address;
  return updateLayout(layout, row, (root) => replaceNode(root, branch, (node) => {
    if (node.type !== 'branch' || !Number.isInteger(index) || index < 0 || index + 1 >= node.sizes.length) return node;
    const total = sumWeights(node.sizes);
    if (total <= 0) return node;
    const scale = Math.min(Math.ceil(FULL / total), Math.floor(CAP / total));
    const sizes = scale === 1 ? node.sizes : refine(node.sizes, scale);
    const weight = (units: number) => roundProduct(total * scale, units < 0 ? -units : units, FULL);
    const adjusted = resizePair(sizes, index, weight(delta) * Math.sign(delta), [weight(minimums[0]), weight(minimums[1])]);
    return adjusted === sizes ? node : { ...node, sizes: adjusted };
  }));
}
