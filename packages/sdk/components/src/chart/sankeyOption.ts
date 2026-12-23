import type { EChartsCoreOption } from 'echarts/core';
import type { ThemeColorToken } from '@ap/ui/theme';
import { REMAINDER_COLOR } from './categoryTopN';
import { token } from './EChart';
import { CHART_MARKS, chartFontFamily, chartMarkFontSize, selectionRing, timelineCorners } from './chartMarks';
import { fitParts, fittedWidth, leastName, leastParts, nameIndex, PART_GAP, partsFit, VALUE_GAP, wholeParts, type ChartTextParts, type FittedParts, type OtherNames } from './chartTextFit';
import { measureChartText } from './chartTextMeasure';
import { kindItemTooltip } from './kindItemTooltip';
import { SANKEY_LABEL, thinned, type Box, type SankeyLayout } from './sankeyLayout';
import type { SankeyGraph, SankeyHighlight, SankeyLink, SankeyNode, SankeyPart } from './sankeyModel';
import type { SankeyOutline } from './sankeySeries';
import type { SankeySpec } from './sankeySpec';
import type { SankeyText } from './sankeyText';

export const SANKEY_FOOT = 8;
/** The step headings are drawn in the canvas, so a copied or printed image has them. Columns without one leave no room for it. */
export const sankeyHead = (graph: SankeyGraph) => graph.arrangement === 'layers' ? SANKEY_FOOT : 24;
const NODE_WIDTH = 12;
/** The side padding of a full card (`px-4`), so the plot shares its left and right edges with the title and the notes. */
const CARD_INSET = 16;
const LABEL_SPACE = 6;
/** The widest value that may ask for room in its column. A wider one is written where there happens to be room. */
const MAX_VALUE = 200;
/** Free px after a label, before the next node. */
const LABEL_END = 4;
/** Least px between the bars of two columns, whatever words stand there. */
const FLOW_ROOM = 24;
/** A bar lower than this has a pointer area of this height around it, as far as the bars above and below leave it. */
const POINTER_HEIGHT = 16;
/** A bar lower than this can lie between two pixels, where a ribbon that passes over its place would answer for it. */
const PIXEL = 1;
/** Within the z of the series: over a ribbon (0) and under a bar (10). */
const OVER_RIBBONS = 5;
/** Rounding in the place of a column takes no room from a text that just fits. */
const ROUNDING = 1e-6;
/* eslint-disable shadcn/no-raw-colors -- theme token names for token(), not classes */
/** Fill of a ribbon at rest and lit. On the card, axis-label text keeps 4.5:1 over one lit ribbon of any series colour; where two cross only `text-primary` does. */
const RIBBON = { quiet: 0.2, colored: 0.28, lit: 0.45 } as const;
/** Half way to `blurOpacity`: what is off the flow under the pointer, which comes and goes. A ribbon is already a tint, so it stops here for a selection too; at `blurOpacity` its shape would be gone. */
const HALF_BLUR = (1 + CHART_MARKS.blurOpacity) / 2;
/** What ECharts says of the mark under the pointer. */
export type SankeyMark = { componentType?: string; dataType?: string; dataIndex: number; /** Of a `graphic` element: the key of the split item it names, or of the node whose pointer area it is. */ name?: string };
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

/**
 * Where the columns stand. Without `shown` they all fit: the last one keeps `last` px free for its words, an equal share of the width unless told,
 * and the others share the rest. With it the plot scrolls by whole columns: `shown` of them take the width, the next one starts at its edge,
 * and a label ends before the edge it scrolls to. `inset` is the side padding of the card.
 */
export function sankeyColumns(graph: SankeyGraph, available: number, inset: number = CARD_INSET, { last, shown }: { last?: number; shown?: number } = {}) {
  const count = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
  const inner = available - inset * 2;
  const around = NODE_WIDTH + LABEL_SPACE + LABEL_END;
  const view = shown ?? count;
  const step = (available - inset) / view;
  const width = shown === undefined ? available : inset + count * step;
  const label = Math.max(0, shown === undefined ? last ?? inner / count - around : step - NODE_WIDTH - LABEL_SPACE - scrolledEnd(inset));
  const plot = shown === undefined ? inner - label - LABEL_SPACE : (count - 1) * step + NODE_WIDTH;
  const pitch = count < 2 ? 0 : (plot - NODE_WIDTH) / (count - 1);
  return {
    count, shown: view, step, width, plot, pitch, left: inset, x: (column: number) => column * pitch,
    /** Room for a label: in the last column, and in one that has a column after it. */
    label, between: shown === undefined && count > 1 ? pitch - around : label,
  };
}
/** Free px after a label of a plot that scrolls. */
const scrolledEnd = (inset: number) => Math.max(LABEL_END, inset);
export type SankeyColumns = ReturnType<typeof sankeyColumns>;
const labelRoom = (columns: SankeyColumns, column: number) => (column < columns.count - 1 ? columns.between : columns.label) + ROUNDING;

/** The words the plot draws. They depend on the room and the font alone, not on what is lit. */
export type SankeyLabels = {
  /** Beside each node, and over the parts of each split one, by node key. A node without an entry has no words: its bar says that it is there. */
  marks: ReadonlyMap<string, FittedParts>;
  /** Over each column. */
  steps: readonly string[];
};

/** Everything a node has to say, and what a short form of its name must not fit. */
type NodeWords = {
  node: SankeyNode;
  parts: ChartTextParts;
  /** The id of a part, where nothing else in the plot is called that: a shorter name. */
  id?: string;
  /** What every part is called is no name, so a part with it keeps the end of its id. */
  keepEnd: boolean;
  others: OtherNames;
};
/** The words of a graph before there is a room for them, read and compared once: a fit looks each node up. Held by the caller between fits in one font. */
export function sankeyNames(graph: SankeyGraph, text: SankeyText) {
  const names = new Map([...graph.nodes, ...graph.wholes.values()].map(node => [node, itemName(text, node)]));
  const nameOf = (node: SankeyNode) => names.get(node) ?? '';
  const fullPart = (node: SankeyNode, part: SankeyPart) => oneLine(text.part(part, node.members.size));
  /** The full name of every part of a split item, those grouped as the rest too. */
  const beside = new Map<string | undefined, Set<string>>();
  for (const node of graph.nodes) {
    if (!node.part) continue;
    const own = beside.get(node.ref) ?? new Set();
    beside.set(node.ref, own);
    for (const part of [node.part, ...[...node.members.keys()].map((id): SankeyPart => ({ kind: 'named', id }))]) own.add(fullPart(node, part));
  }
  const besideIndex = new Map([...beside].map(([ref, own]) => [ref, nameIndex(own)]));
  const fullNames = new Set(graph.nodes.flatMap(node => [nameOf(node), ...(node.part ? [fullPart(node, node.part)] : [])]));
  const wholes = [...beside.keys()].flatMap(ref => graph.wholes.get(ref ?? '') ?? []);

  /** Every name in the drawing, an item's with its visits too, with the item name it is a form of; null where it is of more than one, or of a part. */
  const forms = new Map<string, string | null>();
  const hold = (form: string, name: string | null) => { forms.set(form, !forms.has(form) || forms.get(form) === name ? name : null); };
  const visited = new Map<string, Set<string>>();
  const visitsOf = (node: SankeyNode) => node.part ? '' : oneLine(text.visits(node));
  for (const node of [...graph.nodes.filter(node => !node.part), ...wholes]) {
    const [name, visits] = [nameOf(node), visitsOf(node)];
    const form = [name, visits].filter(Boolean).join(PART_GAP);
    hold(name, name); hold(form, name);
    visited.set(name, (visited.get(name) ?? new Set()).add(form));
  }
  const partId = (node: SankeyNode, part: SankeyPart) => {
    const id = part.kind === 'named' ? oneLine(part.id) : undefined;
    return id === undefined || fullNames.has(id) || beside.get(node.ref)?.has(id) ? undefined : id;
  };
  for (const node of graph.nodes) if (node.part) for (const name of [fullPart(node, node.part), partId(node, node.part)]) if (name !== undefined) hold(name, null);
  const index = nameIndex(forms.keys());
  const repeats = new Map([...visited].map(([name, own]) => [name, [...own]]));

  const wordsOf = (node: SankeyNode): NodeWords => {
    const said = { note: visitsOf(node), value: oneLine(text.amount(node.value)), share: text.share(node.value) };
    if (!node.part) {
      const name = nameOf(node);
      return { node, parts: { ...said, name, repeats: repeats.get(name) }, keepEnd: false, others: (head, tail, own) => index(head, tail, other => other === own || forms.get(other) === name) };
    }
    const [name, id] = [fullPart(node, node.part), partId(node, node.part)];
    const others: OtherNames = (head, tail, own) => {
      const itself = (other: string) => other === own || other === name || other === id;
      return index(head, tail, itself) || !!besideIndex.get(node.ref)?.(head, tail, itself);
    };
    return { node, parts: { ...said, name }, id, keepEnd: node.part.kind === 'named' && name !== oneLine(node.part.id), others };
  };
  const columns: NodeWords[][] = Array.from({ length: Math.max(0, ...graph.nodes.map(node => node.column)) + 1 }, () => []);
  for (const node of graph.nodes) columns[node.column]?.push(wordsOf(node));
  return {
    /** The nodes of each column, and the split items over their parts. */
    columns, wholes: wholes.map(wordsOf),
    steps: columns.map((_, column) => oneLine(text.column(column))),
    /** Measured once for all widths of the plot. */
    ask: once(askOf),
  };
}
export type SankeyNames = ReturnType<typeof sankeyNames>;

function once<T>(read: (words: NodeWords) => T): (words: NodeWords) => T {
  const held = new Map<NodeWords, T>();
  return words => {
    const known = held.get(words) ?? read(words);
    held.set(words, known);
    return known;
  };
}

/**
 * The label width a node asks for, from its words alone: what its value of up to `MAX_VALUE` takes beside the name, where three letters of the name,
 * or all of a shorter one, are enough for that; else what the name takes, within the same width; else nothing. What it asks for is drawn in that
 * width. The rest is written where there is room, and read by pointer, keyboard and table. `name`: the least width in which its name is written.
 */
function askOf({ parts, id, keepEnd, others }: NodeWords): { ask: number; name: number } {
  // A node that is called nothing has no label.
  if (!parts.name && !parts.note) return { ask: 0, name: Infinity };
  const font = labelFont();
  const value = measureChartText(parts.value, font);
  const most = measureChartText(leastName(id ?? parts.name) + (parts.value && VALUE_GAP), font) + Math.min(MAX_VALUE, value);
  const forms = [leastParts(parts, others, font, { keepEnd }), ...(id === undefined ? [] : [leastParts({ ...parts, name: id }, others, font)])];
  const least = { name: Math.min(...forms.map(({ name }) => name)), value: value > MAX_VALUE + ROUNDING ? Infinity : Math.min(...forms.map(form => form.value)) };
  return { ask: [least.value, least.name].find(width => width <= most + ROUNDING) ?? 0, name: least.name };
}

/**
 * The words of a node in its room without the share, which goes first and so never decides whether there is a name. The name and the value are
 * written only where `sure` px hold them too: what a plot that scrolls has at every width. More room there only lengthens the name.
 */
function fitWords(words: NodeWords, room: number, sure = room): FittedParts {
  const { parts: { share: _, ...parts }, id, keepEnd, others } = words;
  const font = labelFont();
  if (sure < room) {
    const held = fitWords(words, sure);
    if (!held.name) return held;
    if (parts.value && !held.value) return fitWords({ ...words, parts: { ...parts, value: '' } }, room);
  }
  const full = fitParts(parts, room, others, font, { keepEnd });
  const whole = full.name === parts.name;
  if (id === undefined || id === parts.name || (whole && full.value)) return full;
  // The id alone is a shorter name, so it is tried before the value goes.
  const short = fitParts({ ...parts, name: id }, room, others, font);
  return short.value || (short.name && !full.value && !whole) ? short : full;
}

/** The places of the nodes of a column, from the top. */
const boxesOf = (words: readonly NodeWords[], layout: SankeyLayout) => words.flatMap(({ node }): [string, Box][] => {
  const box = layout.nodes.get(node.key);
  return box ? [[node.key, box]] : [];
}).sort(([, a], [, b]) => a.y - b.y);

/** The nodes of each column that have a line for their name, and the label width that the column needs for what they ask. */
type SankeyLines = readonly { named: ReadonlySet<NodeWords>; needed: number }[];
/**
 * Who has a line is settled here once, from the words and the height: the width of the plot has no say in it. Those that ask for room come first,
 * the largest first, and all of them are written in the needed width. One that asks for none gets a line that is still free then, the least wide
 * first, and is written once there is room: it takes the line of no name that a narrower plot has.
 */
function sankeyLines(names: SankeyNames, layout: SankeyLayout): SankeyLines {
  return names.columns.map((nodes, column) => {
    const byKey = new Map(nodes.map(words => [words.node.key, names.ask(words)]));
    const left = new Set(thinned(boxesOf(nodes, layout), key => { const { ask, name } = byKey.get(key) ?? { ask: 0, name: Infinity }; return ask ? 0 : name; }));
    const named = new Set(nodes.filter(({ node }) => layout.nodes.has(node.key) && !left.has(node.key)));
    return { named, needed: Math.max(0, ...[...named, ...names.wholes.filter(({ node }) => node.column === column)].map(words => names.ask(words).ask)) };
  });
}

type ColumnWords = { marks: Map<string, FittedParts>; step: string };
/** The words of one column in labels of `room` px, of which `sure` decide what is written. */
function fitColumn(names: SankeyNames, lines: SankeyLines, column: number, room: number, sure = room): ColumnWords {
  const font = labelFont();
  const nodes = names.columns[column] ?? [];
  const wholes = names.wholes.filter(({ node }) => node.column === column);
  const marks = new Map(wholes.map(words => [words.node.key, fitWords(words, room, sure)]));
  for (const own of lines[column]?.named ?? []) {
    const words = fitWords(own, room, sure);
    if (words.name) marks.set(own.node.key, words);
  }
  // A share beside only some parts of an item would read as missing on the others, one without a name too.
  const holdsShare = ({ node, parts }: NodeWords) => {
    const { name, value } = marks.get(node.key) ?? { name: '', value: '' };
    return !!name && value === parts.value && partsFit(parts, sure, font);
  };
  const shared = new Set([...nodes, ...wholes].filter(holdsShare));
  const tightItems = new Set(nodes.filter(words => words.node.part && !shared.has(words)).map(({ node }) => node.ref));
  for (const { node, parts } of shared) if (!node.part || !tightItems.has(node.ref)) marks.set(node.key, wholeParts(parts));
  return { marks, step: fitParts({ name: names.steps[column] ?? '', value: '' }, NODE_WIDTH + LABEL_SPACE + room, names.steps, font).name };
}

/** `sure`: the room of each column that decides what is written, where it is less than there is. */
export function sankeyLabels({ graph, layout, columns, text, names = sankeyNames(graph, text), lines = sankeyLines(names, layout), sure }: {
  graph: SankeyGraph; layout: SankeyLayout; columns: SankeyColumns; text: SankeyText; names?: SankeyNames; lines?: SankeyLines; sure?: (column: number) => number;
}): SankeyLabels {
  const drawn = names.columns.map((_, column) => {
    const room = labelRoom(columns, column);
    return fitColumn(names, lines, column, room, sure && Math.min(room, sure(column) + ROUNDING));
  });
  return { marks: new Map(drawn.flatMap(({ marks }) => [...marks])), steps: drawn.map(({ step }) => step) };
}

/**
 * The columns of a plot and the words in them. What the columns need follows from the words; `available` says only how many of them fit. Where all
 * do, they are in view: the last label takes what it can write up to an equal share, and the other columns the rest. Else the plot scrolls by as
 * many whole columns as fit. No room is less than the needed one, and a name or value that needs more is written only once all columns are in view,
 * so a wider plot shows no fewer columns and loses no name and no value.
 */
export function fitSankey({ graph, layout, text, available, inset = CARD_INSET, names = sankeyNames(graph, text) }: {
  graph: SankeyGraph; layout: SankeyLayout; text: SankeyText; available: number; inset?: number; names?: SankeyNames;
}): { columns: SankeyColumns; labels: SankeyLabels } {
  const font = labelFont();
  const lines = sankeyLines(names, layout);
  // The last column has no bar after it, so it needs no more than its own words do.
  const needed = { between: Math.max(0, ...lines.slice(0, -1).map(line => line.needed)), last: lines.at(-1)?.needed ?? 0 };
  const even = sankeyColumns(graph, available, inset);
  const end = even.count - 1;
  const pitch = NODE_WIDTH + Math.max(FLOW_ROOM, LABEL_SPACE + LABEL_END + needed.between);
  /** What the other columns leave for the last label at their needed width. */
  const free = available - inset * 2 - end * pitch - NODE_WIDTH - LABEL_SPACE;
  if (end === 0 || free >= needed.last) {
    const { marks, step } = fitColumn(names, lines, end, Infinity);
    const whole = Math.max(measureChartText(step, font) - NODE_WIDTH - LABEL_SPACE, ...[...marks.values()].map(words => fittedWidth(words, font)));
    const columns = sankeyColumns(graph, available, inset, { last: Math.min(free, Math.max(needed.last, Math.min(whole, even.label))) });
    return { columns, labels: sankeyLabels({ graph, layout, columns, text, names, lines }) };
  }
  const step = NODE_WIDTH + Math.max(FLOW_ROOM, LABEL_SPACE + scrolledEnd(inset) + Math.max(needed.between, needed.last));
  const columns = sankeyColumns(graph, available, inset, { shown: Math.max(1, Math.floor((available - inset) / step)) });
  return { columns, labels: sankeyLabels({ graph, layout, columns, text, names, lines, sure: column => column < end ? needed.between : needed.last }) };
}

/**
 * The pointer area around each low bar, as far as the bars above and below leave it, and one row of pixels `over` the ribbons for a bar that can lie
 * between two pixels. They depend on where the bars stand, not on what is lit.
 */
export function sankeyAreas(graph: SankeyGraph, layout: SankeyLayout, columns: SankeyColumns) {
  const head = sankeyHead(graph);
  const bars: { key: string; top: number; bottom: number }[][] = Array.from({ length: columns.count }, () => []);
  for (const { key, column } of graph.nodes) {
    const box = layout.nodes.get(key);
    if (box) bars[column]?.push({ key, top: box.y, bottom: box.y + box.height });
  }
  /** The columns a ribbon passes without stopping. */
  const passed = new Set<number>();
  const columnOf = new Map(graph.nodes.map(node => [node.key, node.column]));
  for (const { source, target } of graph.links) for (let column = (columnOf.get(source) ?? 0) + 1; column < (columnOf.get(target) ?? 0); column += 1) passed.add(column);
  return bars.flatMap((own, column) => own.sort((a, b) => a.top - b.top).flatMap(({ key, top, bottom }, i) => {
    if (bottom - top >= POINTER_HEIGHT) return [];
    const middle = (top + bottom) / 2;
    const [above, below] = [own[i - 1], own[i + 1]];
    const from = Math.max(middle - POINTER_HEIGHT / 2, above ? (above.bottom + top) / 2 : -Infinity);
    const to = Math.min(middle + POINTER_HEIGHT / 2, below ? (bottom + below.top) / 2 : Infinity);
    const area = (y: number, height: number) => ({ x: columns.left + columns.x(column), y: head + y, width: NODE_WIDTH, height });
    // Around the nearest whole px, so it holds one pixel and not two, and no pixel of a bar 1px away.
    const row = passed.has(column) && bottom - top < PIXEL ? [{ key, over: true, shape: area(Math.round(head + middle) - head - PIXEL / 2, PIXEL) }] : [];
    return [{ key, over: false, shape: area(from, to - from) }, ...row];
  }));
}

export function sankeyOption({ graph, layout, columns, text, colorOf, ribbon, highlight, litKey, activeKey, pinnedKey, focusKey, overlap, labels = sankeyLabels({ graph, layout, columns, text }), areas = sankeyAreas(graph, layout, columns) }: {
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
  areas?: ReturnType<typeof sankeyAreas>;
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

  // A side is rounded only where no ribbon meets it: a ribbon would show the cut corner as a gap.
  const [entered, left] = [new Set(graph.links.map(link => link.target)), new Set(graph.links.map(link => link.source))];
  const corners = (node: SankeyNode) => timelineCorners(NODE_WIDTH, node.value * layout.scale, { start: !entered.has(node.key), end: !left.has(node.key) }) ?? 0;

  const styled = (style: 'name' | 'value', words: string) => words && `{${style}|${words}}`;
  const label = (node: SankeyNode) => {
    const { name, value } = labels.marks.get(node.key) ?? { name: '', value: '' };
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
    };
  };

  const head = sankeyHead(graph);
  const boxHeight = layout.scale * Math.max(0, ...Array.from({ length: columns.count }, (_, column) => graph.nodes.filter(n => n.column === column).reduce((sum, n) => sum + n.value, 0)));
  // The roles of a bar chart's row name and of the value beside its bar. Text is never faded: `text-muted` is under 4.5:1 on a ribbon. A lit name takes the colour of its value, as lit ribbons can cross under it.
  const rich = (color: ThemeColorToken) => ({ fill: token(color), color: token(color), lineHeight: SANKEY_LABEL.line, ...labelFont() });
  const styles = { name: rich('text-secondary'), value: rich('text-primary') };
  const keyAt = (params: SankeyMark) => params.componentType === 'graphic' ? (params.name !== undefined && (graph.wholes.has(params.name) || nodes.has(params.name)) ? params.name : null)
    : params.componentType !== undefined && params.componentType !== 'series' ? null
    : (params.dataType === 'edge' ? drawn[params.dataIndex]?.link.key : graph.nodes[params.dataIndex]?.key) ?? null;

  const headings = Array.from({ length: columns.count }, (_, column) => ({
    type: 'text', id: `step-${column}`, silent: true, x: columns.left + columns.x(column), y: 4,
    style: { text: labels.steps[column] ?? '', fill: token('text-secondary'), ...labelFont() },
  }));
  // A split item whose name has no room has no bar of its own either, so its parts tell its total.
  const unnamed = (key: string) => {
    const ref = nodes.get(key)?.part && nodes.get(key)?.ref;
    const whole = ref && !labels.marks.get(ref)?.name ? graph.wholes.get(ref) : undefined;
    return whole && `${text.name(whole)} ${text.amount(whole.value)}`;
  };
  const tooltip = kindItemTooltip<SankeyMark>(params => {
    const key = keyAt(params);
    return key === null ? undefined : [...text.describe(key), unnamed(key), overlap(key), key === pinnedKey ? undefined : text.offer(key)];
  });
  // The name of a split item over its parts, which stand closer together than items do. No node stands for the whole, so the name itself answers
  // the pointer. ECharts does not use the chart's formatter for a graphic: without its own it would show the key.
  const groups = layout.groups.flatMap(group => {
    const whole = graph.wholes.get(group.key);
    return whole ? [{
      type: 'text', id: `name-${group.key}`, name: group.key, tooltip: { formatter: tooltip.formatter }, z: 3, x: columns.left + columns.x(group.column) + NODE_WIDTH + LABEL_SPACE, y: head + group.name,
      style: { text: label(whole), verticalAlign: 'middle', rich: styles },
    }] : [];
  });

  // Under the series, so a bar, a ribbon or a word that is drawn there answers first; the row of a bar that a ribbon can cover is over the ribbons alone.
  const pointerAreas = areas.map(({ key, over, shape }) => ({
    type: 'rect', id: `${over ? 'row' : 'area'}-${key}`, name: key, tooltip: { formatter: tooltip.formatter }, ...(over ? { z: 2, z2: OVER_RIBBONS } : { z: 1 }), invisible: true, shape,
  }));

  // An outline is wider than its mark, so as part of the mark it would take the pointer from a bar beside it. `sankeySeries.ts` draws it, silent, on
  // the shape that the engine gave the mark.
  const outlines: SankeyOutline[] = [
    ...drawn.flatMap((part, dataIndex): SankeyOutline[] => part.link.key !== pinnedKey ? []
      : [{ dataType: 'edge', dataIndex, style: { stroke: token('chart-selection-outline'), lineWidth: selectionRing(true), opacity: ribbonStyle(part).opacity } }]),
    ...graph.nodes.flatMap((node, dataIndex): SankeyOutline[] => {
      if (!isUnder(node, pinnedKey) && !isUnder(node, focusKey)) return [];
      return [{ dataType: 'node', dataIndex, style: { stroke: token(isUnder(node, pinnedKey) ? 'chart-selection-outline' : 'text-primary'), lineWidth: selectionRing(true), opacity: nodeOpacity(node) } }];
    }),
  ];

  return {
    keyAt,
    option: {
      animation: false,
      tooltip: { trigger: 'item', ...tooltip },
      graphic: [...headings, ...groups, ...pointerAreas],
      series: [{
        type: 'sankey', id: 'sankey', left: columns.left, top: head, width: columns.plot, height: Math.max(boxHeight, 1),
        // The layout is ours (sankeyLayout.ts): one scale without ECharts' uniform gap, and a place for each node.
        nodeWidth: NODE_WIDTH, nodeGap: 0, nodeAlign: 'left', layoutIterations: 0, draggable: false,
        emphasis: { disabled: true }, label: { position: 'right', distance: LABEL_SPACE, rich: styles }, lineStyle: { curveness: 0.5 },
        data: graph.nodes.map(node => ({
          name: node.key, value: node.value, depth: node.column,
          localX: columns.x(node.column) / columns.plot, localY: (layout.nodes.get(node.key)?.y ?? 0) / Math.max(boxHeight, 1),
          itemStyle: { color: token(colorOf(node)), opacity: nodeOpacity(node), borderRadius: corners(node) }, label: { formatter: label(node) },
        })),
        links: drawn.map(part => ({ source: part.link.source, target: part.link.target, value: part.value, lineStyle: ribbonStyle(part) })),
        outlines,
      }],
    },
  };
}
/* eslint-enable shadcn/no-raw-colors */
