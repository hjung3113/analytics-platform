import { formatText, type Lang, type TextParams } from '@ap/kernel';
import { addsUp, chartPrecision, roundingShows, shareNumber, sharePrecision, sharesRound, shareText, valueWriter } from './chartNumbers';
import { COMPONENTS_MESSAGES } from '../messages';
import { bareUnit, valueWithUnit, withUnit } from './chartUnitText';
import { SANKEY_STEP_CEILING, sankeyPaths, type SankeyGraph, type SankeyNode, type SankeyPart, type SankeyPathStop } from './sankeyModel';
import { SANKEY_MESSAGES } from './sankeyMessages';
import type { SankeySpec } from './sankeySpec';

type Key = keyof typeof SANKEY_MESSAGES;
/** `cells` and `csv` call the menu's format, so read them only for a row that is shown or exported. */
export type SankeyRow = { key: string; pinnable: boolean; readonly cells: string[]; readonly csv: (string | number)[] };
export type SankeyRows = { paths: SankeyRow[]; items: SankeyRow[]; flows: SankeyRow[] };

const range = (min: number, max: number) => min === max ? `${max}` : `${min}~${max}`;
const listVisits = (nth: readonly number[]) => {
  const first = nth[0] ?? 0;
  const last = nth.at(-1) ?? 0;
  return nth.length > 2 && last - first === nth.length - 1 ? range(first, last) : nth.join(', ');
};

/** Every word the chart shows for a graph, so the labels, tooltip, summary, table and CSV cannot disagree. */
export function sankeyText(graph: SankeyGraph, spec: SankeySpec, lang: Lang, declaredUnit: string) {
  const unit = bareUnit(declaredUnit);
  const m = (key: Key, params?: TextParams) => formatText(SANKEY_MESSAGES[key], lang, params);
  const labels = new Map([...spec.items].reverse().map(({ id, label }) => [id, label]));
  const item = (id: string | undefined) => labels.get(id ?? '') ?? id ?? '';
  // Every drawn or listed part, so folding a step does not change the digits.
  const allNodes = [...graph.all.nodes, ...graph.nodes];
  const values = [...allNodes, ...graph.all.links, ...graph.links, ...graph.paths.values()].map(({ value }) => value)
    .concat(allNodes.flatMap(node => [node.ended, ...node.members.values(), ...node.visits.values()]));
  const shareOf = (value: number) => graph.total ? value / graph.total * 100 : 0;
  // The same units add up in another order in each column. What a part lacks is the whole of other parts, so a gap below the smallest part is no gap.
  const least = values.reduce((min, value) => value > 0 ? Math.min(min, value) : min, Infinity);
  const isWhole = (value: number) => value > 0 && graph.total - value < least / 2;
  const sharesAt = sharePrecision(values.filter(value => !isWhole(value)).map(shareOf));
  const precision = chartPrecision([...values, graph.total]);
  const number = valueWriter(spec.valueFormat, precision, lang);
  // As in every other chart, a space stands before the unit; only «%» attaches to the number.
  const amount = (value: number) => valueWithUnit(number(value), unit, unit.startsWith('%') ? '' : ' ');
  const share = (value: number) => shareText(shareOf(value), sharesAt, lang, isWhole(value));
  const partId = (id: string) => [spec.parts?.label, id].filter(Boolean).join(' ');
  const part = (value: SankeyPart, members: number) => value.kind === 'named' ? partId(value.id) : value.kind === 'none' ? m('noPart') : m('other', { n: members });
  /** Empty when every unit is here for the first time. */
  const visits = (node: SankeyNode) => {
    const nth = [...node.visits.keys()].sort((a, b) => a - b);
    return (nth.at(-1) ?? 0) > 1 ? m('visit', { n: listVisits(nth) }) : '';
  };
  const base = (node: SankeyNode) => {
    switch (node.kind) {
      case 'other': return m('other', { n: node.members.size });
      case 'end': return m('end');
      case 'rest': return m(graph.arrangement === 'steps' ? 'later' : 'laterColumns', { n: range(...graph.hidden ?? [0, 0]) });
      case 'item': return [item(node.item), node.part && part(node.part, node.members.size)].filter(Boolean).join(' ');
    }
  };
  const name = (node: SankeyNode) => [base(node), visits(node)].filter(Boolean).join(' · ');
  const nodes = new Map([...graph.wholes, ...graph.all.nodes.map(node => [node.key, node] as const), ...graph.nodes.map(node => [node.key, node] as const)]);
  const links = new Map(graph.links.map(link => [link.key, link]));
  const nameOf = (key: string) => { const node = nodes.get(key); return node ? name(node) : ''; };
  const linkName = (link: { source: string; target: string }) => `${nameOf(link.source)} → ${nameOf(link.target)}`;
  const stop = ({ item: id, part: used }: SankeyPathStop) => used === undefined ? item(id) : `${item(id)} ${used === null ? m('noPart') : partId(used)}`;
  const pathName = (stops: readonly SankeyPathStop[]) => stops.map(stop).join(' → ');
  const valueShare = (value: number) => `${amount(value)} · ${m(graph.arrangement === 'ends' ? 'shareOfMoves' : 'shareOf', { total: amount(graph.total), share: share(value) })}`;
  const members = (node: SankeyNode) => [...node.members].sort((a, b) => b[1] - a[1])
    .map(([id, value]) => `${node.kind === 'other' ? item(id) : partId(id)} ${amount(value)}`);
  /** The heading of a column; empty where there is no order to name. */
  const column = (index: number) => {
    if (graph.arrangement === 'ends') return m(index === 0 ? 'leaving' : 'arriving');
    const drawn = graph.nodes.filter(node => node.column === index);
    if (graph.arrangement === 'layers' || drawn.every(node => node.kind === 'end')) return '';
    if (drawn.every(node => node.kind === 'rest' || node.kind === 'end')) return m('laterHead');
    const step = graph.columns[index]?.step;
    return step === undefined ? '' : m('step', { n: step });
  };
  const arrivedLeft = (node: SankeyNode) => {
    if (graph.form !== 'totals' || node.kind !== 'item' || node.part) return undefined;
    const sum = (side: 'source' | 'target') => {
      const own = new Set(graph.nodes.filter(n => n.ref === node.ref).map(n => n.key));
      return graph.links.filter(link => own.has(link[side])).reduce((total, link) => total + link.value, 0);
    };
    const [arrived, left] = [sum('target'), sum('source')];
    return arrived && left && arrived !== left ? m('inOut', { arrived: amount(arrived), left: amount(left) }) : undefined;
  };

  const endOf = (node: SankeyNode) => m('endOf', { n: graph.columns[node.column - 1]?.step ?? node.column });
  /** Where a row belongs. Empty for units that ended: they are at no later step. */
  const rowPlace = (node: SankeyNode | undefined) => {
    if (!node || node.kind === 'end') return '';
    if (graph.arrangement === 'ends') return m(node.column === 0 ? 'leaving' : 'arriving');
    const step = graph.columns[node.column]?.step;
    return step === undefined ? '' : m('step', { n: step });
  };
  /** What a press leads to, said where the reader meets the node. */
  const offer = (key: string) => {
    const node = nodes.get(key);
    if (node?.kind === 'rest') return node.column < SANKEY_STEP_CEILING ? m(graph.arrangement === 'steps' ? 'opensSteps' : 'opensColumns') : undefined;
    return spec.parts && node?.parts === 'splittable' && !node.part ? m('canSplit', { part: spec.parts.label }) : undefined;
  };

  /** What a node, split item, ribbon or path is and how much of the total it holds. */
  function describe(key: string): string[] {
    const node = nodes.get(key);
    if (node) {
      const place = node.kind === 'end' ? endOf(node)
        : [node.kind === 'rest' ? '' : column(node.column), name(node)].filter(Boolean).join(' · ');
      return [
        place, valueShare(node.value),
        ...(node.visits.size > 1 ? [...node.visits].sort(([a], [b]) => a - b).map(([n, value]) => m('visitValue', { n, value: amount(value) })) : []),
        ...(node.ended > 0 && node.goesOn ? [m('ended', { value: amount(node.ended) })] : []),
        ...[arrivedLeft(node)].filter(line => line !== undefined),
        ...members(node),
      ];
    }
    const link = links.get(key);
    if (link) return [linkName(link), valueShare(link.value)];
    const path = graph.paths.get(key);
    return path ? [pathName(path.stops), valueShare(path.value)] : [];
  }

  /** The value column is named by its unit, which is the only place the tables and the CSV say it. */
  const valueHeader = unit || formatText(COMPONENTS_MESSAGES.chartHeaderValue, lang);
  const shareHeader = withUnit(m('columnShare'), '%');
  /** The place column of the tables; none where columns are only layout. */
  const placeName = graph.arrangement === 'steps' ? m('columnStep') : graph.arrangement === 'ends' ? m('columnSide') : undefined;

  /** One projection for the table view and the CSV, each written when it is read, in the same order: every step, whatever the plot folds. A row the plot does not draw has nothing to select, and a group has no item to name. */
  function rows(): SankeyRows {
    const numbers = (value: number) => [number(value), shareNumber(shareOf(value), sharesAt, lang, isWhole(value))];
    const raw = (value: number) => [value, graph.total ? Number((value / graph.total * 100).toFixed(1)) : 0];
    const placed = (at: string) => placeName === undefined ? [] : [at];
    const drawn = new Set([...graph.nodes, ...graph.links].map(({ key }) => key));
    return {
      paths: sankeyPaths(graph).map(({ key, stops, value }) => {
        const label = pathName(stops);
        return { key, pinnable: true, get cells() { return [label, ...numbers(value)]; }, csv: [m('rowPath'), ...placed(''), '', '', '', label, ...raw(value)] };
      }),
      items: graph.all.nodes.map(node => {
        const label = () => {
          const held = members(node);
          const called = node.kind === 'end' ? endOf(node) : name(node);
          return held.length ? `${called} (${held.join(', ')})` : called;
        };
        const place = placed(rowPlace(node));
        return { key: node.key, pinnable: drawn.has(node.key) && node.kind !== 'other' && node.part?.kind !== 'other',
          get cells() { return [...place, label(), ...numbers(node.value)]; }, get csv() { return [m('rowItem'), ...place, label(), '', '', '', ...raw(node.value)]; } };
      }),
      flows: graph.all.links.map(link => ({ link, from: nodes.get(link.source) })).sort((a, b) => (a.from?.column ?? 0) - (b.from?.column ?? 0) || b.link.value - a.link.value).map(({ link, from }) => {
        // Without an order every flow leaves the first side, so only the items name a side.
        const place = placed(graph.arrangement === 'ends' ? '' : rowPlace(from));
        const ends = [nameOf(link.source), nameOf(link.target)];
        return { key: link.key, pinnable: drawn.has(link.key), get cells() { return [...(graph.arrangement === 'steps' ? place : []), ...ends, ...numbers(link.value)]; }, csv: [m('rowFlow'), ...place, '', ...ends, '', ...raw(link.value)] };
      }),
    };
  }

  /** Whether the texts in some drawn column miss the whole by rounding, as a donut's do. A column that does not hold the whole cannot miss it. */
  function rounds() {
    const drawn = new Map<number, number[]>();
    for (const { column: at, value } of graph.nodes) drawn.set(at, [...(drawn.get(at) ?? []), value]);
    return [...drawn.values()].some(parts => addsUp(parts, graph.total) && (sharesRound(parts.map(shareOf), sharesAt)
      || (!spec.valueFormat && roundingShows(parts, graph.total, precision, { madeBy: 'chart' }))));
  }

  return {
    m, number, amount, rounds, share, valueHeader, shareHeader, base, visits, name, item, part, column, describe, offer, rows, placeName,
    csvHeaders: [m('columnRow'), ...(placeName === undefined ? [] : [placeName]), m('columnItem'), m('leaving'), m('arriving'), m('columnPath'), valueHeader, shareHeader],
  };
}
export type SankeyText = ReturnType<typeof sankeyText>;
