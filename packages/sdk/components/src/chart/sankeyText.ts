import { formatNumber } from '@ap/contracts';
import { formatText, type Lang, type TextParams } from '@ap/kernel';
import { percent } from './analysisChartShared';
import { nodeRef, sankeyPaths, type SankeyGraph, type SankeyNode, type SankeyPart, type SankeyPathStop } from './sankeyModel';
import { SANKEY_MESSAGES } from './sankeyMessages';
import type { SankeySpec } from './sankeySpec';

type Key = keyof typeof SANKEY_MESSAGES;
export type SankeyRow = { key: string; pinnable: boolean; cells: string[]; csv: (string | number)[] };
export type SankeyRows = { paths: SankeyRow[]; items: SankeyRow[]; flows: SankeyRow[] };

const range = (min: number, max: number) => min === max ? `${max}` : `${min}~${max}`;
const listVisits = (nth: readonly number[]) => {
  const first = nth[0] ?? 0;
  const last = nth.at(-1) ?? 0;
  return nth.length > 2 && last - first === nth.length - 1 ? range(first, last) : nth.join(', ');
};

/** Every word the chart shows for a graph, so the labels, tooltip, summary, table and CSV cannot disagree. */
export function sankeyText(graph: SankeyGraph, spec: SankeySpec, lang: Lang, unit: string) {
  const m = (key: Key, params?: TextParams) => formatText(SANKEY_MESSAGES[key], lang, params);
  const labels = new Map([...spec.items].reverse().map(({ id, label }) => [id, label]));
  const item = (id: string | undefined) => labels.get(id ?? '') ?? id ?? '';
  const number = (value: number) => spec.valueFormat?.(value) ?? formatNumber(value, lang);
  // Korean counters and «%» attach to the number.
  const amount = (value: number) => `${number(value)}${/^[가-힣%]/.test(unit) || !unit ? '' : ' '}${unit}`;
  const share = (value: number) => percent(graph.total ? value / graph.total * 100 : 0);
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
      case 'rest': return m('later', { n: range(...graph.hidden ?? [0, 0]) });
      case 'item': return [item(node.item), node.part && part(node.part, node.members.size)].filter(Boolean).join(' ');
    }
  };
  const name = (node: SankeyNode) => [base(node), visits(node)].filter(Boolean).join(' · ');
  const nodes = new Map([...graph.wholes, ...graph.nodes.map(node => [node.key, node] as const)]);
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
      const own = new Set(graph.nodes.filter(n => n.column === node.column && n.item === node.item).map(n => n.key));
      return graph.links.filter(link => own.has(link[side])).reduce((total, link) => total + link.value, 0);
    };
    const [arrived, left] = [sum('target'), sum('source')];
    return arrived && left && arrived !== left ? m('inOut', { arrived: amount(arrived), left: amount(left) }) : undefined;
  };

  /** What a node, split item, ribbon or path is and how much of the total it holds. */
  function describe(key: string): string[] {
    const node = nodes.get(key);
    if (node) {
      const place = node.kind === 'end' && graph.arrangement === 'steps' ? m('endOf', { n: graph.columns[node.column - 1]?.step ?? node.column })
        : [node.kind === 'rest' ? '' : column(node.column), name(node)].filter(Boolean).join(' · ');
      return [
        place, valueShare(node.value),
        ...(node.visits.size > 1 ? [...node.visits].sort(([a], [b]) => a - b).map(([n, value]) => m('visitValue', { n, value: amount(value) })) : []),
        ...(node.ended > 0 && node.ended < node.value ? [m('ended', { value: amount(node.ended) })] : []),
        ...[arrivedLeft(node)].filter(line => line !== undefined),
        ...members(node),
      ];
    }
    const link = links.get(key);
    if (link) return [linkName(link), valueShare(link.value)];
    const path = graph.paths.get(key);
    return path ? [pathName(path.stops), valueShare(path.value)] : [];
  }

  /** One projection for the table view and the CSV, in the same order. */
  function rows(): SankeyRows {
    const numbers = (value: number) => [number(value), share(value)];
    const raw = (value: number) => [value, graph.total ? Number((value / graph.total * 100).toFixed(1)) : 0];
    return {
      paths: sankeyPaths(graph).map(({ key, stops, value }) => {
        const label = pathName(stops);
        return { key, pinnable: true, cells: [label, ...numbers(value)], csv: [m('rowPath'), '', '', '', '', label, ...raw(value)] };
      }),
      items: graph.nodes.map(node => {
        const held = members(node);
        const label = held.length ? `${name(node)} (${held.join(', ')})` : name(node);
        const place = column(node.column);
        return { key: node.key, pinnable: node.kind !== 'rest', cells: [place, label, ...numbers(node.value)], csv: [m('rowItem'), place, label, '', '', '', ...raw(node.value)] };
      }),
      flows: [...graph.links].map(link => ({ link, at: nodes.get(link.source)?.column ?? 0 })).sort((a, b) => a.at - b.at || b.link.value - a.link.value).map(({ link, at }) => {
        const place = column(at);
        const ends = [nameOf(link.source), nameOf(link.target)];
        return { key: link.key, pinnable: true, cells: [place, ...ends, ...numbers(link.value)], csv: [m('rowFlow'), place, '', ...ends, '', ...raw(link.value)] };
      }),
    };
  }

  return {
    m, amount, share, base, visits, name, item, part, column, describe, rows, whole: (node: SankeyNode) => graph.wholes.get(nodeRef(node.column, node.item)),
    csvHeaders: [m('columnRow'), m('columnStep'), m('columnItem'), m('leaving'), m('arriving'), m('columnPath'), unit, `${m('columnShare')} (%)`],
  };
}
export type SankeyText = ReturnType<typeof sankeyText>;
