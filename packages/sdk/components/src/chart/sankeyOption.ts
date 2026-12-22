import type { EChartsCoreOption } from 'echarts/core';
import type { ThemeColorToken } from '@ap/ui/theme';
import { REMAINDER_COLOR } from './categoryTopN';
import { token } from './EChart';
import { CHART_MARKS, chartFontFamily, chartMarkFontSize, selectionRing, timelineCorners } from './chartMarks';
import { ellipsisWidth, fitParts, HIDDEN_NAME, leastName, PART_GAP, partsFit, VALUE_GAP, type FittedParts } from './chartTextFit';
import { measureChartText } from './chartTextMeasure';
import { kindItemTooltip } from './kindItemTooltip';
import { SANKEY_LABEL, type SankeyLayout } from './sankeyLayout';
import type { SankeyGraph, SankeyHighlight, SankeyLink, SankeyNode, SankeyPart } from './sankeyModel';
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
/** Free px after a label, before the next node. */
const LABEL_END = 4;
/** Least px of a column for its ribbons, the space around the label included. */
const FLOW_ROOM = 24;
/* eslint-disable shadcn/no-raw-colors -- theme token names for token(), not classes */
/** Fill of a ribbon at rest and lit. On the card, axis-label text keeps 4.5:1 over one lit ribbon of any series colour; where two cross only `text-primary` does. */
const RIBBON = { quiet: 0.2, colored: 0.28, lit: 0.45 } as const;
/** Half way to `blurOpacity`: what is off the flow under the pointer, which comes and goes. A ribbon is already a tint, so it stops here for a selection too; at `blurOpacity` its shape would be gone. */
const HALF_BLUR = (1 + CHART_MARKS.blurOpacity) / 2;
/** What ECharts says of the mark under the pointer. */
export type SankeyMark = { componentType?: string; dataType?: string; dataIndex: number; /** Of a `graphic` element: the key of the split item it names. */ name?: string };
type Ribbon = { link: SankeyLink; value: number; state: 'rest' | 'on' | 'off' };
const AUTO_COLORS: readonly ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'];

export function sankeyColors(spec: SankeySpec) {
  const colors = new Map<string, ThemeColorToken>();
  spec.items.forEach(({ id, color }, index) => { if (!colors.has(id)) colors.set(id, color ?? AUTO_COLORS[index % AUTO_COLORS.length] ?? REMAINDER_COLOR); });
  return (node: SankeyNode): ThemeColorToken => (node.item === undefined ? undefined : colors.get(node.item)) ?? REMAINDER_COLOR;
}

/** Every word in the plot has the size and weight of an axis label. */
const labelFont = () => ({ fontFamily: chartFontFamily(), fontSize: chartMarkFontSize(), fontWeight: 400 });
/** The canvas breaks a line at a control character, and `{}|` are its rich-text marks. Spaces around a name are no part of it. */
const oneLine = (words: string) => words.replace(/[{}|\p{Cc}]/gu, ' ').trim();
const itemName = (text: SankeyText, node: SankeyNode) => oneLine(node.kind === 'item' ? text.item(node.item) : text.base(node));

/** The least width of a column that keeps every value whole beside three letters of its name. A value past `MAX_LABEL` has no room in any column. */
export function sankeyLeastColumn(graph: SankeyGraph, layout: SankeyLayout, text: SankeyText, inset: number = CARD_INSET): number {
  const font = labelFont();
  const drawn = [...graph.nodes.filter(({ key }) => !layout.hidden.has(key)), ...layout.groups.flatMap(({ key }) => graph.wholes.get(key) ?? [])];
  const widest = Math.max(0, ...drawn.map(node => {
    const name = node.part?.kind === 'named' ? oneLine(node.part.id) : node.part ? oneLine(text.part(node.part, node.members.size)) : itemName(text, node);
    return measureChartText(leastName(name) + VALUE_GAP + oneLine(text.amount(node.value)), font);
  }));
  return NODE_WIDTH + Math.max(FLOW_ROOM, LABEL_SPACE + Math.max(LABEL_END, inset) + ellipsisWidth(font)) + Math.min(MAX_LABEL, widest);
}

/**
 * Columns share the width they are given, down to `least` each. Where they do not all fit, the plot scrolls by whole columns: `shown` of them
 * take the width, the next one starts at its edge, and a label ends before the edge it scrolls to. `inset` is the side padding of the card.
 */
export function sankeyColumns(graph: SankeyGraph, available: number, inset: number = CARD_INSET, least = 0) {
  const count = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
  const inner = available - inset * 2;
  const fits = count * least <= inner;
  const shown = fits ? count : Math.min(count, Math.max(1, Math.floor((available - inset) / least)));
  const step = (available - inset) / shown;
  const width = fits ? available : inset + count * step;
  const label = Math.max(0, Math.min(MAX_LABEL, fits ? inner / count - NODE_WIDTH - LABEL_SPACE - LABEL_END : step - NODE_WIDTH - LABEL_SPACE - Math.max(LABEL_END, inset)));
  const plot = fits ? inner - label - LABEL_SPACE : (count - 1) * step + NODE_WIDTH;
  return { count, shown, step, width, label, plot, left: inset, x: (column: number) => count < 2 ? 0 : column * (plot - NODE_WIDTH) / (count - 1) };
}
export type SankeyColumns = ReturnType<typeof sankeyColumns>;

/** The words beside each node, and over the parts of each split one, by node key. They depend on the room and the font alone, not on what is lit. */
export type SankeyLabels = ReadonlyMap<string, FittedParts>;

export function sankeyLabels({ graph, layout, columns, text }: { graph: SankeyGraph; layout: SankeyLayout; columns: SankeyColumns; text: SankeyText }): SankeyLabels {
  const font = labelFont();
  const nameOf = (node: SankeyNode) => itemName(text, node);
  const fullPart = (node: SankeyNode, part: SankeyPart) => oneLine(text.part(part, node.members.size));
  const siblings = (node: SankeyNode) => graph.nodes.filter(other => other.part && other.ref === node.ref);
  /** The full name of every part beside this one, those grouped as the rest too. */
  const fullParts = (node: SankeyNode) => siblings(node).flatMap(other => other.part ? [other.part, ...[...other.members.keys()].map((id): SankeyPart => ({ kind: 'named', id }))].map(part => fullPart(other, part)) : []);
  const fullNames = new Set(graph.nodes.flatMap(node => [nameOf(node), ...(node.part ? [fullPart(node, node.part)] : [])]));
  /** The part's own id tells it apart, unless an item or another part is called that; what every part is called does not. */
  const partNames = new Map(graph.nodes.flatMap(node => {
    if (!node.part) return [];
    const name = fullPart(node, node.part);
    const id = node.part.kind === 'named' && !layout.hidden.has(node.key) && measureChartText(name, font) > columns.label ? oneLine(node.part.id) : name;
    return [[node.key, fullNames.has(id) || fullParts(node).includes(id) ? name : id] as const];
  }));
  const visitsOf = (node: SankeyNode) => node.part ? '' : oneLine(text.visits(node));
  const wholes = layout.groups.flatMap(({ key }) => graph.wholes.get(key) ?? []);
  const places = [...graph.nodes.filter(node => !node.part), ...wholes].map(node => ({ name: nameOf(node), visited: [nameOf(node), visitsOf(node)].filter(Boolean).join(PART_GAP) }));
  /** What a short form must not fit: every other name in the drawing, an item's with its visits too. A part also differs from every part beside it. */
  const otherNames = (node: SankeyNode) => [...new Set([
    ...places.filter(({ name }) => node.part || name !== nameOf(node)).flatMap(({ name, visited }) => [name, visited]),
    ...partNames.values(), ...(node.part ? fullParts(node) : []),
  ])];
  const partsOf = (node: SankeyNode) => ({ name: partNames.get(node.key) ?? nameOf(node), note: visitsOf(node), value: oneLine(text.amount(node.value)), share: text.share(node.value) });
  const named = graph.nodes.filter(({ key }) => !layout.hidden.has(key));
  // A share beside only some parts of an item would read as missing on the others.
  const tightItems = new Set(named.filter(node => node.part && !partsFit(partsOf(node), columns.label, font)).map(node => node.ref));
  const fitted = (node: SankeyNode) => {
    const { share, ...parts } = partsOf(node);
    // What every part is called is no name, so a part with it keeps the end of its id.
    const keepEnd = node.part?.kind === 'named' && parts.name !== oneLine(node.part.id);
    return fitParts(node.part && tightItems.has(node.ref) ? parts : { ...parts, share }, columns.label, otherNames(node), font, { keepEnd });
  };
  return new Map([
    ...[...named, ...wholes].map(node => [node.key, fitted(node)] as const),
    ...[...layout.hidden].map(key => [key, { name: HIDDEN_NAME, value: '' }] as const),
  ]);
}

export function sankeyOption({ graph, layout, columns, text, colorOf, ribbon, highlight, litKey, activeKey, pinnedKey, focusKey, overlap, labels = sankeyLabels({ graph, layout, columns, text }) }: {
  graph: SankeyGraph; layout: SankeyLayout; columns: SankeyColumns; text: SankeyText;
  colorOf: (node: SankeyNode) => ThemeColorToken;
  ribbon: NonNullable<SankeySpec['ribbonColor']>;
  highlight: SankeyHighlight | null;
  /** The key whose units are lit, and the one the reader is at. */
  litKey: string | null; activeKey: string | null; pinnedKey: string | null; focusKey: string | null;
  /** Value of the pinned flow in the item under the pointer. */
  overlap: (key: string) => string | undefined;
  /** Held by the caller between drawings that differ only in what is lit, so those measure nothing. */
  labels?: SankeyLabels;
}): { option: EChartsCoreOption; keyAt: (params: SankeyMark) => string | null } {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const itemOf = (key: string | null) => key === null ? undefined : (graph.wholes.get(key) ?? nodes.get(key))?.item;
  const [litItem, activeItem] = [itemOf(litKey), itemOf(activeKey)];
  const neutral = token('border-control');
  const isUnder = (node: SankeyNode, key: string | null) => key !== null && (node.key === key || node.ref === key);
  const litItems = new Set(graph.nodes.filter(node => node.part && highlight?.nodes.has(node.key)).map(node => node.ref));
  const isLit = (node: SankeyNode) => highlight !== null && (highlight.nodes.has(node.key) || (!node.part && litItems.has(node.key)));
  // The other places of an item keep their full colour while the rest is quieter; that and the repeated name say it is the same item.
  const dimmed = (node: SankeyNode) => highlight !== null && !isLit(node) && (node.item === undefined || (node.item !== litItem && node.item !== activeItem));
  const nodeOpacity = (node: SankeyNode) => !dimmed(node) ? 1 : pinnedKey === null ? HALF_BLUR : CHART_MARKS.blurOpacity;

  const ring = (node: SankeyNode) => {
    if (isUnder(node, pinnedKey)) return { borderColor: token('chart-selection-outline'), borderWidth: selectionRing(true) };
    return isUnder(node, focusKey) ? { borderColor: token('text-primary'), borderWidth: CHART_MARKS.selectionRingWidth } : { borderWidth: 0 };
  };
  // A side is rounded only where no ribbon meets it: a ribbon would show the cut corner as a gap.
  const [entered, left] = [new Set(graph.links.map(link => link.target)), new Set(graph.links.map(link => link.source))];
  const corners = (node: SankeyNode) => timelineCorners(NODE_WIDTH, node.value * layout.scale, { start: !entered.has(node.key), end: !left.has(node.key) }) ?? 0;

  const styled = (style: 'name' | 'value', words: string) => words && `{${style}|${words}}`;
  const label = (node: SankeyNode) => {
    const { name, value } = labels.get(node.key) ?? { name: '', value: '' };
    return `${styled(isLit(node) ? 'value' : 'name', name)}${styled(dimmed(node) ? 'name' : 'value', value && VALUE_GAP + value)}`;
  };

  // A ribbon that only some lit units use is drawn as two that lie side by side in its place, so the lit width is their real share.
  const drawn = graph.links.flatMap((link): Ribbon[] => {
    if (!highlight) return [{ link, value: link.value, state: 'rest' }];
    const [lit, others] = [highlight.links.get(link.key), highlight.others.get(link.key)];
    return [
      ...(lit === undefined ? [] : [{ link, value: lit, state: 'on' as const }]),
      ...(others === undefined ? [] : [{ link, value: others, state: 'off' as const }]),
    ];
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
  // The roles of a bar chart's row name and of the value beside its bar. Text is never faded: `text-muted` is under 4.5:1 on a ribbon. A lit name takes the colour of its value, as lit ribbons can cross under it.
  const rich = (color: ThemeColorToken) => ({ fill: token(color), color: token(color), lineHeight: SANKEY_LABEL.line, ...labelFont() });
  const styles = { name: rich('text-secondary'), value: rich('text-primary') };
  const keyAt = (params: SankeyMark) => params.componentType === 'graphic' ? (params.name !== undefined && graph.wholes.has(params.name) ? params.name : null)
    : params.componentType !== undefined && params.componentType !== 'series' ? null
    : (params.dataType === 'edge' ? drawn[params.dataIndex]?.link.key : graph.nodes[params.dataIndex]?.key) ?? null;

  const headings = Array.from({ length: columns.count }, (_, column) => ({
    type: 'text', id: `step-${column}`, silent: true, x: columns.left + columns.x(column), y: 4,
    style: { text: text.column(column), fill: token('text-secondary'), ...labelFont() },
  }));
  // The name of a split item over its parts, which stand closer together than items do. No node stands for the whole, so the name itself answers the pointer.
  const groups = layout.groups.flatMap(group => {
    const whole = graph.wholes.get(group.key);
    return whole ? [{
      type: 'text', id: `name-${group.key}`, name: group.key, tooltip: {}, z: 3, x: columns.left + columns.x(group.column) + NODE_WIDTH + LABEL_SPACE, y: head + group.name,
      style: { text: label(whole), verticalAlign: 'middle', rich: styles },
    }] : [];
  });

  return {
    keyAt,
    option: {
      animation: false,
      tooltip: { trigger: 'item', ...kindItemTooltip<SankeyMark>(params => {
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
