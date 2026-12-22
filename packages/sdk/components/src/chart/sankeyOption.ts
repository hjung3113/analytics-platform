import type { EChartsCoreOption } from 'echarts/core';
import type { ThemeColorToken } from '@ap/ui/theme';
import { REMAINDER_COLOR } from './categoryTopN';
import { token } from './EChart';
import { CHART_MARKS, chartFontFamily, chartMarkFontSize } from './chartMarks';
import { measureChartText } from './chartTextMeasure';
import { kindItemTooltip } from './kindItemTooltip';
import { SANKEY_LABEL, type SankeyLayout } from './sankeyLayout';
import type { SankeyGraph, SankeyHighlight, SankeyLink, SankeyNode } from './sankeyModel';
import type { SankeySpec } from './sankeySpec';
import type { SankeyText } from './sankeyText';

/** The step headings are drawn in the canvas, so a copied or printed image has them. */
export const SANKEY_HEAD = 24;
export const SANKEY_FOOT = 4;
const NODE_WIDTH = 12;
const LEFT = 8;
const LABEL_SPACE = 6;
const MAX_LABEL = 160;
/** Narrower columns cannot hold a name and its value; the plot scrolls sideways instead. */
const MIN_COLUMN = 124;
const GROUP_PAD = 3;
/* eslint-disable shadcn/no-raw-colors -- theme token names for token(), not classes */
const RIBBON = {
  neutral: { rest: 0.2, on: 0.45, off: 0.06 },
  colored: { rest: 0.28, on: 0.55, off: 0.05 },
} as const;
type Ribbon = { link: SankeyLink; value: number; state: keyof typeof RIBBON.neutral };
const AUTO_COLORS: readonly ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'];

export function sankeyColors(spec: SankeySpec) {
  const colors = new Map<string, ThemeColorToken>();
  spec.items.forEach(({ id, color }, index) => { if (!colors.has(id)) colors.set(id, color ?? AUTO_COLORS[index % AUTO_COLORS.length] ?? REMAINDER_COLOR); });
  return (node: SankeyNode): ThemeColorToken => (node.item === undefined ? undefined : colors.get(node.item)) ?? REMAINDER_COLOR;
}

/** Columns share the width they are given, down to `MIN_COLUMN` each. */
export function sankeyColumns(graph: SankeyGraph, available: number) {
  const count = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
  const width = Math.max(available, count * MIN_COLUMN);
  const label = Math.min(MAX_LABEL, (width - LEFT) / count - NODE_WIDTH - LABEL_SPACE - 4);
  const plot = width - LEFT - label - LABEL_SPACE - 4;
  return { count, width, label, plot, x: (column: number) => count < 2 ? 0 : column * (plot - NODE_WIDTH) / (count - 1) };
}
export type SankeyColumns = ReturnType<typeof sankeyColumns>;

export function ellipsize(text: string, width: number, fontWeight: number): string {
  const font = { fontFamily: chartFontFamily(), fontSize: chartMarkFontSize(), fontWeight };
  if (measureChartText(text, font) <= width) return text;
  const letters = [...text];
  while (letters.length > 1 && measureChartText(`${letters.join('').trimEnd()}…`, font) > width) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

export function sankeyOption({ graph, layout, columns, text, colorOf, ribbon, highlight, activeKey, pinnedKey, focusKey, overlap }: {
  graph: SankeyGraph; layout: SankeyLayout; columns: SankeyColumns; text: SankeyText;
  colorOf: (node: SankeyNode) => ThemeColorToken;
  ribbon: NonNullable<SankeySpec['ribbonColor']>;
  highlight: SankeyHighlight | null;
  activeKey: string | null; pinnedKey: string | null; focusKey: string | null;
  /** Value of the pinned flow in the item under the pointer. */
  overlap: (key: string) => string | undefined;
}): { option: EChartsCoreOption; keyAt: (params: { componentType?: string; dataType?: string; dataIndex: number }) => string | null } {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const active = activeKey === null ? undefined : graph.wholes.get(activeKey) ?? nodes.get(activeKey);
  const neutral = token('border-control');
  const isStub = (node: SankeyNode) => node.kind === 'end' || node.kind === 'rest';
  const isUnder = (node: SankeyNode, key: string | null) => key !== null && (node.key === key || (graph.wholes.has(key) && !!node.part && text.whole(node)?.key === key));
  const dimmed = (node: SankeyNode) => highlight !== null && !highlight.nodes.has(node.key) && !(node.item !== undefined && node.item === active?.item);

  const ring = (node: SankeyNode) => {
    if (isUnder(node, pinnedKey)) return { borderColor: token('chart-selection-outline'), borderWidth: CHART_MARKS.selectionRingWidth + 0.5, borderType: 'solid' };
    if (isUnder(node, focusKey)) return { borderColor: token('text-primary'), borderWidth: CHART_MARKS.selectionRingWidth, borderType: 'solid' };
    // Dashed: the other places of the item that is pointed at.
    if (active?.item !== undefined && node.item === active.item && !isUnder(node, activeKey)) return { borderColor: token('text-primary'), borderWidth: CHART_MARKS.selectionRingWidth, borderType: 'dashed' };
    return isStub(node) ? { borderColor: neutral, borderWidth: 1, borderType: node.kind === 'rest' ? 'dashed' : 'solid' } : { borderWidth: 0 };
  };
  // The visit number tells repeats apart, so a long name gives way to it.
  const fitted = (name: string, visit: string, tail = '') => {
    const suffix = visit ? ` · ${visit}` : '';
    const font = { fontFamily: chartFontFamily(), fontSize: chartMarkFontSize() };
    const taken = measureChartText(suffix, { ...font, fontWeight: 600 }) + measureChartText(tail, { ...font, fontWeight: 400 });
    return `${ellipsize(name, columns.label - taken, 600)}${suffix}`;
  };
  const valueLine = (node: SankeyNode) => `${text.amount(node.value)} · ${text.share(node.value)}`;
  const styled = (style: string, words: string) => `{${style}|${words.replace(/[{}|]/g, ' ')}}`;
  const label = (node: SankeyNode) => {
    const dim = dimmed(node);
    const value = valueLine(node);
    if (!node.part) return `${styled(dim ? 'd' : isStub(node) ? 'v' : 'n', fitted(text.base(node), text.visits(node)))}\n${styled(dim ? 'd' : 'v', value)}`;
    const tail = `  ${value}`;
    return `${styled(dim ? 'd' : 'n', fitted(text.part(node.part, node.members.size), '', tail))}${styled(dim ? 'd' : 'v', tail)}`;
  };

  // A ribbon that only some lit units use is drawn as two that lie side by side in its place, so the lit width is their real share.
  const drawn = graph.links.flatMap((link): Ribbon[] => {
    if (!highlight) return [{ link, value: link.value, state: 'rest' }];
    const lit = highlight.links.get(link.key) ?? 0;
    if (lit >= link.value * (1 - 1e-9)) return [{ link, value: link.value, state: 'on' }];
    const off: Ribbon = { link, value: link.value - lit, state: 'off' };
    return lit > 0 ? [{ link, value: lit, state: 'on' }, off] : [off];
  });
  const ribbonStyle = ({ link, state }: Ribbon) => {
    const source = nodes.get(link.source);
    const colored = nodes.get(link.target)?.kind !== 'end' && (ribbon === 'source' || state === 'on');
    return {
      color: source && colored ? token(colorOf(source)) : neutral,
      opacity: RIBBON[colored ? 'colored' : 'neutral'][state],
      borderColor: token('chart-selection-outline'), borderWidth: link.key === pinnedKey ? CHART_MARKS.selectionRingWidth : 0,
    };
  };

  const boxHeight = layout.scale * Math.max(0, ...Array.from({ length: columns.count }, (_, column) => graph.nodes.filter(n => n.column === column).reduce((sum, n) => sum + n.value, 0)));
  const rich = (color: ThemeColorToken, fontWeight: number) => ({ fill: token(color), color: token(color), fontWeight, fontSize: chartMarkFontSize(), lineHeight: SANKEY_LABEL.line, fontFamily: chartFontFamily() });
  const styles = { n: rich('text-primary', 600), v: rich('text-secondary', 400), d: rich('text-muted', 400) };
  const halo = { textBorderColor: token('surface-card'), textBorderWidth: 3 };
  const keyAt = (params: { componentType?: string; dataType?: string; dataIndex: number }) => params.componentType !== undefined && params.componentType !== 'series' ? null
    : (params.dataType === 'edge' ? drawn[params.dataIndex]?.link.key : graph.nodes[params.dataIndex]?.key) ?? null;

  const headings = Array.from({ length: columns.count }, (_, column) => ({
    type: 'text', id: `step-${column}`, silent: true, x: LEFT + columns.x(column), y: 4,
    style: { text: text.column(column), fill: token('text-secondary'), fontSize: chartMarkFontSize(), fontFamily: chartFontFamily() },
  }));
  const groups = layout.groups.flatMap(group => {
    const whole = graph.wholes.get(group.key);
    if (!whole) return [];
    const x = LEFT + columns.x(group.column);
    const dim = graph.nodes.filter(node => isUnder(node, group.key)).every(dimmed);
    const tail = `  ${valueLine(whole)}`;
    return [
      { type: 'rect', id: `parts-${group.key}`, silent: true, shape: { x: x - GROUP_PAD, y: SANKEY_HEAD + group.y - GROUP_PAD, width: NODE_WIDTH + GROUP_PAD * 2, height: group.height + GROUP_PAD * 2, r: GROUP_PAD }, style: { fill: 'none', stroke: neutral, lineWidth: 1 } },
      {
        type: 'text', id: `name-${group.key}`, silent: true, z: 3, x: x + NODE_WIDTH + LABEL_SPACE, y: SANKEY_HEAD + group.name,
        style: {
          text: `${styled(dim ? 'd' : 'n', fitted(text.item(whole.item), text.visits(whole), tail))}${styled(dim ? 'd' : 'v', tail)}`, verticalAlign: 'middle',
          rich: Object.fromEntries(Object.entries(styles).map(([key, style]) => [key, { ...style, stroke: halo.textBorderColor, lineWidth: halo.textBorderWidth }])),
        },
      },
    ];
  });

  return {
    keyAt,
    option: {
      animation: false,
      tooltip: { trigger: 'item', ...kindItemTooltip<{ componentType?: string; dataType?: string; dataIndex: number }>(params => {
        const key = keyAt(params);
        return key === null ? undefined : [...text.describe(key), overlap(key)];
      }) },
      graphic: [...headings, ...groups],
      series: [{
        id: 'sankey', type: 'sankey', left: LEFT, top: SANKEY_HEAD, width: columns.plot, height: Math.max(boxHeight, 1),
        // The layout is ours (sankeyLayout.ts): one scale without ECharts' uniform gap, and a place for each node.
        nodeWidth: NODE_WIDTH, nodeGap: 0, nodeAlign: 'left', layoutIterations: 0, draggable: false,
        emphasis: { disabled: true }, lineStyle: { curveness: 0.5 },
        label: { position: 'right', distance: LABEL_SPACE, ...halo, rich: styles },
        data: graph.nodes.map(node => ({
          name: node.key, value: node.value, depth: node.column,
          localX: columns.x(node.column) / columns.plot, localY: (layout.nodes.get(node.key)?.y ?? 0) / Math.max(boxHeight, 1),
          itemStyle: { color: token(isStub(node) ? 'surface-sunken' : colorOf(node)), opacity: dimmed(node) ? CHART_MARKS.blurOpacity : 1, ...ring(node) },
          label: { formatter: label(node) },
        })),
        links: drawn.map(ribbonPart => ({ source: ribbonPart.link.source, target: ribbonPart.link.target, value: ribbonPart.value, lineStyle: ribbonStyle(ribbonPart) })),
      }],
    },
  };
}
/* eslint-enable shadcn/no-raw-colors */
