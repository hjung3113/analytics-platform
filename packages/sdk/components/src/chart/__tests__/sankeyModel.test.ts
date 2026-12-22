import { describe, expect, it } from 'vitest';
import {
  buildSankey, highlightSankey, nodeRef, readSankey, sankeyPaths, selectionOf,
  type SankeyGraph, type SankeyNode,
} from '../sankeyModel';
import type { SankeyPath, SankeySpec, SankeyVisit } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

const items = ['in', 'make', 'check', 'fix', 'ship', 'scrap', 'hub'].map(id => ({ id, label: id.toUpperCase() }));
const path = (value: number, ...steps: SankeyVisit[]): SankeyPath => ({ value, steps });
type Overrides = { split?: [string, number][]; maxSteps?: number; maxItems?: number; minShare?: number };
function graphOf(spec: Partial<SankeySpec>, { split = [], maxSteps = 6, maxItems = 8, minShare = 0.03 }: Overrides = {}) {
  const input = readSankey({ kind: 'sankey', items, ...spec } as SankeySpec);
  const refs = new Set(split.map(([item, column]) => nodeRef(input.columns[column]?.id ?? null, item)));
  return buildSankey(input, { maxSteps, maxItems, minShare, isSplit: ({ ref }) => refs.has(ref) });
}
const at = (graph: SankeyGraph, column: number, item: string | undefined, part?: string | null): SankeyNode => {
  const node = graph.nodes.find(n => n.column === column && n.item === item && (part === undefined || (n.part?.kind === 'named' ? n.part.id : n.part?.kind === 'none' ? null : undefined) === part));
  if (!node) throw new Error(`no node ${column} ${item} ${part}`);
  return node;
};
const kindAt = (graph: SankeyGraph, column: number, kind: SankeyNode['kind']) => graph.nodes.find(n => n.column === column && n.kind === kind);
const link = (graph: SankeyGraph, from: SankeyNode, to: SankeyNode) => graph.links.find(l => l.source === from.key && l.target === to.key)?.value;
/** What the summary and the tooltip say of a node. */
const wordsOf = (graph: SankeyGraph, node: SankeyNode) => sankeyText(graph, { kind: 'sankey', items, paths: [] }, 'ko', '건').describe(node.key).join(' · ');
/** Every node of the ordered form: what came in went on or ended. */
const conserves = (graph: SankeyGraph) => {
  for (const node of graph.nodes) {
    const sum = (side: 'source' | 'target') => graph.links.filter(l => l[side] === node.key).reduce((total, l) => total + l.value, 0);
    if (node.column > 0) expect(sum('target'), `${node.key} in`).toBeCloseTo(node.value);
    if (node.kind === 'item' || node.kind === 'other') expect(sum('source') + (kindAt(graph, node.column + 1, 'end') ? 0 : node.ended), `${node.key} out`).toBeCloseTo(node.value);
  }
};

const rework = [
  path(610, 'in', 'make', 'check', 'ship'),
  path(180, 'in', 'make', 'check', 'make', 'check', 'ship'),
  path(95, 'in', 'make', 'check', 'fix', 'check', 'ship'),
  path(48, 'in', 'make', 'check', 'scrap'),
  path(32, 'in', 'make', 'check', 'make', 'check', 'fix', 'check', 'ship'),
  path(35, 'in', 'make'),
];

describe('sankey: ordered paths', () => {
  it('places a return in a later column and never links backwards', () => {
    const graph = graphOf({ paths: rework }, { maxSteps: 8 });
    expect(at(graph, 1, 'make').value).toBe(1000);
    expect(at(graph, 3, 'make').value).toBe(212);
    const column = new Map(graph.nodes.map(n => [n.key, n.column]));
    for (const l of graph.links) expect(column.get(l.target)!).toBeGreaterThan(column.get(l.source)!);
    conserves(graph);
  });
  it('counts units by which visit of the item this is', () => {
    const graph = graphOf({ paths: [path(10, 'hub', 'in', 'hub'), path(4, 'in', 'make', 'hub')] });
    expect([...at(graph, 2, 'hub').visits]).toEqual([[2, 10], [1, 4]]);
  });
  it('draws an end only where some units stop and others go on', () => {
    const graph = graphOf({ paths: rework }, { maxSteps: 8 });
    expect(at(graph, 1, 'make').ended).toBe(35);
    expect(link(graph, at(graph, 1, 'make'), kindAt(graph, 2, 'end')!)).toBe(35);
    // Every unit at «scrap» ends there, so no ribbon leaves it.
    expect(at(graph, 3, 'scrap').ended).toBe(48);
    expect(graph.links.some(l => l.source === at(graph, 3, 'scrap').key)).toBe(false);
  });
  it('draws the end of a billion units beside the one that goes on', () => {
    const graph = graphOf({ paths: [path(1_000_000_000, 'in', 'hub'), path(1, 'in', 'hub', 'make')] });
    expect(kindAt(graph, 2, 'end')?.value).toBe(1_000_000_000);
    expect(at(graph, 1, 'hub').ended).toBe(1_000_000_000);
    expect(wordsOf(graph, at(graph, 1, 'hub'))).toMatch(/여기서 끝남/);
  });
  it('draws no end where every unit stops, though the fractions add up differently as a group', () => {
    // «기타» adds its two items, (0.1 + 0.7) and (0.1 + 0.2); its ended units add in the order of the paths, which comes out a last digit lower.
    const graph = graphOf({ paths: [path(9, 'in', 'hub'), path(0.1, 'in', 'make'), path(0.1, 'in', 'scrap'), path(0.7, 'in', 'make'), path(0.2, 'in', 'scrap')] }, { minShare: 0.3 });
    const other = kindAt(graph, 1, 'other')!;
    expect(other.ended).toBeLessThan(other.value);
    expect(kindAt(graph, 2, 'end')).toBeUndefined();
    expect(wordsOf(graph, other)).not.toMatch(/여기서 끝남/);
  });
  it('folds the steps past the limit and says how many there are', () => {
    const graph = graphOf({ paths: rework }, { maxSteps: 4 });
    const rest = kindAt(graph, 4, 'rest')!;
    expect(rest.value).toBe(307);
    expect(graph.hidden).toEqual([2, 4]);
    expect(graph.longest).toBe(8);
    conserves(graph);
  });
});

describe('sankey: grouping', () => {
  const wide = Array.from({ length: 11 }, (_, i) => ({ id: `w${i}`, label: `W${i}` }));
  it('draws no more steps than the ceiling, whatever the limit asks', () => {
    const graph = graphOf({ paths: [path(1, ...Array.from({ length: 80 }, (_, i) => (i % 2 ? 'make' : 'in')))] }, { maxSteps: 500 });
    expect(graph.nodes.filter(n => n.kind === 'item')).toHaveLength(60);
    expect(kindAt(graph, 60, 'rest')?.value).toBe(1);
  });
  it('keeps the largest items of a column and groups the rest', () => {
    const graph = graphOf({ items: wide, paths: wide.map((item, i) => path(100 - i, item.id)) });
    expect(graph.nodes.filter(n => n.kind === 'item')).toHaveLength(8);
    const other = kindAt(graph, 0, 'other')!;
    expect([...other.members]).toEqual([['w8', 92], ['w9', 91], ['w10', 90]]);
    expect(other.value).toBe(273);
  });
  it('groups items under the least share, and leaves a single one its name', () => {
    const two = graphOf({ paths: [path(960, 'in'), path(20, 'fix'), path(20, 'scrap')] });
    expect([...kindAt(two, 0, 'other')!.members.keys()]).toEqual(['fix', 'scrap']);
    const one = graphOf({ paths: [path(980, 'in'), path(20, 'fix')] });
    expect(kindAt(one, 0, 'other')).toBeUndefined();
    expect(at(one, 0, 'fix').value).toBe(20);
  });
});

describe('sankey: highlighted share', () => {
  it('lights only the units that pass the item, not the whole ribbon', () => {
    const graph = graphOf({ paths: rework }, { maxSteps: 8 });
    const lit = highlightSankey(graph, at(graph, 3, 'fix').key)!;
    const ship = graph.links.find(l => l.source === at(graph, 4, 'check').key && l.target === at(graph, 5, 'ship').key)!;
    expect(ship.value).toBe(275);
    expect(lit.links.get(ship.key)).toBe(95);
    expect(lit.nodes.has(at(graph, 5, 'ship').key)).toBe(true);
    expect(lit.nodes.has(at(graph, 3, 'make').key)).toBe(false);
  });
  it('lights one path, and one ribbon with everything its units did', () => {
    const graph = graphOf({ paths: rework }, { maxSteps: 8 });
    const [first] = sankeyPaths(graph);
    expect(highlightSankey(graph, first!.key)!.links.get(graph.links.find(l => l.source === at(graph, 0, 'in').key)!.key)).toBe(610);
    const drop = graph.links.find(l => l.target === kindAt(graph, 2, 'end')!.key)!;
    expect(highlightSankey(graph, drop.key)!.links.get(graph.links.find(l => l.source === at(graph, 0, 'in').key)!.key)).toBe(35);
  });
  it('answers null for a key the graph does not draw', () => {
    expect(highlightSankey(graphOf({ paths: rework }), 'gone')).toBeNull();
  });
});

describe('sankey: splitting a node by part', () => {
  const visits = [
    path(60, 'in', { item: 'make', part: '2' }, 'ship'),
    path(30, 'in', { item: 'make', part: '10' }, 'ship'),
    path(10, 'in', 'make', 'scrap'),
  ];
  it('is off until asked, and offered only where a part is known', () => {
    const graph = graphOf({ paths: visits });
    expect(at(graph, 1, 'make')).toMatchObject({ value: 100, parts: 'splittable' });
    expect(at(graph, 1, 'make').part).toBeUndefined();
    expect(at(graph, 0, 'in').parts).toBe('none');
  });
  it('replaces the node in place, by part name, and keeps units without a part', () => {
    const graph = graphOf({ paths: visits }, { split: [['make', 1]] });
    const parts = graph.nodes.filter(n => n.column === 1);
    expect(parts.map(n => [n.part, n.value])).toEqual([[{ kind: 'named', id: '2' }, 60], [{ kind: 'named', id: '10' }, 30], [{ kind: 'none' }, 10]]);
    expect(at(graph, 2, 'ship').value).toBe(90);
    expect(link(graph, at(graph, 1, 'make', '10'), at(graph, 2, 'ship'))).toBe(30);
    conserves(graph);
  });
  it('keeps the whole node addressable, so it can be joined again', () => {
    const graph = graphOf({ paths: visits }, { split: [['make', 1]] });
    const whole = graph.wholes.get(nodeRef(2, 'make'))!;
    expect(whole.value).toBe(100);
    expect(highlightSankey(graph, whole.key)!.nodes.size).toBe(6);
    expect(highlightSankey(graph, at(graph, 1, 'make', '2').key)!.links.get(graph.links.find(l => l.target === at(graph, 2, 'ship').key && l.source === at(graph, 1, 'make', '2').key)!.key)).toBe(60);
  });
  it('splits one column and not the same item elsewhere', () => {
    const graph = graphOf({ paths: [path(5, { item: 'hub', part: '1' }, 'in', { item: 'hub', part: '1' })] }, { split: [['hub', 2]] });
    expect(at(graph, 0, 'hub').part).toBeUndefined();
    expect(at(graph, 2, 'hub').part).toEqual({ kind: 'named', id: '1' });
  });
  it('groups the parts past the limit', () => {
    const graph = graphOf({ paths: Array.from({ length: 11 }, (_, i) => path(100 - i, { item: 'make', part: String(i + 1) })) }, { split: [['make', 0]] });
    expect(graph.nodes).toHaveLength(9);
    const other = graph.nodes.at(-1)!;
    expect(other.part).toEqual({ kind: 'other' });
    expect([...other.members]).toEqual([['9', 92], ['10', 91], ['11', 90]]);
    expect(selectionOf(graph, other.key)).toBeNull();
    expect(graph.nodes.reduce((sum, n) => sum + n.value, 0)).toBe(at(graphOf({ paths: Array.from({ length: 11 }, (_, i) => path(100 - i, 'make')) }), 0, 'make').value);
  });
  it('names a part in what it sends on, and null for units without one', () => {
    const graph = graphOf({ paths: visits }, { split: [['make', 1]] });
    expect(selectionOf(graph, at(graph, 1, 'make', '2').key)).toEqual({ kind: 'item', item: 'make', step: 2, part: '2' });
    expect(selectionOf(graph, at(graph, 1, 'make', null).key)).toEqual({ kind: 'item', item: 'make', step: 2, part: null });
    expect(selectionOf(graph, nodeRef(2, 'make'))).toEqual({ kind: 'item', item: 'make', step: 2 });
  });
});

describe('sankey: distinct paths', () => {
  it('merges equal paths and ranks them by value with their share', () => {
    const graph = graphOf({ paths: [path(10, 'in', 'ship'), path(50, 'in', 'make'), path(40, 'in', 'ship')] });
    expect(sankeyPaths(graph).map(p => [p.stops.map(s => s.item), p.value])).toEqual([[['in', 'ship'], 50], [['in', 'make'], 50]]);
    expect(graph.total).toBe(100);
  });
  it('tells parts apart only where the node is split', () => {
    const paths = [path(6, 'in', { item: 'make', part: '1' }), path(4, 'in', { item: 'make', part: '2' })];
    expect(sankeyPaths(graphOf({ paths }))).toHaveLength(1);
    expect(sankeyPaths(graphOf({ paths }, { split: [['make', 1]] })).map(p => p.stops[1]!.part)).toEqual(['1', '2']);
  });
  it('lists steps past the shown ones too', () => {
    expect(sankeyPaths(graphOf({ paths: rework }, { maxSteps: 2 })).map(p => p.stops.length)).toEqual([4, 6, 6, 4, 2, 8]);
  });
});

describe('sankey: from-to totals', () => {
  it('uses the step numbers as columns', () => {
    const graph = graphOf({ totals: [
      { from: 'in', to: 'make', step: 1, value: 10 }, { from: 'make', to: 'make', step: 2, value: 6 }, { from: 'make', to: 'ship', step: 2, value: 4 },
    ] });
    expect(graph.arrangement).toBe('steps');
    expect(at(graph, 2, 'make').value).toBe(6);
    expect(at(graph, 1, 'make').value).toBe(10);
    expect(at(graph, 1, 'make').visits.size).toBe(0);
    expect(graph.total).toBe(10);
  });
  it('closes gaps between far apart step numbers but keeps the numbers', () => {
    const graph = graphOf({ totals: [{ from: 'in', to: 'make', step: 3, value: 1 }, { from: 'make', to: 'ship', step: 1_000_000, value: 1 }] });
    expect(graph.columns.map(c => c.step)).toEqual([3, 4, 1_000_000, 1_000_001]);
  });
  it('layers links without a cycle', () => {
    const graph = graphOf({ totals: [{ from: 'in', to: 'make', value: 7 }, { from: 'make', to: 'ship', value: 5 }, { from: 'in', to: 'ship', value: 3 }] });
    expect(graph.arrangement).toBe('layers');
    expect([at(graph, 0, 'in').value, at(graph, 1, 'make').value, at(graph, 2, 'ship').value]).toEqual([10, 7, 8]);
    expect(graph.total).toBe(10);
  });
  it.each([
    ['a cycle', [{ from: 'make', to: 'check', value: 9 }, { from: 'check', to: 'make', value: 4 }]],
    ['a self-link', [{ from: 'make', to: 'make', value: 9 }, { from: 'make', to: 'check', value: 4 }]],
  ])('draws %s as leaving and arriving', (_, totals) => {
    const graph = graphOf({ totals });
    expect(graph.arrangement).toBe('ends');
    expect(new Set(graph.nodes.map(n => n.column))).toEqual(new Set([0, 1]));
    expect(graph.total).toBe(13);
    expect(selectionOf(graph, at(graph, 0, 'make').key)).toEqual({ kind: 'item', item: 'make' });
  });
  it('lights only the flows that touch the item', () => {
    const graph = graphOf({ totals: [{ from: 'in', to: 'make', value: 7 }, { from: 'make', to: 'ship', value: 5 }, { from: 'ship', to: 'scrap', value: 1 }] });
    expect([...highlightSankey(graph, at(graph, 1, 'make').key)!.links.values()]).toEqual([7, 5]);
    expect(sankeyPaths(graph)).toEqual([]);
  });
  it('splits a node by the parts either side names', () => {
    const totals = [{ from: 'in', to: { item: 'make', part: '1' }, value: 7 }, { from: 'in', to: 'make', value: 3 }, { from: { item: 'make', part: '1' }, to: 'ship', value: 7 }];
    const graph = graphOf({ totals }, { split: [['make', 1]] });
    expect([at(graph, 1, 'make', '1').value, at(graph, 1, 'make', null).value]).toEqual([7, 3]);
  });
  it('folds the columns past the limit', () => {
    const graph = graphOf({ totals: [1, 2, 3, 4].map(step => ({ from: 'make', to: 'make', step, value: 10 })) }, { maxSteps: 2 });
    expect(kindAt(graph, 2, 'rest')!.value).toBe(10);
    expect(graph.hidden).toEqual([3, 3]);
  });
});

describe('sankey: bad input', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined, null])('excludes the value %s', value => {
    const spec = { kind: 'sankey', items, paths: [path(5, 'in'), { steps: ['in'], value }] } as unknown as SankeySpec;
    const input = readSankey(spec);
    expect(input.excluded).toEqual({ value: 1, empty: 0, visit: 0, unknown: 0, step: 0 });
    expect(input.flows).toHaveLength(1);
  });
  it('excludes an empty path and an item that is not declared, and names it', () => {
    const input = readSankey({ kind: 'sankey', items, paths: [path(5, 'in'), path(3), path(2, 'in', 'nobody')] });
    expect(input.excluded).toEqual({ value: 0, empty: 1, visit: 0, unknown: 1, step: 0 });
    expect(input.unknownItems).toEqual(['nobody']);
    const graph = buildSankey(input, { maxSteps: 6, maxItems: 8, minShare: 0, isSplit: () => false });
    expect(graph.nodes.map(n => [n.item, n.value])).toEqual([['in', 5]]);
  });
  it('excludes a step that is not a position', () => {
    const input = readSankey({ kind: 'sankey', items, totals: [{ from: 'in', to: 'make', step: 1, value: 1 }, { from: 'in', to: 'make', step: 0, value: 1 }] });
    expect(input.excluded.step).toBe(1);
  });
  it('falls back to no order when only some totals have a step, and loses no value', () => {
    const totals = [{ from: 'in', to: 'make', step: 1, value: 1 }, { from: 'make', to: 'ship', value: 1 }] as unknown as SankeySpec['totals'];
    const input = readSankey({ kind: 'sankey', items, totals } as SankeySpec);
    expect(input).toMatchObject({ arrangement: 'layers', mixedSteps: true });
    expect(input.flows).toHaveLength(2);
  });
  it('refuses paths and totals together at compile time', () => {
    const totals = [{ from: 'in', to: 'make', value: 1 }];
    // @ts-expect-error -- one input form per chart
    const both: SankeySpec = { kind: 'sankey', items, paths: [path(1, 'in')], totals };
    // @ts-expect-error -- a chart needs one of the two
    const neither: SankeySpec = { kind: 'sankey', items };
    expect([both.kind, neither.kind]).toEqual(['sankey', 'sankey']);
  });
  it('draws nothing from nothing', () => {
    const graph = graphOf({ paths: [] });
    expect(graph).toMatchObject({ nodes: [], links: [], total: 0, longest: 0 });
  });
  it('sends nothing on for Other, later steps and ends', () => {
    const graph = graphOf({ paths: [...rework, path(4, 'scrap'), path(4, 'fix')] }, { maxSteps: 3 });
    for (const kind of ['other', 'rest', 'end'] as const) {
      const node = graph.nodes.find(n => n.kind === kind)!;
      expect(selectionOf(graph, node.key), kind).toBeNull();
      const into = graph.links.find(l => l.target === node.key || l.source === node.key);
      if (into) expect(selectionOf(graph, into.key), `ribbon of ${kind}`).toBeNull();
    }
  });
});
