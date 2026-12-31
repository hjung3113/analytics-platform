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
type LinksPart = { data: ColumnarRows };
export type WaferLinkState =
  | { status: 'loading' | 'visits-failed' | 'links-failed' | 'missing-visit' | 'denied' }
  | { status: 'ready'; links: MccWaferLinks };

/** What a link answer says about the bars of its window. Without a visit list, a sound link answer is still `loading`: it waits for the list. */
export function readWaferLinks(
  bars: MccLinkBars,
  visits: MccWaferVisits | null,
  part: LinksPart,
): WaferLinkState {
  try {
    const answer = decodeMccWaferLinks(part.data, bars, visits);
    if (answer.kind === 'unjoined') return { status: 'loading' };
    return answer.kind === 'links' ? { status: 'ready', links: answer.links } : { status: 'missing-visit' };
  } catch {
    return { status: 'links-failed' };
  }
}

export type WaferChunk = Exclude<WaferLinkState, { status: 'ready' }> |
  { status: 'ready'; links: MccWaferLinks; placement: TimelinePlacement };

export function readWaferChunk(bars: DecodedTimelineChunk, rows: WaferRows, part: LinksPart): WaferChunk {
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

const STATE_BY_STATUS: Record<Exclude<WaferLinkState['status'], 'ready'>, WaferLinkState> = {
  loading: { status: 'loading' },
  'visits-failed': { status: 'visits-failed' },
  'links-failed': { status: 'links-failed' },
  'missing-visit': { status: 'missing-visit' },
  denied: { status: 'denied' },
};

/**
 * The state of one window for every surface, by one order: changed data, refusal, a link failure, a visit failure, then what is still read.
 * One failure is enough to know that the names cannot be shown, so a read still on its way never hides it.
 */
export function waferChunkState({ changed, denied, visits, links }: {
  changed: boolean;
  denied: boolean;
  visits: 'ready' | 'visits-failed' | 'loading';
  /** The link window: failed, still read, or a reader of its answer. */
  links: 'failed' | 'loading' | (() => WaferChunk | WaferLinkState);
}): WaferChunk | WaferLinkState {
  if (changed) return STATE_BY_STATUS['links-failed'];
  if (denied) return STATE_BY_STATUS.denied;
  if (links === 'failed') return STATE_BY_STATUS['links-failed'];
  const read = links === 'loading' ? STATE_BY_STATUS.loading : links();
  return visits !== 'ready' && read.status !== 'links-failed' ? STATE_BY_STATUS[visits] : read;
}

export type PicturedWaferChunk = { chunk: TimelineChunk; placement: TimelinePlacement };
type Interval = readonly [number, number];

function* rowsWithBars({ chunk, placement }: PicturedWaferChunk, [from, to]: Interval) {
  if (!('bar' in placement)) return;
  for (let i = 0; i < placement.row.length; i++) {
    const bar = atIndex(placement.bar, i), start = atIndex(chunk.start, bar);
    if (start <= to && atIndex(chunk.end, bar) >= from) yield { row: atIndex(placement.row, i), start };
  }
}

function firstWaferStay({ ordered }: WaferRows, [from, to]: Interval) {
  return ordered.findIndex(({ visit }) =>
    visit.enteredState !== 'unknown' && visit.leftState !== 'unknown' &&
    (visit.enteredAt === null || visit.enteredAt < to) && (visit.leftAt === null || visit.leftAt >= from));
}

export function firstWaferInSight(model: WaferRows, chunks: Iterable<PicturedWaferChunk>, time: Interval) {
  const { rows, ordered } = model;
  const stay = firstWaferStay(model, time);
  let first = stay < 0 ? ordered.length : stay;
  for (const part of chunks) {
    if (first === 0) break;
    if (part.chunk.from >= time[1] || part.chunk.to <= time[0]) continue;
    for (const { row, start } of rowsWithBars(part, time)) if (start < time[1]) {
      first = Math.min(first, row);
      if (first === 0) break;
    }
  }
  return first < ordered.length ? atIndex(rows, first).id : null;
}

export function waferAway(
  { rows, ordered }: WaferRows, chunks: readonly TimelineChunk[], placements: ReadonlyMap<string, TimelinePlacement>,
  time: Interval, shownRows: readonly string[],
): { kind: 'empty' } | { kind: 'above' | 'below' | 'none' | 'unknown'; rowId: string } {
  let first = rows.length;
  for (const chunk of chunks) {
    if (first === 0 || chunk.from > time[1]) break;
    if (chunk.to < time[0]) continue;
    const placement = placements.get(chunk.key);
    if (placement) for (const { row } of rowsWithBars({ chunk, placement }, time)) {
      first = Math.min(first, row);
      if (first === 0) break;
    }
  }
  if (first === rows.length) return { kind: 'empty' };
  const rowId = atIndex(rows, first).id;
  if (first >= ordered.length) return { kind: rowId === 'wafer-none' ? 'none' : 'unknown', rowId };
  const top = rows.findIndex(({ id }) => id === shownRows[0]);
  return { kind: first <= top ? 'above' : 'below', rowId };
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
