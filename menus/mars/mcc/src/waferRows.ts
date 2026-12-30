import { placeTimelineBars, type DecodedTimelineChunk, type TimelineChunk, type TimelinePlacement, type TimelineRowBasis } from '@ap/components';
import { formatDateTime, formatNumber, type ColumnarRows } from '@ap/contracts';
import { formatText } from '@ap/kernel';
import type { MccWaferVisitRow } from './endpoints';
import { MCC_MESSAGES } from './messages';
import { decodeMccWaferLinks, MCC_LINK_STATE, type MccLinkBars, type MccWaferLinks, type MccWaferVisits } from './waferLinks';

type Language = 'ko' | 'en';
const entryOrder = { outside: 0, known: 1, unknown: 2 };
export const waferRowId = (visitId: string) => JSON.stringify(['wafer', visitId]);

const pair = ({ waferName, lotId }: MccWaferVisitRow) =>
  waferName !== null && lotId !== null ? JSON.stringify([waferName, lotId]) : null;

function atIndex<T>(column: ArrayLike<T>, index: number): T {
  const value = column[index];
  if (value === undefined) throw new RangeError('Wafer column index is out of range');
  return value;
}

export function buildWaferRows(answer: MccWaferVisits, lang: Language) {
  const { visits } = answer;
  const counts = new Map<string, number>();
  for (const visit of visits) {
    const key = pair(visit);
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ordered = visits.map((visit, index) => ({ visit, index })).sort((a, b) =>
    entryOrder[a.visit.enteredState] - entryOrder[b.visit.enteredState] ||
    (a.visit.enteredAt ?? 0) - (b.visit.enteredAt ?? 0) || a.index - b.index);
  const rowOf = new Uint32Array(visits.length + 2);
  const rows = ordered.map(({ visit, index }, row) => {
    rowOf[index] = row;
    const key = pair(visit);
    const name = visit.waferName ?? MCC_MESSAGES.waferNameUnknown[lang];
    const lot = visit.lotId ?? MCC_MESSAGES.waferLotUnknown[lang];
    let label = `${name} · ${lot}`;
    if (key !== null && (counts.get(key) ?? 0) > 1) {
      const entry = visit.enteredAt === null ? MCC_MESSAGES.waferEntryUnknown[lang] : formatDateTime(new Date(visit.enteredAt)).replace('T', ' ');
      label += ` · ${entry}`;
    }
    return { id: waferRowId(visit.visitId), label };
  });
  rowOf[visits.length] = rows.length;
  rowOf[visits.length + 1] = rows.length + 1;
  rows.push({ id: 'wafer-none', label: MCC_MESSAGES.waferNone[lang] }, { id: 'wafer-unknown', label: MCC_MESSAGES.waferUnknownRow[lang] });
  const basis: TimelineRowBasis = { by: 'member', rowOf, rowCount: rows.length };
  return { rows, basis, visits: answer, ordered };
}

export type WaferRows = ReturnType<typeof buildWaferRows>;
type LinksPart = { status: 'ready'; data: ColumnarRows } | { status: 'failed' | 'loading' };
export type WaferLinkState =
  | { status: 'loading' | 'visits-failed' | 'links-failed' | 'missing-visit' | 'denied' }
  | { status: 'ready'; links: MccWaferLinks };

export function readWaferLinks(bars: MccLinkBars, visits: MccWaferVisits, part: LinksPart | undefined): WaferLinkState {
  if (!part || part.status === 'loading') return { status: 'loading' };
  if (part.status !== 'ready') return { status: 'links-failed' };
  try {
    const answer = decodeMccWaferLinks(part.data, bars, visits);
    return answer.kind === 'links' ? { status: 'ready', links: answer.links } : { status: 'missing-visit' };
  } catch {
    return { status: 'links-failed' };
  }
}

export type WaferChunk = Exclude<WaferLinkState, { status: 'ready' }> |
  { status: 'ready'; links: MccWaferLinks; placement: TimelinePlacement };

export function readWaferChunk(bars: DecodedTimelineChunk, rows: WaferRows | null, part: LinksPart | undefined,
  unavailable: 'denied' | 'visits-failed' | 'loading' = 'loading'): WaferChunk {
  if (!rows) return { status: unavailable };
  const result = readWaferLinks(bars.chunk, rows.visits, part);
  if (result.status !== 'ready') return result;
  const { links } = result;
  const { barCount, state, visitOffset, visitOf } = links;
  const at = new Uint32Array(barCount + 1);
  let size = 0;
  for (let i = 0; i < barCount; i++) {
    size += state[i] === MCC_LINK_STATE.wafer ? atIndex(visitOffset, i + 1) - atIndex(visitOffset, i) : 1;
    at[i + 1] = size;
  }
  const id = new Uint32Array(size);
  for (let i = 0; i < barCount; i++) {
    if (state[i] === MCC_LINK_STATE.wafer) id.set(visitOf.subarray(visitOffset[i], visitOffset[i + 1]), atIndex(at, i));
    else id[atIndex(at, i)] = rows.visits.visits.length + (state[i] === MCC_LINK_STATE.none ? 0 : 1);
  }
  const { placement } = placeTimelineBars({ ...bars.columns, members: { at, id } }, rows.basis);
  return { status: 'ready', links, placement };
}

export function firstWaferInSight(
  { rows, ordered }: WaferRows,
  chunks: Iterable<{ chunk: TimelineChunk; placement: TimelinePlacement }>,
  [from, to]: readonly [number, number],
) {
  const stay = ordered.findIndex(({ visit }) =>
    visit.enteredState !== 'unknown' && visit.leftState !== 'unknown' &&
    (visit.enteredAt === null || visit.enteredAt < to) && (visit.leftAt === null || visit.leftAt >= from));
  let first = stay < 0 ? ordered.length : stay;
  for (const { chunk, placement } of chunks) {
    if (first === 0) break;
    if (chunk.from >= to || chunk.to <= from || !('bar' in placement)) continue;
    for (let i = 0; i < placement.row.length; i++) {
      const row = atIndex(placement.row, i);
      const bar = atIndex(placement.bar, i);
      if (row < first && atIndex(chunk.start, bar) < to && atIndex(chunk.end, bar) >= from) first = row;
    }
  }
  return first < ordered.length ? atIndex(rows, first).id : null;
}

export function waferWords(result: WaferLinkState, index: number, visits: MccWaferVisits | null, lang: Language): string {
  if (result.status === 'denied') return MCC_MESSAGES.waferDenied[lang];
  if (result.status === 'loading') return MCC_MESSAGES.waferLoading[lang];
  if (result.status !== 'ready' || !visits) return MCC_MESSAGES.waferLinksFailed[lang];
  const { links } = result;
  if (links.state[index] === MCC_LINK_STATE.none) return MCC_MESSAGES.waferNone[lang];
  if (links.state[index] === MCC_LINK_STATE.unknown) return MCC_MESSAGES.waferLinkUnknown[lang];
  const start = atIndex(links.visitOffset, index), end = atIndex(links.visitOffset, index + 1);
  const names = new Set<string | null>();
  const lots = new Set<string>();
  for (let i = start; i < end; i++) {
    const visit = atIndex(visits.visits, atIndex(links.visitOf, i));
    if (end - start <= 3) names.add(visit.waferName);
    lots.add(visit.lotId === null ? MCC_MESSAGES.waferLotUnknown[lang] : `Lot ${visit.lotId}`);
  }
  if (end - start > 3) return [
    formatText(MCC_MESSAGES.waferCount, lang, { count: formatNumber(end - start, lang) }), ...lots,
  ].join(' · ');
  const known = [...names].filter(name => name !== null);
  const label = known.length ? [formatText(MCC_MESSAGES.waferNames, lang, { names: known.join(', ') })] : [];
  if (names.has(null)) label.push(MCC_MESSAGES.waferNameUnknown[lang]);
  return [...label, ...lots].join(' · ');
}
