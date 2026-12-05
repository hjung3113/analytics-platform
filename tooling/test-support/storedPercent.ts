// Historical assertions read their original shape without changing what the app persists.
type Node = { type: 'group'; panels: string[]; active: string }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: Node[] };

type StoredWorkspace = {
  version: 2;
  preset: string;
  layout: { mode: 'fit'; root: Node } | { mode: 'stack'; rows: { node: Node; px?: number }[] };
  panels?: Record<string, { place: { at: string; box?: { x: number; y: number; width: number; height: number } }; edge?: string }>;
  preferredSeen?: Record<string, number>;
  sharedRows?: Record<string, { height?: number; share?: { w: number; of: number }; widths?: Record<string, number> }>;
};

export function storedPercent(storage: Pick<Storage, 'getItem'>, key: string) {
  const value = storage.getItem(key);
  if (value === null) return null;
  const state = JSON.parse(value) as StoredWorkspace;
  if (state.version !== 2) throw new Error(`storedPercent reads version 2 records, got ${String(state.version)}`);
  const percentTree = (node: Node): Node => {
    if (node.type === 'group') return node;
    const total = node.sizes.reduce((sum, weight) => sum + weight, 0);
    return { ...node, sizes: node.sizes.map(weight => weight * 100 / total), children: node.children.map(percentTree) };
  };
  const stack = state.layout.mode === 'stack' ? state.layout.rows : null;
  const px = stack?.map(row => row.px);
  // v1 `rows` was all or nothing: absent means every row is automatic. A partial px vector has no v1 shape, so it fails loudly.
  if (px?.some(height => height !== undefined) && !px.every(height => height !== undefined)) throw new Error(`storedPercent: partial stack row px ${JSON.stringify(px)}`);
  const rows = px?.every((height): height is number => height !== undefined) ? px : undefined;
  const root: Node = state.layout.mode === 'fit' ? state.layout.root
    : state.layout.rows.length === 1 ? state.layout.rows[0]!.node
    : { type: 'branch', dir: 'column', sizes: rows ?? state.layout.rows.map(() => 1), children: state.layout.rows.map(row => row.node) };
  const intents = Object.entries(state.panels ?? {});
  const collapsed = Object.fromEntries(intents.flatMap(([id, intent]) => intent.edge ? [[id, intent.edge]] : []));
  const floating = intents.flatMap(([panelId, intent]) => intent.place.at === 'float' && intent.place.box ? [{ panelId, ...intent.place.box }] : []);
  const sharedRowSizes = Object.entries(state.sharedRows ?? {}).map(([id, { share, widths, ...memory }]) => ({
    id, ...memory,
    ...(share ? { share: share.w * 100 / share.of } : {}),
    ...(widths ? { widths: Object.fromEntries(Object.entries(widths).map(([panel, weight]) => [panel, weight / 10_000])) } : {}),
  }));
  return {
    v: 1,
    preset: state.preset,
    layout: percentTree(root),
    hidden: intents.filter(([, intent]) => intent.place.at !== 'free').map(([id]) => id),
    ...(stack ? { mode: 'stack' as const } : {}),
    ...(rows ? { rows } : {}),
    ...(state.preferredSeen ? { preferredSeen: state.preferredSeen } : {}),
    ...(Object.keys(collapsed).length ? { collapsed } : {}),
    ...(floating.length ? { floating } : {}),
    ...(sharedRowSizes.length ? { sharedRowSizes } : {}),
  };
}
