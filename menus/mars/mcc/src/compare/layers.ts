import type { TimelineChunk, TimelineProps } from '@ap/components';
import type { MccSummary } from '../summary';
import type { motionPalette } from '../timelineLayers';
import { alignCompareRows } from './lanes';
import { placeKey, type ComparePlace, type CompareRow } from './rows';
import type { CompareCellValue, CompareValueMode, summarizeCompare } from './values';

export type CompareBarRef = { visitId: string; barId: string };

export const compareTimelineId = ({ visitId, barId }: CompareBarRef) => JSON.stringify([visitId, barId]);
export const compareTimelineRowId = (visitId: string) => `visit:${visitId}`;

// Only IDs produced by compareTimelineId are passed back by Timeline.
export function readCompareTimelineId(id: string): CompareBarRef {
  const [visitId, barId] = JSON.parse(id) as [string, string];
  return { visitId, barId };
}

export type CompareLayerRow = {
  id: string;
  label: string;
  group?: string;
  row?: CompareRow;
  missing?: boolean;
  gaps?: readonly { from: number; to: number }[];
};

type Options = {
  revision: string;
  align: boolean;
  groups: NonNullable<TimelineProps['rows']['groups']>;
  palette: ReturnType<typeof motionPalette>;
  kinds: MccSummary['kinds'];
  other: string;
  modules?: MccSummary['modules'];
};

type Placed = { id: string; row: number; start: number; end: number; motion: string; place: ComparePlace | null };
type Summary = ReturnType<typeof summarizeCompare>;
type ColumnLabels = {
  value: (value: CompareCellValue) => string;
  seconds: (ms: number) => string;
  loading: string;
  missing: string;
  entryUnknown: string;
  otherOrder: string;
};

export function buildCompareLayers(rows: readonly CompareLayerRow[], options: Options) {
  const aligned = options.align ? alignCompareRows(rows.flatMap(({ row }) => row ? [row] : [])) : null;
  const laneRows = new Map(aligned?.rows.map(row => [row.visitId, new Map(row.bars.map(bar => [bar.barId, bar]))]));
  const outOfOrder = new Set(aligned?.outOfOrderVisitIds);
  let omitted = 0;
  let from = 0;
  let end = 0;
  const placed: Placed[] = [];
  type Stretch = { from: number; to: number; text: string };
  const rowStretches = new Map<string, Stretch[]>();
  const moduleNames = options.modules && new Map(options.modules.map(({ id, name }) => [id, name]));
  const gaps: NonNullable<TimelineProps['data']['gaps']>[number][] = [];
  for (const [index, { id: visitId, row, gaps: rowGaps }] of rows.entries()) {
    if (!row) continue;
    const positions = laneRows.get(visitId);
    const stretches = moduleNames && new Map<string, Stretch>();
    if (!options.align) {
      end = Math.max(end, row.elapsedMs);
      const origin = row.originMs;
      if (origin !== null) for (const gap of rowGaps ?? []) {
        gaps.push({ from: gap.from - origin, to: gap.to - origin, rowIds: [compareTimelineRowId(visitId)] });
      }
    }
    for (const bar of row.bars) {
      const lane = positions?.get(bar.id);
      if (options.align && !lane) {
        omitted++;
        continue;
      }
      const start = lane?.startMs ?? bar.elapsedStartMs;
      const finish = lane?.endMs ?? bar.elapsedEndMs;
      from = Math.min(from, start);
      end = Math.max(end, finish);
      placed.push({ id: compareTimelineId({ visitId, barId: bar.id }), row: index, start, end: finish,
        motion: bar.motion, place: bar.place });
      const module = stretches && moduleNames?.get(bar.moduleId);
      if (stretches && module && bar.place) {
        const key = JSON.stringify([bar.place.moduleType, bar.place.visit]);
        const span = stretches.get(key);
        if (span) {
          span.from = Math.min(span.from, start);
          span.to = Math.max(span.to, finish);
        } else {
          stretches.set(key, { from: start, to: finish, text: module });
        }
      }
    }
    if (stretches?.size) rowStretches.set(compareTimelineRowId(visitId), [...stretches.values()].sort((a, b) => a.from - b.from));
  }
  const to = Math.max(from + 1_000, end + 1);
  for (const row of rows) {
    if (row.missing) gaps.push({ from, to, rowIds: [compareTimelineRowId(row.id)] });
  }

  placed.sort((a, b) => a.start - b.start);
  const key = 'compare';
  const chunk: TimelineChunk = {
    key, from, to, carried: 0,
    start: Float64Array.from(placed, bar => bar.start),
    end: Float64Array.from(placed, bar => bar.end),
    barId: index => {
      const bar = placed[index];
      if (!bar) throw new RangeError('Comparison bar index is out of range');
      return bar.id;
    },
  };
  const palette = [...options.palette.palette];
  const color = new Map(options.kinds.flatMap((kind, i) => kind ? [[kind.motion, options.palette.colors[i] ?? 0] as const] : []));
  let remainder = palette.findIndex(entry => entry.colorToken === 'chart-remainder');
  if (placed.some(bar => !color.has(bar.motion))) {
    if (remainder < 0) {
      remainder = palette.length;
      palette.push({ label: options.other, colorToken: 'chart-remainder', emphasis: false });
    } else {
      palette[remainder] = { label: options.other, colorToken: 'chart-remainder', emphasis: false };
    }
  }
  const keys = new Map(placed.flatMap(bar => bar.place ? [[bar.id, placeKey(bar.place)] as const] : []));
  const timeline = {
    data: { revision: JSON.stringify([options.revision, options.align]), domain: [from, to], chunks: [chunk], gaps },
    rows: { rows: rows.map(({ id, label, group }) => ({ id: compareTimelineRowId(id), label, group })), groups: options.groups,
      placements: new Map([[key, { row: Uint32Array.from(placed, bar => bar.row) }]]) },
    paint: { palette, colorOf: new Map([[key, Uint8Array.from(placed, bar => color.get(bar.motion) ?? remainder)]]) },
    rowKey: (id: string) => keys.get(id),
  } satisfies Pick<TimelineProps, 'data' | 'rows' | 'paint' | 'rowKey'>;
  return { ...timeline, rowStretches, omitted, outOfOrder, lanes: aligned?.lanes ?? [] };
}

export function compareValueColumn(
  rows: readonly CompareLayerRow[], comparison: Summary | null, outOfOrder: ReadonlySet<string>, labels: ColumnLabels,
) {
  const max = comparison ? [...comparison.values.values()].reduce((largest, value) =>
    value.kind === 'value' ? Math.max(largest, value.ms) : largest, 0) : 0;
  const of = new Map<string, { text: string; share?: number; mark?: 'none' | 'unknown' }>();
  for (const row of rows) {
    const value = comparison?.values.get(row.id);
    const status = row.missing ? labels.missing : !row.row ? labels.loading : !row.row.originIsEntry ? labels.entryUnknown : undefined;
    const text = [value && labels.value(value), status, outOfOrder.has(row.id) && labels.otherOrder].filter(Boolean).join(' · ');
    if (!text) continue;
    of.set(compareTimelineRowId(row.id), {
      text,
      ...(value?.kind === 'value' ? { share: max ? value.ms / max : 0 }
        : { mark: value?.kind ?? (row.missing ? 'unknown' : undefined) }),
    });
  }
  for (const group of comparison?.lotMedians ?? []) {
    if (group.medianMs !== null) of.set(`group:${group.lotId}`, {
      text: labels.seconds(group.medianMs), share: max ? group.medianMs / max : 0,
    });
  }
  return { of, max };
}

export function compareOverlays(
  rows: readonly CompareLayerRow[], place: ComparePlace | null, mode: CompareValueMode,
  summary: Summary | null, minMax: boolean, align: boolean,
): NonNullable<TimelineProps['overlays']> {
  if (!place || !summary) return [];
  const matched: string[] = [], least: string[] = [], most: string[] = [];
  const min = new Set(minMax ? summary.minVisitIds : []);
  const max = new Set(minMax ? summary.maxVisitIds : []);
  const key = placeKey(place);
  for (const { id, row } of rows) {
    if (!row) continue;
    const target = min.has(id) ? least : max.has(id) ? most : matched;
    for (const bar of row.bars) {
      if (align && !bar.place) continue;
      if (mode === 'same-place' ? bar.place && placeKey(bar.place) === key : bar.motion === place.motion) {
        target.push(compareTimelineId({ visitId: id, barId: bar.id }));
      }
    }
  }
  // Canvas resolves these theme tokens by name.
  /* eslint-disable shadcn/no-raw-colors -- Timeline receives canvas theme token names, not CSS color literals. */
  const overlays: NonNullable<TimelineProps['overlays']> = [
    { kind: 'segments', id: 'match', segmentIds: matched, style: 'outline', colorToken: 'accent-primary' },
    { kind: 'segments', id: 'largest', segmentIds: most, style: 'outline', colorToken: 'accent-danger' },
    { kind: 'segments', id: 'smallest', segmentIds: least, style: 'outline', colorToken: 'accent-primary', dash: true },
  ];
  /* eslint-enable shadcn/no-raw-colors */
  return overlays.filter(overlay => overlay.kind === 'segments' && overlay.segmentIds.length);
}
