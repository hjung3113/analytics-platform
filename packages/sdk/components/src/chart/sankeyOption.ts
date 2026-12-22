import type { EChartsCoreOption } from 'echarts/core';
import type { ThemeColorToken } from '@ap/ui/theme';
import { REMAINDER_COLOR } from './categoryTopN';
import { token } from './EChart';
import { CHART_MARKS, chartFontFamily, chartMarkFontSize, selectionRing, timelineCorners } from './chartMarks';
import { measureChartText } from './chartTextMeasure';
import { kindItemTooltip } from './kindItemTooltip';
import { SANKEY_LABEL, type SankeyLayout } from './sankeyLayout';
import type { SankeyGraph, SankeyHighlight, SankeyLink, SankeyNode } from './sankeyModel';
import type { SankeySpec } from './sankeySpec';
import type { SankeyText } from './sankeyText';

export const SANKEY_FOOT = 8;
/** The step headings are drawn in the canvas, so a copied or printed image has them. Columns without one leave no room for it. */
export const sankeyHead = (graph: SankeyGraph) => graph.arrangement === 'layers' ? SANKEY_FOOT : 24;
const NODE_WIDTH = 12;
/** The side padding of a full card (`px-4`), so the plot shares its left and right edges with the title and the notes. */
const CARD_INSET = 16;
const LABEL_SPACE = 6;
const MAX_LABEL = 200;
/** Narrower columns cannot hold a name and its value; the plot scrolls sideways instead. */
const MIN_COLUMN = 124;
/* eslint-disable shadcn/no-raw-colors -- theme token names for token(), not classes */
/** Fill of a ribbon at rest and lit. On the card, axis-label text keeps 4.5:1 over a lit ribbon of any series colour. */
const RIBBON = { quiet: 0.2, colored: 0.28, lit: 0.45 } as const;
/** Half way to `blurOpacity`: what is off the flow under the pointer, which comes and goes. A ribbon is already a tint, so it stops here for a selection too; at `blurOpacity` its shape would be gone. */
const HALF_BLUR = (1 + CHART_MARKS.blurOpacity) / 2;
type Ribbon = { link: SankeyLink; value: number; state: 'rest' | 'on' | 'off' };
const AUTO_COLORS: readonly ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'];

export function sankeyColors(spec: SankeySpec) {
  const colors = new Map<string, ThemeColorToken>();
  spec.items.forEach(({ id, color }, index) => { if (!colors.has(id)) colors.set(id, color ?? AUTO_COLORS[index % AUTO_COLORS.length] ?? REMAINDER_COLOR); });
  return (node: SankeyNode): ThemeColorToken => (node.item === undefined ? undefined : colors.get(node.item)) ?? REMAINDER_COLOR;
}

/** Columns share the width they are given, down to `MIN_COLUMN` each. `inset` is the side padding of the card. */
export function sankeyColumns(graph: SankeyGraph, available: number, inset: number = CARD_INSET) {
  const count = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
  const width = Math.max(available, count * MIN_COLUMN);
  const label = Math.min(MAX_LABEL, (width - inset * 2) / count - NODE_WIDTH - LABEL_SPACE - 4);
  const plot = width - inset * 2 - label - LABEL_SPACE;
  return { count, width, label, plot, left: inset, x: (column: number) => count < 2 ? 0 : column * (plot - NODE_WIDTH) / (count - 1) };
}
export type SankeyColumns = ReturnType<typeof sankeyColumns>;

/** Every word in the plot has the size and weight of an axis label. */
const labelFont = () => ({ fontFamily: chartFontFamily(), fontSize: chartMarkFontSize(), fontWeight: 400 });
const widthOf = (words: string) => measureChartText(words, labelFont());
function ellipsize(text: string, width: number): string {
  if (widthOf(text) <= width) return text;
  const letters = [...text];
  while (letters.length > 1 && widthOf(`${letters.join('').trimEnd()}…`) > width) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

export function sankeyOption({ graph, layout, columns, text, colorOf, ribbon, highlight, litKey, activeKey, pinnedKey, focusKey, overlap }: {
  graph: SankeyGraph; layout: SankeyLayout; columns: SankeyColumns; text: SankeyText;
  colorOf: (node: SankeyNode) => ThemeColorToken;
  ribbon: NonNullable<SankeySpec['ribbonColor']>;
  highlight: SankeyHighlight | null;
  /** The key whose units are lit, and the one the reader is at. */
  litKey: string | null; activeKey: string | null; pinnedKey: string | null; focusKey: string | null;
  /** Value of the pinned flow in the item under the pointer. */
  overlap: (key: string) => string | undefined;
}): { option: EChartsCoreOption; keyAt: (params: { componentType?: string; dataType?: string; dataIndex: number }) => string | null } {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const itemOf = (key: string | null) => key === null ? undefined : (graph.wholes.get(key) ?? nodes.get(key))?.item;
  const [litItem, activeItem] = [itemOf(litKey), itemOf(activeKey)];
  const neutral = token('border-control');
  const isUnder = (node: SankeyNode, key: string | null) => key !== null && (node.key === key || node.ref === key);
  // The other places of an item keep their full colour while the rest is quieter; that and the repeated name say it is the same item.
  const dimmed = (node: SankeyNode) => highlight !== null && !highlight.nodes.has(node.key) && (node.item === undefined || (node.item !== litItem && node.item !== activeItem));
  const nodeOpacity = (node: SankeyNode) => !dimmed(node) ? 1 : pinnedKey === null ? HALF_BLUR : CHART_MARKS.blurOpacity;

  const ring = (node: SankeyNode) => {
    if (isUnder(node, pinnedKey)) return { borderColor: token('chart-selection-outline'), borderWidth: selectionRing(true) };
    return isUnder(node, focusKey) ? { borderColor: token('text-primary'), borderWidth: CHART_MARKS.selectionRingWidth } : { borderWidth: 0 };
  };
  // A side is rounded only where no ribbon meets it: a ribbon would show the cut corner as a gap.
  const [entered, left] = [new Set(graph.links.map(link => link.target)), new Set(graph.links.map(link => link.source))];
  const corners = (node: SankeyNode) => timelineCorners(NODE_WIDTH, node.value * layout.scale, { start: !entered.has(node.key), end: !left.has(node.key) }) ?? 0;

  const styled = (style: 'name' | 'value', words: string) => `{${style}|${words.replace(/[{}|]/g, ' ')}}`;
  /** One line, name first: the share gives way, then the value, then the end of the name. The visit number stays, as it tells repeats apart. */
  const label = (node: SankeyNode) => {
    const whole = node.part ? text.part(node.part, node.members.size) : text.base(node);
    // The part's own id tells it apart; what every part is called does not.
    const name = node.part?.kind === 'named' && widthOf(whole) > columns.label ? node.part.id : whole;
    const visits = node.part ? '' : text.visits(node);
    const suffix = visits && ` · ${visits}`;
    const room = columns.label - widthOf(name + suffix);
    const tail = [`  ${text.amount(node.value)} · ${text.share(node.value)}`, `  ${text.amount(node.value)}`].find(words => widthOf(words) <= room);
    return `${styled('name', ellipsize(name, columns.label - widthOf(suffix)) + suffix)}${tail ? styled(dimmed(node) ? 'name' : 'value', tail) : ''}`;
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
      opacity: state === 'on' ? RIBBON.lit : RIBBON[colored ? 'colored' : 'quiet'] * (state === 'off' ? HALF_BLUR : 1),
      borderColor: token('chart-selection-outline'), borderWidth: selectionRing(link.key === pinnedKey),
    };
  };

  const head = sankeyHead(graph);
  const boxHeight = layout.scale * Math.max(0, ...Array.from({ length: columns.count }, (_, column) => graph.nodes.filter(n => n.column === column).reduce((sum, n) => sum + n.value, 0)));
  // The roles of a bar chart's row name and of the value beside its bar. Text is never faded: `text-muted` is under 4.5:1 on a ribbon.
  const rich = (color: ThemeColorToken) => ({ fill: token(color), color: token(color), lineHeight: SANKEY_LABEL.line, ...labelFont() });
  const styles = { name: rich('text-secondary'), value: rich('text-primary') };
  const keyAt = (params: { componentType?: string; dataType?: string; dataIndex: number }) => params.componentType !== undefined && params.componentType !== 'series' ? null
    : (params.dataType === 'edge' ? drawn[params.dataIndex]?.link.key : graph.nodes[params.dataIndex]?.key) ?? null;

  const headings = Array.from({ length: columns.count }, (_, column) => ({
    type: 'text', id: `step-${column}`, silent: true, x: columns.left + columns.x(column), y: 4,
    style: { text: text.column(column), fill: token('text-secondary'), ...labelFont() },
  }));
  // The name of a split item over its parts, which stand closer together than items do.
  const groups = layout.groups.flatMap(group => {
    const whole = graph.wholes.get(group.key);
    return whole ? [{
      type: 'text', id: `name-${group.key}`, silent: true, z: 3, x: columns.left + columns.x(group.column) + NODE_WIDTH + LABEL_SPACE, y: head + group.name,
      style: { text: label(whole), verticalAlign: 'middle', rich: styles },
    }] : [];
  });

  return {
    keyAt,
    option: {
      animation: false,
      tooltip: { trigger: 'item', ...kindItemTooltip<{ componentType?: string; dataType?: string; dataIndex: number }>(params => {
        const key = keyAt(params);
        return key === null ? undefined : [...text.describe(key), overlap(key), key === pinnedKey ? undefined : text.offer(key)];
      }) },
      graphic: [...headings, ...groups],
      series: [{
        id: 'sankey', type: 'sankey', left: columns.left, top: head, width: columns.plot, height: Math.max(boxHeight, 1),
        // The layout is ours (sankeyLayout.ts): one scale without ECharts' uniform gap, and a place for each node.
        nodeWidth: NODE_WIDTH, nodeGap: 0, nodeAlign: 'left', layoutIterations: 0, draggable: false,
        emphasis: { disabled: true }, lineStyle: { curveness: 0.5 },
        label: { position: 'right', distance: LABEL_SPACE, rich: styles },
        data: graph.nodes.map(node => ({
          name: node.key, value: node.value, depth: node.column,
          localX: columns.x(node.column) / columns.plot, localY: (layout.nodes.get(node.key)?.y ?? 0) / Math.max(boxHeight, 1),
          itemStyle: { color: token(colorOf(node)), opacity: nodeOpacity(node), borderRadius: corners(node), ...ring(node) },
          label: { formatter: label(node) },
        })),
        links: drawn.map(ribbonPart => ({ source: ribbonPart.link.source, target: ribbonPart.link.target, value: ribbonPart.value, lineStyle: ribbonStyle(ribbonPart) })),
      }],
    },
  };
}
/* eslint-enable shadcn/no-raw-colors */
