import { describe, expect, it } from 'vitest';
import { readColorToken } from '@ap/ui/theme';
import { CHART_HEIGHTS, CHART_MARKS } from '../chartMarks';
import { layoutSankey, SANKEY_LABEL } from '../sankeyLayout';
import { buildSankey, highlightSankey, nodeRef, readSankey } from '../sankeyModel';
import { SANKEY_FOOT, sankeyColors, sankeyColumns, sankeyHead, sankeyOption } from '../sankeyOption';
import type { SankeyOutline } from '../sankeySeries';
import type { SankeySpec } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

type Style = { color: string; opacity: number; borderColor?: string; borderWidth: number; borderType?: string; borderRadius: number | number[] };
type Node = { name: string; itemStyle: Style; label: { formatter: string } };
type Link = { source: string; target: string; value: number; lineStyle: { opacity: number } };
type At = { hover?: string; pinned?: string; focus?: string };

const items = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id.toUpperCase() }));
const paths: SankeySpec = { kind: 'sankey', items, paths: [
  { steps: ['a', 'b', 'c', 'b', 'd', 'e'], value: 60 },
  { steps: ['c', 'd'], value: 40 },
  { steps: ['a', 'b'], value: 1 },
] };
const draw = (spec: SankeySpec, { hover, pinned, focus }: At = {}, maxSteps = 4) => {
  const graph = buildSankey(readSankey(spec), { maxSteps, maxItems: 8, minShare: 0, isSplit: () => false });
  const lit = pinned ?? hover ?? focus ?? null;
  const { option } = sankeyOption({
    graph, layout: layoutSankey(graph, 330), columns: sankeyColumns(graph, 900), text: sankeyText(graph, spec, 'en', 'wafers'), colorOf: sankeyColors(spec), ribbon: 'quiet',
    highlight: lit === null ? null : highlightSankey(graph, lit), litKey: lit, activeKey: hover ?? focus ?? null, pinnedKey: pinned ?? null, focusKey: focus ?? null, overlap: () => undefined,
  });
  const [{ data: bars, links, top, outlines }] = option.series as [{ data: Node[]; links: Link[]; top: number; outlines: SankeyOutline[] }];
  // The outline of a bar is a shape of its own.
  const data = bars.map((node, i): Node => { const { lineWidth: borderWidth = 0, stroke: borderColor } = outlines.find(({ dataType, dataIndex }) => dataType === 'node' && dataIndex === i)?.style ?? {}; return { ...node, itemStyle: { ...node.itemStyle, borderWidth, borderColor } }; });
  const style = (key: string) => data.find(node => node.name === key)!.itemStyle;
  return { graph, data, links, top, style, kind: (kind: string) => graph.nodes.filter(node => node.kind === kind).map(node => style(node.key)) };
};
const [firstC, laterC] = [nodeRef(1, 'c'), nodeRef(3, 'c')];

describe('sankey look', () => {
  it('rings a selected node with the shared selection ring, and no other node', () => {
    const { data, style } = draw(paths, { pinned: firstC });
    expect(style(firstC)).toMatchObject({ borderWidth: CHART_MARKS.selectionRingWidth, borderColor: readColorToken('chart-selection-outline') });
    expect(data.filter(node => node.itemStyle.borderWidth > 0).map(node => node.name)).toEqual([firstC]);
  });

  it('keeps the other places of the item in full colour without an outline', () => {
    for (const at of [{ hover: firstC }, { pinned: firstC }]) {
      const { style } = draw(paths, at);
      expect(style(laterC)).toMatchObject({ opacity: 1, borderWidth: 0 });
      expect(style(nodeRef(1, 'a')).opacity).toBeLessThan(1);
    }
  });

  it('fills folded steps and ended paths like any remainder, without a dash', () => {
    const { kind, data } = draw(paths);
    for (const made of ['rest', 'end']) {
      expect(kind(made).length).toBeGreaterThan(0);
      for (const style of kind(made)) expect(style).toMatchObject({ color: readColorToken('chart-remainder'), opacity: 1, borderWidth: 0 });
    }
    expect(data.some(node => node.itemStyle.borderType !== undefined)).toBe(false);
  });

  it('dims less under the pointer than for a selection, and never fades a label or loses a ribbon', () => {
    const rest = Math.min(...draw(paths).links.map(link => link.lineStyle.opacity));
    const [hover, pinned] = [draw(paths, { hover: firstC }), draw(paths, { pinned: firstC })];
    const other = nodeRef(1, 'a');
    expect(pinned.style(other).opacity).toBe(CHART_MARKS.blurOpacity);
    expect(hover.style(other).opacity).toBeGreaterThan(CHART_MARKS.blurOpacity);
    expect(hover.style(other).opacity).toBeLessThan(1);
    for (const { links, data } of [hover, pinned]) {
      expect(Math.min(...links.map(link => link.lineStyle.opacity))).toBeGreaterThanOrEqual(rest / 2);
      const formatter = data.find(node => node.name === other)!.label.formatter;
      expect(formatter).toContain('{name|A}');
      // The value goes to the calmer role with its node.
      expect(formatter).toMatch(/\{name\|  61(?! wafers)[^}]*\}/);
      expect(formatter).not.toContain('{value|');
    }
  });

  it('writes the names on the lit flow in the colour of their values', () => {
    const label = (at: At, key: string) => draw(paths, at).data.find(node => node.name === key)!.label.formatter;
    for (const at of [{ hover: firstC }, { pinned: firstC }]) {
      expect(label(at, firstC)).toMatch(/^\{value\|C\}\{value\|/);
      expect(label(at, laterC)).toMatch(/^\{name\|C/);
    }
    expect(label({}, firstC)).toMatch(/^\{name\|C\}\{value\|/);
  });

  it('rounds a node only on a side no ribbon meets, and not at all when it is thin', () => {
    const { style, graph } = draw(paths);
    const round = CHART_MARKS.timelineRadius;
    expect(style(nodeRef(1, 'a')).borderRadius).toEqual([round, 0, 0, round]);
    expect(style(nodeRef(3, 'c')).borderRadius).toBe(0);
    expect(style(graph.nodes.find(node => node.kind === 'rest')!.key).borderRadius).toEqual([0, round, round, 0]);
    expect(style(graph.nodes.find(node => node.kind === 'end' && node.value === 1)!.key).borderRadius).toBe(0);
  });

  it('leaves no room for headings that columns without an order do not have', () => {
    const totals = [{ from: 'a', to: 'b', value: 5 }, { from: 'b', to: 'c', value: 5 }];
    expect(draw({ kind: 'sankey', items, totals }).top).toBe(SANKEY_FOOT);
    expect(draw(paths).top).toBeGreaterThan(SANKEY_FOOT);
  });

  it('holds eight labelled nodes in a column at the height of a chart that asks for none', () => {
    const eight: SankeySpec = { kind: 'sankey', items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, label: `I${i}` })), paths: Array.from({ length: 8 }, (_, i) => ({ steps: [`i${i}`], value: i ? 1 : 1000 })) };
    const { graph } = draw(eight);
    const room = CHART_HEIGHTS.hero - sankeyHead(graph) - SANKEY_FOOT;
    const layout = layoutSankey(graph, room);
    expect(layout.height).toBe(room);
    const middles = graph.nodes.map(({ key }) => { const { y, height } = layout.nodes.get(key)!; return y + height / 2; }).sort((x, y) => x - y);
    expect(middles).toHaveLength(8);
    middles.slice(1).forEach((middle, i) => { expect(middle - middles[i]!).toBeGreaterThanOrEqual(SANKEY_LABEL.line - 1e-6); });
  });

  it('keeps one unit off the flow unlit beside a billion lit ones', () => {
    const { links } = draw({ kind: 'sankey', items, paths: [{ steps: ['a', 'b', 'c'], value: 1_000_000_000 }, { steps: ['d', 'b', 'c'], value: 1 }] }, { pinned: nodeRef(1, 'a') });
    const shared = links.filter(link => link.source === nodeRef(2, 'b'));
    expect(shared.map(link => link.value)).toEqual([1_000_000_000, 1]);
    expect(shared[0]!.lineStyle.opacity).toBeGreaterThan(shared[1]!.lineStyle.opacity);
  });
});
