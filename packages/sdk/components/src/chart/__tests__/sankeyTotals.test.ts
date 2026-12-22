import { describe, expect, it } from 'vitest';
import { buildSankey, readSankey, type SankeyGraph } from '../sankeyModel';
import type { SankeySpec, SankeyVisit } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

/** One rule for amounts: an item is worth the larger of what arrives and what leaves, and grouping, splitting and folding only add or divide that. */
const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const items = ids.map(id => ({ id, label: id.toUpperCase() }));
type Total = { from: SankeyVisit; to: SankeyVisit; value: number; step?: number };
type Limits = { maxSteps?: number; maxItems?: number; minShare?: number; split?: (item: string) => boolean };
const specOf = (data: { totals: Total[] } | { paths: SankeySpec['paths'] }) => ({ kind: 'sankey', items, parts: { label: 'Slot' }, ...data }) as SankeySpec;
const draw = (spec: SankeySpec, { maxSteps = 60, maxItems = 100, minShare = 0, split = () => false }: Limits = {}) =>
  buildSankey(readSankey(spec), { maxSteps, maxItems, minShare, isSplit: ({ item }) => split(item) });
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const part = (item: string, id?: string): SankeyVisit => id === undefined ? item : { item, part: id };
const worth = (graph: SankeyGraph, column: number, item: string) => sum(graph.nodes.filter(node => node.column === column && node.item === item).map(({ value }) => value));
/** Units each node holds beyond what its ribbons bring: those that enter the chart there. */
const entering = (graph: SankeyGraph) => sum(graph.nodes.map(node => node.value - sum(graph.links.filter(({ target }) => target === node.key).map(({ value }) => value))));
const table = (graph: SankeyGraph, spec: SankeySpec) => {
  const { items: nodes, flows } = sankeyText(graph, spec, 'ko', '건').rows();
  const read = (rows: typeof nodes) => rows.map(({ csv, cells }) => ({ words: cells.join(' '), value: Number(csv.at(-2)) }));
  return { nodes: read(nodes), flows: read(flows) };
};

describe('sankey totals: what an item is worth', () => {
  it('stays whole when its parts are named on one side only', () => {
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: 60 }, { from: 'a', to: part('b', '2'), value: 40 }, { from: 'b', to: 'c', value: 100 }] });
    const graph = draw(spec, { split: item => item === 'b' });
    expect(graph.nodes.filter(({ item }) => item === 'b').map(({ part: own, value }) => [own, value])).toEqual([[undefined, 100]]);
  });
  it('stays whole when one part ends and another starts in it', () => {
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: 100 }, { from: part('b', '2'), to: 'c', value: 100 }] });
    expect(worth(draw(spec, { split: item => item === 'b' }), 1, 'b')).toBe(100);
  });
  it('splits when the parts, with the units that name none, add up to it', () => {
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: 0.1 }, { from: 'a', to: part('b', '2'), value: 0.2 }, { from: 'a', to: 'b', value: 0.3 }, { from: part('b', '1'), to: 'c', value: 0.1 }] });
    const graph = draw(spec, { split: item => item === 'b' });
    expect(graph.nodes.filter(({ item }) => item === 'b').map(({ value }) => value)).toEqual([0.1, 0.2, 0.3]);
  });
  it.each([['with steps', true], ['without steps', false]])('keeps an item whole when its parts miss an integer amount by one in a billion, %s', (_, stepped) => {
    const moves: Total[] = [{ from: 'a', to: part('b', '1'), value: 1_000_000_000, step: 1 }, { from: part('b', '1'), to: 'c', value: 999_999_999, step: 2 }, { from: part('b', '2'), to: 'c', value: 1, step: 2 }];
    const spec = specOf({ totals: stepped ? moves : moves.map(({ from, to, value }) => ({ from, to, value })) });
    const graph = draw(spec, { split: item => item === 'b' });
    expect(graph.unsplit).toEqual(['b']);
    expect(worth(graph, 1, 'b')).toBe(1_000_000_000);
    expect(table(graph, spec).nodes.filter(({ words }) => /\bB\b/.test(words)).map(({ value }) => value)).toEqual([1_000_000_000]);
  });
  it('compares integers exactly up to the largest one a number can hold', () => {
    const large = 4_000_000_000_000_000;
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: large }, { from: part('b', '1'), to: 'c', value: large - 1 }, { from: part('b', '2'), to: 'c', value: 1 }] });
    expect(draw(spec, { split: item => item === 'b' }).unsplit).toEqual(['b']);
  });
  it('stays whole when the sum of its parts is too large for a number', () => {
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: 1e308, step: 1 }, { from: part('b', '2'), to: 'c', value: 1e308, step: 2 }] });
    expect(draw(spec, { split: item => item === 'b' }).unsplit).toEqual(['b']);
  });
  it('splits when the parts differ from the item by no more than adding fractions can', () => {
    // 0.1 and 0.7 have no exact binary form, so summing them by part and as a whole ends in different last digits.
    const spec = specOf({ totals: Array.from({ length: 300 }, (_, i) => ({ from: 'a', to: part('b', String(i % 3)), value: i % 2 ? 0.1 : 0.7 })) });
    const graph = draw(spec, { split: item => item === 'b' });
    const parts = graph.nodes.filter(({ item }) => item === 'b');
    expect(parts).toHaveLength(3);
    expect(sum(parts.map(({ value }) => value))).not.toBe(graph.wholes.get(parts[0]?.ref ?? '')?.value);
    expect(sum(table(graph, spec).nodes.filter(({ words }) => words.includes('B Slot')).map(({ value }) => value))).toBeCloseTo(120, 9);
  });
  it('keeps an item whole when fractions miss by more than adding them can', () => {
    const spec = specOf({ totals: [{ from: 'a', to: part('b', '1'), value: 1000.5 }, { from: part('b', '1'), to: 'c', value: 1000.4999999 }, { from: part('b', '2'), to: 'c', value: 0.0000001 }] });
    expect(draw(spec, { split: item => item === 'b' }).unsplit).toEqual(['b']);
  });
  it('gives a group the sum of its members when one receives and another sends', () => {
    const spec = specOf({ totals: [{ from: 'a', to: 'b', step: 1, value: 1000 }, { from: 'a', to: 'c', step: 1, value: 10 }, { from: 'd', to: 'e', step: 2, value: 10 }, { from: 'b', to: 'e', step: 2, value: 1000 }] });
    const other = draw(spec, { minShare: 0.03 }).nodes.find(({ kind }) => kind === 'other');
    expect([...other?.members ?? []]).toEqual([['c', 10], ['d', 10]]);
    expect(other?.value).toBe(20);
  });
});

describe('sankey totals: the fold hides steps, never amounts', () => {
  it.each([
    ['steps', [{ from: 'a', to: 'b', step: 1, value: 10 }, { from: 'c', to: 'd', step: 5, value: 7 }]],
    ['layers', [{ from: 'a', to: 'b', value: 10 }, { from: 'b', to: 'c', value: 10 }, { from: 'c', to: 'd', value: 10 }, { from: 'c', to: 'e', value: 7 }]],
  ])('counts units that enter behind the fold, with %s', (_, totals) => {
    const spec = specOf({ totals });
    const graph = draw(spec, { maxSteps: 2 });
    const rest = graph.nodes.find(({ kind }) => kind === 'rest');
    expect(graph.total).toBe(17);
    expect(rest?.value).toBe(sum([7, ...graph.links.filter(({ target }) => target === rest?.key).map(({ value }) => value)]));
    expect(entering(graph)).toBe(17);
    expect(table(graph, spec)).toEqual(table(draw(spec), spec));
    expect(sum(table(graph, spec).flows.map(({ value }) => value))).toBe(sum(totals.map(({ value }) => value)));
  });
  it('lists every step of a chain longer than the plot can hold', () => {
    const spec = specOf({ paths: [{ steps: Array.from({ length: 80 }, (_, i) => ids[i % 2] ?? 'a'), value: 3 }] });
    const graph = draw(spec, { maxSteps: 500 });
    expect(graph.nodes).toHaveLength(61);
    const { nodes, flows } = table(graph, spec);
    expect([nodes.length, flows.length]).toEqual([80, 79]);
    expect(nodes.at(-1)?.words).toContain('80단계 B');
    const rows = sankeyText(graph, spec, 'ko', '건').rows().items;
    expect([rows[59]?.pinnable, rows[60]?.pinnable]).toEqual([true, false]);
  });
});

/** mulberry32 */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sankey totals: whatever the data', () => {
  it.each(['paths', 'stepped totals', 'layered totals', 'any totals'] as const)('keeps every amount of generated %s', form => {
    const random = randomFrom(4525);
    const whole = (below: number) => Math.floor(random() * below);
    const visit = (at = whole(ids.length)) => part(ids[at] ?? 'a', random() < 0.5 ? String(1 + whole(3)) : undefined);
    for (let round = 0; round < 60; round += 1) {
      const inputs = Array.from({ length: 1 + whole(12) }, () => ({ value: 1 + whole(100), start: whole(ids.length - 1), step: 1 + whole(6), length: 1 + whole(7) }));
      const spec = specOf(form === 'paths'
        ? { paths: inputs.map(({ value, length }) => ({ value, steps: Array.from({ length }, () => visit()) })) }
        : { totals: inputs.map(({ value, start, step }) => form === 'layered totals'
          ? { from: visit(start), to: visit(start + 1 + whole(ids.length - 1 - start)), value }
          : { from: visit(), to: visit(), value, ...(form === 'stepped totals' && { step }) }) });
      const full = draw(spec);
      const split = draw(spec, { split: () => true });
      expect(split.total).toBe(full.total);
      for (const node of full.nodes) if (node.item !== undefined) expect(worth(split, node.column, node.item), `${round} split ${node.key}`).toBe(node.value);
      for (const limits of [{ maxItems: 2 }, { minShare: 0.2 }]) {
        const grouped = draw(spec, limits);
        for (const node of grouped.nodes) if (node.kind === 'other') {
          for (const [item, value] of node.members) expect(value, `${round} member ${item}`).toBe(worth(full, node.column, item));
          expect(node.value, `${round} group`).toBe(sum([...node.members.values()]));
        }
      }
      const listed = table(full, spec);
      if (form !== 'paths') expect(sum(listed.flows.map(({ value }) => value))).toBe(sum(inputs.map(({ value }) => value)));
      for (const node of full.nodes) if (node.item !== undefined) expect(listed.nodes.some(({ words, value }) => value === node.value && words.includes(node.item?.toUpperCase() ?? ''))).toBe(true);
      for (let maxSteps = 2; maxSteps <= full.longest; maxSteps += 1) {
        const folded = draw(spec, { maxSteps });
        expect(entering(folded), `${round} fold ${maxSteps}`).toBeCloseTo(full.total);
        expect(table(folded, spec)).toEqual(listed);
      }
    }
  });
});
