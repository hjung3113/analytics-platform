import { describe, expect, it } from 'vitest';
import { buildSankey, nodeRef, readSankey } from '../sankeyModel';
import { layoutSankey, SANKEY_LABEL, thinned } from '../sankeyLayout';
import type { SankeyVisit } from '../sankeySpec';

const items = Array.from({ length: 12 }, (_, i) => ({ id: `i${i}`, label: `I${i}` }));
const graphOf = (paths: [number, ...SankeyVisit[]][], split: string[] = []) => buildSankey(
  readSankey({ kind: 'sankey', items, paths: paths.map(([value, ...steps]) => ({ value, steps })) }),
  { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: ({ ref }) => split.includes(ref) },
);
const parts = ([['1', 40], ['2', 30], ['3', 20], ['4', 5]] as const).map(([part, value]): [number, ...SankeyVisit[]] => [value, 'i0', { item: 'i1', part }, 'i3']);
/** The nodes left without a name where every name can be written. */
const hiddenOf = (graph: ReturnType<typeof graphOf>, layout: ReturnType<typeof layoutSankey>) => new Set([...new Set(graph.nodes.map(node => node.column))].flatMap(column =>
  thinned(graph.nodes.filter(node => node.column === column).map(node => [node.key, layout.nodes.get(node.key)!] as const), () => 0)));
const label = (layout: ReturnType<typeof layoutSankey>, key: string) => {
  const height = SANKEY_LABEL.line;
  const box = layout.nodes.get(key)!;
  const middle = box.y + box.height / 2;
  return [middle - height / 2, middle + height / 2] as const;
};

describe('sankey layout', () => {
  it('draws every node at one scale, inside the height', () => {
    const graph = graphOf([[600, 'i0', 'i1'], [300, 'i0', 'i2'], [100, 'i0', 'i3']]);
    const layout = layoutSankey(graph, 400);
    for (const node of graph.nodes) expect(layout.nodes.get(node.key)!.height).toBeCloseTo(node.value * layout.scale);
    expect(layout.height).toBe(400);
    for (const { y, height } of layout.nodes.values()) { expect(y).toBeGreaterThanOrEqual(0); expect(y + height).toBeLessThanOrEqual(400 + 1e-6); }
  });
  it.each([400, 200, 40])('never lets labels of a column overlap at height %s', height => {
    const graph = graphOf([...parts, ...Array.from({ length: 8 }, (_, i): [number, string, string] => [1, 'i0', `i${i + 2}`])], [nodeRef(2, 'i1')]);
    const layout = layoutSankey(graph, height);
    for (const column of [0, 1]) {
      const boxes = graph.nodes.filter(n => n.column === column).map(n => label(layout, n.key));
      expect(boxes[0]![0]).toBeGreaterThanOrEqual(-1e-6);
      boxes.slice(1).forEach(([top], i) => { expect(top).toBeGreaterThanOrEqual(boxes[i]![1] - 1e-6); });
      expect(boxes.at(-1)![1]).toBeLessThanOrEqual(layout.height + 1e-6);
    }
  });
  it('grows past a height that cannot hold the labels', () => {
    expect(layoutSankey(graphOf(Array.from({ length: 8 }, (_, i): [number, string] => [1, `i${i}`])), 100).height).toBeGreaterThan(8 * SANKEY_LABEL.line);
  });
  describe('in a panel whose height it cannot grow past', () => {
    const nine = graphOf(Array.from({ length: 9 }, (_, i): [number, string, string] => [i + 1, `i${i}`, 'i9']));
    it.each([[320, 0], [170, 0], [100, 4], [50, 6], [40, 6]])('keeps nine items inside %spx with %s names left out', (height, hidden) => {
      const layout = layoutSankey(nine, height, { bounded: true });
      expect(layout.height).toBe(height);
      for (const { y, height: own } of layout.nodes.values()) { expect(y).toBeGreaterThanOrEqual(0); expect(y + own).toBeLessThanOrEqual(height + 1e-6); }
      const left = hiddenOf(nine, layout);
      expect(left.size).toBe(hidden);
      const shown = nine.nodes.filter(node => node.column === 0 && !left.has(node.key));
      expect(shown.map(({ item }) => item)).toContain('i8');
      const middle = (key: string) => { const own = layout.nodes.get(key)!; return own.y + own.height / 2; };
      for (const node of nine.nodes) if (left.has(node.key)) expect(shown.some(other => other.value > node.value && Math.abs(middle(other.key) - middle(node.key)) < SANKEY_LABEL.line), node.item).toBe(true);
      shown.slice(1).forEach((node, i) => { expect(label(layout, node.key)[0]).toBeGreaterThanOrEqual(label(layout, shown[i]!.key)[1] - 1e-6); });
    });
    it.each([
      ['the larger of two that always are', { small: 0, large: 0 }, 'small'], ['the one that always is', { small: 0, large: 70 }, 'large'],
      ['the one that needs less room', { small: 70, large: 160 }, 'large'], ['the only one that ever is', { small: 160, large: Infinity }, 'large'],
    ] as const)('leaves a line for two names to %s written', (_, from, hidden) => {
      expect(thinned([['small', { y: 0, height: 2 }], ['large', { y: 4, height: 6 }]], key => from[key as keyof typeof from])).toEqual([hidden]);
    });
    it('keeps the earlier of two equal items', () => {
      const equal = graphOf(Array.from({ length: 9 }, (_, i): [number, string, string] => [1, `i${i}`, 'i9']));
      const hidden = hiddenOf(equal, layoutSankey(equal, 100, { bounded: true }));
      expect(equal.nodes.filter(node => node.column === 0).map(node => hidden.has(node.key))).toEqual(Array.from({ length: 9 }, (_, i) => i % 2 === 1));
    });
    it('hides no name where the height holds them all', () => {
      expect(layoutSankey(nine, 320, { bounded: true })).toEqual(layoutSankey(nine, 320));
    });
    it.each([1, 2, 3, 4, 5, 6])('keeps the name of a split item clear of the %s names above it and of its parts', above => {
      const graph = graphOf([...Array.from({ length: above }, (_, i): [number, string, string] => [1, 'i0', `i${i + 1}`]), ...([['1', 40], ['2', 30], ['3', 20]] as const).map(([part, value]): [number, ...SankeyVisit[]] => [value, 'i0', { item: 'i8', part }])], [nodeRef(2, 'i8')]);
      const layout = layoutSankey(graph, 90, { bounded: true });
      expect(layout.height).toBe(90);
      const { name } = layout.groups[0]!;
      const left = hiddenOf(graph, layout);
      for (const node of graph.nodes.filter(node => node.column === 1 && !left.has(node.key))) {
        const [top, bottom] = label(layout, node.key);
        expect(bottom <= name - SANKEY_LABEL.line / 2 + 1e-6 || top >= name + SANKEY_LABEL.line / 2 - 1e-6, node.key).toBe(true);
      }
    });
  });
  it('leaves every other column where it was when a node splits', () => {
    const more: [number, ...SankeyVisit[]][] = [...parts, [30, 'i0', 'i2', 'i3'], [25, 'i4', 'i2', 'i5']];
    const before = graphOf(more); const after = graphOf(more, [nodeRef(2, 'i1')]);
    const a = layoutSankey(before, 440); const b = layoutSankey(after, 440);
    for (const node of before.nodes) if (node.column !== 1) expect(b.nodes.get(node.key)).toEqual(a.nodes.get(node.key));
    const group = b.groups[0]!;
    expect(group).toMatchObject({ key: nodeRef(2, 'i1') });
    // The parts sit together: nothing else of the column is inside their box.
    const other = b.nodes.get(nodeRef(2, 'i2'))!;
    expect(other.y).toBeGreaterThan(group.y + group.height);
  });
  it.each([[[]], [['i2']]])('keeps nodes clear of ribbons that pass their column, in totals without an order (split %j)', split => {
    const totals = ([['i0', 'i1', 320], ['i0', 'i2', 180], ['i1', 'i2', 60], ['i1', 'i3', 250], ['i2', 'i3', 235]] as const).map(([from, to, value]) => ({ from, to: { item: to, part: '1' }, value }));
    const graph = buildSankey(readSankey({ kind: 'sankey', items, totals }), { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: ({ item }) => split.includes(item) });
    const layout = layoutSankey(graph, 440);
    const at = (item: string) => layout.nodes.get(graph.nodes.find(node => node.item === item)!.key)!;
    const [first, second, third, last] = ['i0', 'i1', 'i2', 'i3'].map(at) as [ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>];
    // i0 → i2 leaves below i1; i1 → i3 passes above i2.
    expect(second.y + second.height).toBeLessThanOrEqual(first.y + 320 * layout.scale + 1e-6);
    expect(third.y).toBeGreaterThanOrEqual(second.y + 250 * layout.scale);
    expect(third.y).toBeGreaterThanOrEqual(last.y + 250 * layout.scale);
    expect(third.y + third.height).toBeLessThanOrEqual(layout.height);
  });
  it('has no size without nodes', () => {
    expect(layoutSankey(graphOf([]), 300)).toMatchObject({ height: 300, groups: [] });
  });
});
