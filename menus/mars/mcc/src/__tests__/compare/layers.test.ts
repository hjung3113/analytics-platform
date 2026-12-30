import { expect, it } from 'vitest';
import { buildCompareRow } from '../../compare/rows';
import { summarizeCompare } from '../../compare/values';
import { buildCompareLayers, compareOverlays, compareTimelineId, compareValueColumn, readCompareTimelineId, withRouteGroups } from '../../compare/layers';

const bar = { id: 'shared', start: 12_000, end: 12_200, moduleId: 'pm', motion: 'Purge', fromId: null, toId: null };
const row = (visitId: string, enteredAt: number) => buildCompareRow({
  visitId, lotId: 'same name', enteredAt, enteredState: 'known', leftAt: 13_000, leftState: 'known',
  bars: [bar], holes: [],
}, [], { pm: 'PM' });

it('groups whole routes by stay types and puts all open routes last', () => {
  const known = row('known', 12_100);
  const noEntry = buildCompareRow({ ...known.input, visitId: 'no-entry', enteredAt: null, enteredState: 'unknown' }, [], { pm: 'PM' });
  const other = buildCompareRow({ ...known.input, visitId: 'other', bars: [{ ...bar, moduleId: 'cl' }] }, [], { cl: 'CL' });
  const open = { ...known, whole: false };
  const decorated = withRouteGroups([
    { label: 'Open PM', id: 'open-pm', row: open },
    { label: 'Known CL', id: 'other', row: other },
    { label: 'No entry', id: 'no-entry', row: noEntry },
    { label: 'Known PM', id: 'known', row: known },
    { label: 'Open CL', id: 'open-cl', row: { ...other, whole: false } },
  ], (types, count) => `${types?.join(',') ?? 'Unknown'} ${count}`);
  expect(decorated.map(row => row.spacer ? 'spacer' : [row.id, row.gutterLabel])).toEqual([
    ['known', 'PM 2'], ['no-entry', undefined], 'spacer', ['other', 'CL 1'],
    'spacer', ['open-cl', 'Unknown 2'], ['open-pm', undefined],
  ]);
});

it('places shared bars at each wafer’s elapsed time with independently reversible IDs', () => {
  const layers = buildCompareLayers([
    { id: 'a', label: 'A', row: row('a', 12_100) },
    { id: 'b', label: 'B', row: row('b', 10_000) },
  ], { revision: '1', align: false, groups: [], palette: { palette: [], colors: new Uint8Array() }, kinds: [], other: 'Other Motion' });
  const chunk = layers.data.chunks[0]!;
  expect([...chunk.start]).toEqual([-100, 2000]);
  expect(layers.data.domain).toEqual([-100, 3001]);
  expect(chunk.barId(0)).toBe(compareTimelineId({ visitId: 'a', barId: 'shared' }));
  expect(readCompareTimelineId(chunk.barId(1))).toEqual({ visitId: 'b', barId: 'shared' });
  expect(layers.paint.palette.map(item => item.label)).toEqual(['Other Motion']);
});

it('uses one coordinate for the same aligned place and hatches a missing visit', () => {
  const layers = buildCompareLayers([
    { id: 'a', label: 'A', row: row('a', 12_100) },
    { id: 'b', label: 'B', row: row('b', 10_000) },
    { id: 'missing', label: 'Missing', missing: true },
  ], { revision: '1', align: true, groups: [], palette: { palette: [], colors: new Uint8Array() }, kinds: [], other: 'Other Motion' });
  expect([...layers.data.chunks[0]!.start]).toEqual([0, 0]);
  expect(layers.data.revision).toBe('1');
  expect(layers.data.gaps).toEqual([{ from: 0, to: 1000, rowIds: ['visit:missing'] }]);
});

it.each([false, true])('projects physical Module names to the row’s displayed time (aligned=%s)', align => {
  const layers = buildCompareLayers([
    { id: 'a', label: 'A', row: row('a', 10_000) },
    { id: 'missing', label: 'Missing', missing: true },
  ], {
    revision: '1', align, groups: [], palette: { palette: [], colors: new Uint8Array() },
    kinds: [], other: 'Other Motion', modules: [{ id: 'pm', name: 'PM1', type: 'PM' }],
  });
  expect([...layers.rowStretches]).toEqual([
    ['visit:a', [{ from: align ? 0 : 2_000, to: align ? 200 : 2_200, text: 'PM1' }]],
  ]);
});

it('outlines all and only the selected Motion places, with tied extremes marked together', () => {
  const compared = [100, 400, 400, 300].map((duration, i) => {
    const input = row(String(i), 10_000).input;
    return buildCompareRow({ ...input, bars: [
      { ...bar, end: bar.start + duration },
      { ...bar, id: 'another-occurrence', start: 12_450, end: 12_500 },
      { ...bar, id: 'other-motion', motion: 'Process', start: 12_700, end: 12_900 },
    ] }, [], { pm: 'PM' });
  });
  const rows = compared.map(row => ({ id: row.input.visitId, label: row.input.visitId, row }));
  const place = compared[0]!.bars[0]!.place!;
  const stats = summarizeCompare(compared, place, 'same-place', row => Number(row.input.visitId) < 2 ? 'pass-a' : 'pass-b');
  expect(stats.lotMedians.map(lot => lot.medianMs)).toEqual([250, 350]);
  const values = compareValueColumn(rows, stats, new Set(), {
    value: cell => cell.kind === 'value' ? String(cell.ms) : cell.kind, median: String,
    loading: 'Loading', missing: 'Unreadable', entryUnknown: 'Entry unknown', entryUnknownShort: 'Time unknown', otherOrder: 'Out of order',
  });
  expect(values.max).toBe(400);
  expect(values.of.get('visit:0')?.share).toBe(0.25);
  expect(values.of.get('group:pass-a')).toEqual({ text: '250', shortText: '250' });
  expect(values.of.get('group:pass-b')).toEqual({ text: '350', shortText: '350' });
  expect(compareOverlays(rows, place, 'same-place', stats, true, false)).toMatchObject([
    { id: 'match', segmentIds: ['["3","shared"]'], style: 'outline' },
    { id: 'largest', segmentIds: ['["1","shared"]', '["2","shared"]'], style: 'outline' },
    { id: 'smallest', segmentIds: ['["0","shared"]'], style: 'outline', dash: true },
  ]);
  expect(compareOverlays(rows, place, 'same-place', stats, false, false)).toMatchObject([
    { id: 'match', segmentIds: ['["0","shared"]', '["1","shared"]', '["2","shared"]', '["3","shared"]'] },
  ]);
});
