import { describe, expect, it } from 'vitest';
import { packColumnarRows, type ColumnarRows } from '@ap/contracts';
import type { TimelineChunk } from '@ap/components';
import {
  MCC_VISIT_MOTIONS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  type MccVisitMotionRow, type MccWaferLinkRow, type MccWaferVisitRow,
} from '../endpoints';
import {
  decodeMccVisitMotions, decodeMccWaferLinks, MCC_LINK_STATE, MCC_VISIT_MOTION_TYPE, mccModuleStays, readMccWaferVisits,
  type MccStayBar, type MccVisitMotions, type MccWaferLinks, type MccWaferVisits,
} from '../waferLinks';

const at = (text: string) => Date.parse(`${text}Z`);
const DAY_FROM = at('2026-09-25T09:00:00');
const { none: NONE, unknown: UNKNOWN, wafer: WAFER } = MCC_LINK_STATE;

function visit(over: Partial<MccWaferVisitRow> = {}): MccWaferVisitRow {
  return { visitId: 'v1', waferName: 'WF01', lotId: 'LOT01', enteredAt: DAY_FROM, enteredState: 'known', leftAt: DAY_FROM + 60_000, leftState: 'known', ...over };
}
const visitsPacked = (rows: readonly MccWaferVisitRow[]) => packColumnarRows(rows, { dictionary: MCC_WAFER_VISITS_DICTIONARY })!;
const linksPacked = (rows: readonly MccWaferLinkRow[]) => packColumnarRows(rows, { dictionary: MCC_WAFER_LINKS_DICTIONARY })!;
const barsOf = (ids: readonly string[]): Pick<TimelineChunk, 'barId' | 'start'> => ({ barId: index => ids[index] ?? '', start: new Float64Array(ids.length) });
/** Visit ids of bar `index`, read through `visits.indexOf` as a screen does. */
function visitsOf(links: MccWaferLinks, index: number, visits: MccWaferVisits): string[] {
  return Array.from(links.visitOf.subarray(links.visitOffset[index]!, links.visitOffset[index + 1]!), i => visits.visits[i]!.visitId);
}
function refusal(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a refusal');
}

describe('readMccWaferVisits', () => {
  it('keeps a recorded time, with or without a Lot or a name, and leaves outside and unknown without one', () => {
    const visits = readMccWaferVisits(visitsPacked([
      visit({ visitId: 'v-known', enteredAt: DAY_FROM - 3_600_000, leftAt: DAY_FROM }),
      visit({ visitId: 'v-outside', enteredState: 'outside', enteredAt: null, leftState: 'outside', leftAt: null }),
      visit({ visitId: 'v-unknown', enteredState: 'unknown', enteredAt: null, leftState: 'known', leftAt: DAY_FROM + 9_000 }),
      visit({ visitId: 'v-unnamed', waferName: null }),
      visit({ visitId: 'v-no-lot', lotId: null, leftState: 'unknown', leftAt: null }),
    ]));
    expect(visits.visits).toHaveLength(5);
    expect(visits.visits[0]).toEqual({ visitId: 'v-known', waferName: 'WF01', lotId: 'LOT01', enteredAt: DAY_FROM - 3_600_000, enteredState: 'known', leftAt: DAY_FROM, leftState: 'known' });
    expect(visits.visits[1]).toEqual({ visitId: 'v-outside', waferName: 'WF01', lotId: 'LOT01', enteredAt: null, enteredState: 'outside', leftAt: null, leftState: 'outside' });
    expect(visits.visits[2]).toEqual({ visitId: 'v-unknown', waferName: 'WF01', lotId: 'LOT01', enteredAt: null, enteredState: 'unknown', leftAt: DAY_FROM + 9_000, leftState: 'known' });
    expect(visits.visits[3]?.waferName).toBeNull();
    expect(visits.visits[4]).toEqual({ visitId: 'v-no-lot', waferName: 'WF01', lotId: null, enteredAt: DAY_FROM, enteredState: 'known', leftAt: null, leftState: 'unknown' });
    expect([...visits.indexOf.keys()]).toEqual(['v-known', 'v-outside', 'v-unknown', 'v-unnamed', 'v-no-lot']);
  });

  it('reads an empty answer as no visits', () => {
    const visits = readMccWaferVisits({ count: 0, columns: {} });
    expect(visits.visits).toEqual([]);
    expect(visits.indexOf.size).toBe(0);
  });

  it.each<{ label: string; rows: () => unknown; pattern: RegExp; secret?: string }>([
    { label: 'a visit listed twice', rows: () => visitsPacked([visit({ visitId: 'SECRET_DUP' }), visit({ visitId: 'SECRET_DUP' })]), pattern: /duplicate/i, secret: 'SECRET_DUP' },
    { label: 'a known entry without a time', rows: () => visitsPacked([visit({ enteredState: 'known', enteredAt: null })]), pattern: /entered/i },
    { label: 'an outside entry with a time', rows: () => visitsPacked([visit({ enteredState: 'outside', enteredAt: DAY_FROM })]), pattern: /entered/i },
    { label: 'an unknown entry with a time', rows: () => visitsPacked([visit({ enteredState: 'unknown', enteredAt: DAY_FROM })]), pattern: /entered/i },
    { label: 'a known exit without a time', rows: () => visitsPacked([visit({ leftState: 'known', leftAt: null })]), pattern: /left/i },
    { label: 'an outside exit with a time', rows: () => visitsPacked([visit({ leftState: 'outside', leftAt: DAY_FROM })]), pattern: /left/i },
    { label: 'an unknown exit with a time', rows: () => visitsPacked([visit({ leftState: 'unknown', leftAt: DAY_FROM })]), pattern: /left/i },
    { label: 'an exit before the entry', rows: () => visitsPacked([visit({ enteredAt: DAY_FROM + 5_000, leftAt: DAY_FROM })]), pattern: /before|order|entered|left/i },
    { label: 'a fractional time', rows: () => visitsPacked([visit({ enteredAt: DAY_FROM + 0.5 })]), pattern: /whole|integer/i },
    { label: 'a blank visit id', rows: () => visitsPacked([visit({ visitId: '   ' })]), pattern: /visit id/i },
    { label: 'a wafer name that is not text', rows: () => visitsPacked([visit({ waferName: 42 as never })]), pattern: /wafer name/i },
    { label: 'a blank wafer name', rows: () => visitsPacked([visit({ waferName: ' ' })]), pattern: /wafer name/i },
    { label: 'a Lot that is not text', rows: () => visitsPacked([visit({ lotId: 7 as never })]), pattern: /lot/i },
    { label: 'a blank Lot', rows: () => visitsPacked([visit({ lotId: ' ' })]), pattern: /lot/i },
    { label: 'an entry state outside the three', rows: () => visitsPacked([visit({ enteredState: 'SECRET_STATE' as never })]), pattern: /state/i, secret: 'SECRET_STATE' },
    { label: 'an exit state outside the three', rows: () => visitsPacked([visit({ leftState: 'SECRET_STATE' as never })]), pattern: /state/i, secret: 'SECRET_STATE' },
    { label: 'a missing column', rows: () => { const { leftAt: _leftAt, ...columns } = visitsPacked([visit()]).columns; return { count: 1, columns }; }, pattern: /column/i },
    { label: 'an unexpected column', rows: () => { const packed = visitsPacked([visit()]); return { count: 1, columns: { ...packed.columns, SECRET_EXTRA: ['x'] } }; }, pattern: /column/i, secret: 'SECRET_EXTRA' },
    { label: 'a column shorter than the count', rows: () => { const packed = visitsPacked([visit(), visit({ visitId: 'v2' })]); return { ...packed, columns: { ...packed.columns, waferName: ['WF01'] } }; }, pattern: /invalid columnar/i },
    { label: 'a columnar answer with no count', rows: () => ({ columns: {} }), pattern: /invalid columnar/i },
  ])('refuses $label without echoing values', ({ rows, pattern, secret }) => {
    const error = refusal(() => readMccWaferVisits(rows() as ColumnarRows));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(pattern);
    if (secret) expect(error.message).not.toContain(secret);
  });
});

describe('decodeMccWaferLinks', () => {
  const visits = readMccWaferVisits(visitsPacked([visit({ visitId: 'v1' }), visit({ visitId: 'v2' })]));
  const bars = barsOf(['b-none', 'b-two', 'b-unknown', 'b-one']);
  const chunk = (): MccWaferLinkRow[] => [
    { barId: 'b-none', state: 'none', visitId: null },
    { barId: 'b-one', state: 'wafer', visitId: 'v2' },
    { barId: 'b-two', state: 'wafer', visitId: 'v1' },
    { barId: 'b-two', state: 'wafer', visitId: 'v2' },
    { barId: 'b-unknown', state: 'unknown', visitId: null },
  ];
  const links = (): MccWaferLinks => {
    const result = decodeMccWaferLinks(linksPacked(chunk()), bars, visits);
    if (result.kind !== 'links') throw new Error('expected links');
    return result.links;
  };

  it('tells none, unknown and wafer apart, and a bar with two wafers is one bar', () => {
    const result = links();
    expect(result.barCount).toBe(4);
    expect([...result.state]).toEqual([NONE, WAFER, UNKNOWN, WAFER]);
    expect(visitsOf(result, 0, visits)).toEqual([]);
    expect(visitsOf(result, 1, visits)).toEqual(['v1', 'v2']);
    expect(visitsOf(result, 2, visits)).toEqual([]);
    expect(visitsOf(result, 3, visits)).toEqual(['v2']);
  });

  it('reads a chunk without bars as no links', () => {
    const result = decodeMccWaferLinks({ count: 0, columns: {} }, barsOf([]), visits);
    expect(result.kind).toBe('links');
    expect(result.kind === 'links' && result.links.barCount).toBe(0);
  });

  it('keeps a visit missing from the list apart from a malformed chunk', () => {
    const missing = decodeMccWaferLinks(linksPacked([
      { barId: 'b-none', state: 'none', visitId: null },
      { barId: 'b-one', state: 'wafer', visitId: 'v-not-listed' },
      { barId: 'b-two', state: 'wafer', visitId: 'v1' },
      { barId: 'b-unknown', state: 'unknown', visitId: null },
    ]), bars, visits);
    expect(missing).toEqual({ kind: 'missing_visit' });
    // The same chunk with a bar that is not in it is refused: a malformed chunk never becomes "visit missing".
    expect(() => decodeMccWaferLinks(linksPacked([
      { barId: 'b-one', state: 'wafer', visitId: 'v-not-listed' },
      { barId: 'b-none', state: 'none', visitId: null },
      { barId: 'SECRET_GHOST', state: 'none', visitId: null },
    ]), barsOf(['b-one', 'b-none']), visits)).toThrow(/bar.*chunk/i);
  });

  it('keeps not-read and could-not-read out of none and unknown: a chunk answer without rows for its bars is refused', () => {
    const error = refusal(() => decodeMccWaferLinks({ count: 0, columns: {} }, bars, visits));
    expect(error.message).toMatch(/without|row|no link/i);
  });

  it('gives a carried bar the same link in each chunk it is read in', () => {
    const first = decodeMccWaferLinks(linksPacked([
      { barId: 'b-carried', state: 'wafer', visitId: 'v1' },
      { barId: 'b-first', state: 'none', visitId: null },
    ]), barsOf(['b-carried', 'b-first']), visits);
    const second = decodeMccWaferLinks(linksPacked([
      { barId: 'b-carried', state: 'wafer', visitId: 'v1' },
      { barId: 'b-second', state: 'none', visitId: null },
    ]), barsOf(['b-second', 'b-carried']), visits);
    expect(first.kind).toBe('links');
    expect(second.kind).toBe('links');
    if (first.kind !== 'links' || second.kind !== 'links') return;
    expect(first.links.state[0]).toBe(WAFER);
    expect(second.links.state[1]).toBe(WAFER);
    expect(visitsOf(first.links, 0, visits)).toEqual(['v1']);
    expect(visitsOf(second.links, 1, visits)).toEqual(['v1']);
  });

  it.each<{ label: string; rows: () => unknown; bars?: readonly string[]; pattern: RegExp; secret?: string }>([
    { label: 'a bar that is not in the chunk', rows: () => linksPacked([...chunk(), { barId: 'SECRET_GHOST', state: 'none', visitId: null }]), pattern: /bar/i, secret: 'SECRET_GHOST' },
    { label: 'a bar of the chunk without a link row', rows: () => linksPacked(chunk().filter(row => row.barId !== 'b-two')), pattern: /no link|without|row/i },
    { label: 'two bars of the chunk without a link row', rows: () => linksPacked(chunk().filter(row => row.barId === 'b-one')), pattern: /no link|without|row/i },
    { label: 'none and wafer on one bar', rows: () => linksPacked([...chunk(), { barId: 'b-one', state: 'none', visitId: null }]), pattern: /state/i },
    { label: 'unknown and wafer on one bar', rows: () => linksPacked([...chunk(), { barId: 'b-two', state: 'unknown', visitId: null }]), pattern: /state/i },
    { label: 'a wafer row without a visit', rows: () => linksPacked([{ barId: 'b-one', state: 'wafer', visitId: null }]), pattern: /visit/i },
    { label: 'a wafer row with a blank visit', rows: () => linksPacked([{ barId: 'b-one', state: 'wafer', visitId: ' ' }]), pattern: /visit/i },
    { label: 'a none row with a visit', rows: () => linksPacked([{ barId: 'b-none', state: 'none', visitId: 'SECRET_VISIT' }]), pattern: /visit|state/i, secret: 'SECRET_VISIT' },
    { label: 'an unknown row with a visit', rows: () => linksPacked([{ barId: 'b-unknown', state: 'unknown', visitId: 'SECRET_VISIT' }]), pattern: /visit|state/i, secret: 'SECRET_VISIT' },
    { label: 'a state outside the three', rows: () => linksPacked([{ barId: 'b-one', state: 'SECRET_STATE' as never, visitId: null }]), pattern: /state/i, secret: 'SECRET_STATE' },
    { label: 'a blank bar id', rows: () => linksPacked([{ barId: ' ', state: 'none', visitId: null }]), pattern: /bar/i },
    { label: 'the same bar and visit twice', rows: () => linksPacked([...chunk(), { barId: 'b-one', state: 'wafer', visitId: 'SECRET_TWICE' }, { barId: 'b-one', state: 'wafer', visitId: 'SECRET_TWICE' }]), pattern: /duplicate|twice/i, secret: 'SECRET_TWICE' },
    { label: 'none twice on one bar', rows: () => linksPacked([{ barId: 'b-none', state: 'none', visitId: null }, { barId: 'b-none', state: 'none', visitId: null }]), pattern: /duplicate|twice/i },
    { label: 'a missing column', rows: () => { const { visitId: _visitId, ...columns } = linksPacked([{ barId: 'b-none', state: 'none', visitId: null }]).columns; return { count: 1, columns }; }, pattern: /column/i },
    { label: 'an unexpected column', rows: () => { const packed = linksPacked([{ barId: 'b-none', state: 'none', visitId: null }]); return { ...packed, columns: { ...packed.columns, SECRET_EXTRA: ['x'] } }; }, pattern: /column/i, secret: 'SECRET_EXTRA' },
    { label: 'a column longer than the count', rows: () => { const packed = linksPacked([{ barId: 'b-none', state: 'none', visitId: null }]); return { ...packed, columns: { ...packed.columns, barId: ['b-none', 'SECRET_EXTRA'] } }; }, pattern: /invalid columnar/i, secret: 'SECRET_EXTRA' },
  ])('refuses $label without echoing values', ({ rows, bars: ids = ['b-none', 'b-two', 'b-unknown', 'b-one'], pattern, secret }) => {
    const error = refusal(() => decodeMccWaferLinks(rows() as ColumnarRows, barsOf(ids), visits));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(pattern);
    if (secret) expect(error.message).not.toContain(secret);
  });
});

describe('mccModuleStays', () => {
  const second = (minute: number, seconds = 0) => Date.UTC(2026, 8, 25, 9, minute, seconds) - Date.UTC(2026, 8, 25, 9, 0, 0);
  const transfer = (id: string, start: number, end: number, fromId: string, toId: string): MccStayBar => ({ id, start, end, fromId, toId });
  const get = transfer('get', second(0), second(0, 10), 'LL1', 'PM1');
  const put = transfer('put', second(2), second(2, 10), 'PM1', 'LL1');
  const gap = { from: second(1), to: second(1, 30), moduleId: 'PM1' };

  it('makes one stay from the transfer that brought the wafer to the next that took it, in start and id order whatever the order received', () => {
    expect(mccModuleStays([put, get], [], [])).toEqual([
      { state: 'stay', moduleId: 'LL1', from: null, to: second(0), ms: null },
      { state: 'stay', moduleId: 'PM1', from: second(0, 10), to: second(2), ms: 110_000 },
      { state: 'stay', moduleId: 'LL1', from: second(2, 10), to: null, ms: null },
    ]);
  });

  it('starts a new stay when the wafer comes back to the same Module', () => {
    const get2 = transfer('get-2', second(3), second(3, 10), 'LL1', 'PM1');
    const put2 = transfer('put-2', second(5), second(5, 10), 'PM1', 'LL1');
    expect(mccModuleStays([get, put, get2, put2], [], []).map(stay => [stay.state, stay.moduleId, stay.from, stay.to, stay.ms])).toEqual([
      ['stay', 'LL1', null, second(0), null],
      ['stay', 'PM1', second(0, 10), second(2), 110_000],
      ['stay', 'LL1', second(2, 10), second(3), 50_000],
      ['stay', 'PM1', second(3, 10), second(5), 110_000],
      ['stay', 'LL1', second(5, 10), null, null],
    ]);
  });

  it('leaves the stretch between transfers that do not meet as unknown, without a Module or a length', () => {
    const other = transfer('other', second(2), second(2, 10), 'PM2', 'LL1');
    expect(mccModuleStays([get, other], [], [])).toEqual([
      { state: 'stay', moduleId: 'LL1', from: null, to: second(0), ms: null },
      { state: 'unknown', moduleId: null, from: second(0, 10), to: second(2), ms: null },
      { state: 'stay', moduleId: 'LL1', from: second(2, 10), to: null, ms: null },
    ]);
  });

  it('makes a stay unknown when a gap or missing row of that Module, or of all Modules, lies between the two transfers', () => {
    const stays = mccModuleStays([get, put], [gap, { from: second(0, 50), to: second(0, 55), moduleId: null }], []);
    expect(stays[1]).toEqual({ state: 'unknown', moduleId: 'PM1', from: second(0, 10), to: second(2), ms: null });
    // A gap of another Module, or one outside the stay, changes nothing.
    expect(mccModuleStays([get, put], [{ ...gap, moduleId: 'PM2' }, { ...gap, from: second(2, 5), to: second(2, 20) }], [])[1])
      .toEqual({ state: 'stay', moduleId: 'PM1', from: second(0, 10), to: second(2), ms: 110_000 });
  });

  it('makes a stay unknown when a transfer whose link is unknown passes through the Module between the two transfers', () => {
    const unknownOut = transfer('unknown-out', second(1), second(1, 8), 'PM1', 'LL1');
    const unknownIn = transfer('unknown-in', second(1, 20), second(1, 28), 'LL1', 'PM1');
    expect(mccModuleStays([get, put], [], [unknownOut])[1]).toEqual({ state: 'unknown', moduleId: 'PM1', from: second(0, 10), to: second(2), ms: null });
    expect(mccModuleStays([get, put], [], [unknownIn])[1]?.state).toBe('unknown');
    // A transfer through other Modules, or the visit's own transfers, changes nothing.
    expect(mccModuleStays([get, put], [], [transfer('elsewhere', second(1), second(1, 8), 'LL1', 'PM2'), get])[1])
      .toEqual({ state: 'stay', moduleId: 'PM1', from: second(0, 10), to: second(2), ms: 110_000 });
  });

  it('gives a stay cut by the period no length, and reads a carried transfer received twice once', () => {
    expect(mccModuleStays([get, get], [], [])).toEqual([
      { state: 'stay', moduleId: 'LL1', from: null, to: second(0), ms: null },
      { state: 'stay', moduleId: 'PM1', from: second(0, 10), to: null, ms: null },
    ]);
    expect(mccModuleStays([], [], [])).toEqual([]);
    expect(mccModuleStays([transfer('process', second(0, 20), second(1), 'null-as-never' as never, null as never)], [], [])).toEqual([]);
  });

  it('leaves overlapping transfers of the same visit as unknown without a negative length', () => {
    const overlap = transfer('overlap', second(0, 5), second(0, 15), 'PM1', 'LL1');
    expect(mccModuleStays([get, overlap], [], [])[1]).toEqual({ state: 'unknown', moduleId: null, from: second(0, 10), to: second(0, 5), ms: null });
  });
});

describe('decodeMccVisitMotions', () => {
  const motionsPacked = (rows: readonly MccVisitMotionRow[]) => packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY })!;
  const summaryModules = {
    modules: [
      { id: 'LL1', name: 'LL1', type: 'LL' },
      { id: 'VTM1', name: 'VTM1', type: 'VTM' },
      { id: 'PM1', name: 'PM1', type: 'PM' },
    ],
  };
  const motionRow = (over: Partial<MccVisitMotionRow> = {}): MccVisitMotionRow => ({
    visitId: 'v1',
    type: 'bar',
    id: 'b1',
    start: DAY_FROM,
    end: DAY_FROM + 10_000,
    moduleId: 'PM1',
    motion: 'Process',
    fromId: null,
    toId: null,
    ...over,
  });

  const barIdsOf = (decoded: MccVisitMotions, visitId: string): (string | null)[] => {
    const v = decoded.visitIndexOf.get(visitId)!;
    return Array.from(decoded.barRows.subarray(decoded.barOffset[v]!, decoded.barOffset[v + 1]!), row => decoded.id[row]!);
  };
  const notKnownTypesOf = (decoded: MccVisitMotions, visitId: string): number[] => {
    const v = decoded.visitIndexOf.get(visitId)!;
    return Array.from(decoded.notKnownRows.subarray(decoded.notKnownOffset[v]!, decoded.notKnownOffset[v + 1]!), row => decoded.type[row]!);
  };

  it('decodes per-visit bars and not-known intervals into typed columns without objects per bar', () => {
    const rows: MccVisitMotionRow[] = [
      // Shared Pumping bar on two visits, ordered by visitId
      motionRow({ visitId: 'v1', id: 'b-pump', start: DAY_FROM, end: DAY_FROM + 22_000, moduleId: 'LL1', motion: 'Pumping' }),
      motionRow({ visitId: 'v2', id: 'b-pump', start: DAY_FROM, end: DAY_FROM + 22_000, moduleId: 'LL1', motion: 'Pumping' }),
      // Transfer for v1
      motionRow({ visitId: 'v1', id: 'b-get', start: DAY_FROM + 25_000, end: DAY_FROM + 33_000, moduleId: 'VTM1', motion: 'Get', fromId: 'LL1', toId: 'PM1' }),
      // Gap (id: null) sorts before non-null id at same start
      motionRow({ visitId: 'v1', type: 'gap', id: null, start: DAY_FROM + 35_000, end: DAY_FROM + 40_000, moduleId: 'PM1', motion: null }),
      motionRow({ visitId: 'v1', type: 'unlinked', id: 'b-unlinked', start: DAY_FROM + 35_000, end: DAY_FROM + 38_000, moduleId: 'PM1', motion: 'Purge' }),
      // Whole-equipment unknown interval on v2
      motionRow({ visitId: 'v2', type: 'unknown', id: null, start: DAY_FROM + 50_000, end: DAY_FROM + 60_000, moduleId: null, motion: null }),
    ];
    const result = decodeMccVisitMotions(motionsPacked(rows), ['v2', 'v1'], summaryModules);
    expect(result.kind).toBe('motions');
    if (result.kind !== 'motions') return;
    const { motions } = result;
    expect(motions.rowCount).toBe(6);
    expect(motions.visitIds).toEqual(['v2', 'v1']);
    expect(barIdsOf(motions, 'v1')).toEqual(['b-pump', 'b-get']);
    expect(barIdsOf(motions, 'v2')).toEqual(['b-pump']);
    expect(notKnownTypesOf(motions, 'v1')).toEqual([MCC_VISIT_MOTION_TYPE.gap, MCC_VISIT_MOTION_TYPE.unlinked]);
    expect(notKnownTypesOf(motions, 'v2')).toEqual([MCC_VISIT_MOTION_TYPE.unknown]);
    // Check route dictionary indices on b-get (row 2)
    expect(motions.moduleDict[motions.fromId[2]!]).toBe('LL1');
    expect(motions.moduleDict[motions.toId[2]!]).toBe('PM1');
    expect(motions.moduleId[5]).toBe(-1);
    expect(motions.motion[5]).toBe(-1);
  });

  it('reads an empty answer as zero rows for every requested visit', () => {
    const result = decodeMccVisitMotions({ count: 0, columns: {} }, ['v1', 'v2'], summaryModules);
    expect(result.kind).toBe('motions');
    if (result.kind !== 'motions') return;
    expect(result.motions.rowCount).toBe(0);
    expect(barIdsOf(result.motions, 'v1')).toEqual([]);
    expect(notKnownTypesOf(result.motions, 'v2')).toEqual([]);
  });

  it('returns missing_module when a row names a Module absent from the summary, but still refuses a malformed answer first', () => {
    const missing = decodeMccVisitMotions(
      motionsPacked([motionRow({ moduleId: 'PM99' })]),
      ['v1'],
      summaryModules,
    );
    expect(missing).toEqual({ kind: 'missing_module' });

    const missingRoute = decodeMccVisitMotions(
      motionsPacked([motionRow({ moduleId: 'VTM1', motion: 'Get', fromId: 'LL1', toId: 'PM99' })]),
      ['v1'],
      summaryModules,
    );
    expect(missingRoute).toEqual({ kind: 'missing_module' });

    // Malformed answer with an unknown module must throw, never return missing_module.
    expect(() => decodeMccVisitMotions(
      motionsPacked([motionRow({ moduleId: 'PM99', end: DAY_FROM - 1 })]),
      ['v1'],
      summaryModules,
    )).toThrow(/end|before|start/i);
  });

  it.each<{ label: string; requested?: readonly string[]; rows: () => unknown; pattern: RegExp; secret?: string }>([
    { label: 'empty requested visitIds', requested: [], rows: () => ({ count: 0, columns: {} }), pattern: /visit/i },
    { label: 'more than 50 requested visitIds', requested: Array.from({ length: 51 }, (_, i) => `v${i}`), rows: () => ({ count: 0, columns: {} }), pattern: /50|visit/i },
    { label: 'duplicate requested visitIds', requested: ['SECRET_DUP', 'SECRET_DUP'], rows: () => ({ count: 0, columns: {} }), pattern: /duplicate/i, secret: 'SECRET_DUP' },
    { label: 'blank requested visitId', requested: [' '], rows: () => ({ count: 0, columns: {} }), pattern: /visit/i },
    { label: 'a visit not asked for', rows: () => motionsPacked([motionRow({ visitId: 'SECRET_OTHER' })]), pattern: /requested|asked|visit/i, secret: 'SECRET_OTHER' },
    { label: 'end before start', rows: () => motionsPacked([motionRow({ start: DAY_FROM + 100, end: DAY_FROM })]), pattern: /end|start|before/i },
    { label: 'fractional start', rows: () => motionsPacked([motionRow({ start: DAY_FROM + 0.5 })]), pattern: /whole|integer/i },
    { label: 'out-of-order start', rows: () => motionsPacked([motionRow({ id: 'b1', start: DAY_FROM + 10 }), motionRow({ id: 'b2', start: DAY_FROM })]), pattern: /order/i },
    { label: 'out-of-order id at same start', rows: () => motionsPacked([motionRow({ id: 'b2' }), motionRow({ id: 'b1' })]), pattern: /order/i },
    { label: 'out-of-order visitId at same start and id', requested: ['v1', 'v2'], rows: () => motionsPacked([motionRow({ visitId: 'v2' }), motionRow({ visitId: 'v1' })]), pattern: /order/i },
    { label: 'same bar id and visit twice', rows: () => motionsPacked([motionRow({ id: 'SECRET_BAR' }), motionRow({ id: 'SECRET_BAR' })]), pattern: /duplicate|twice/i, secret: 'SECRET_BAR' },
    { label: 'same bar id as bar and unlinked for one visit', rows: () => motionsPacked([motionRow({ id: 'SECRET_BAR', type: 'bar' }), motionRow({ id: 'SECRET_BAR', type: 'unlinked' })]), pattern: /duplicate|twice/i, secret: 'SECRET_BAR' },
    { label: 'invalid row type', rows: () => motionsPacked([motionRow({ type: 'SECRET_TYPE' as never })]), pattern: /type/i, secret: 'SECRET_TYPE' },
    { label: 'bar without id', rows: () => motionsPacked([motionRow({ id: null })]), pattern: /id/i },
    { label: 'unlinked without moduleId', rows: () => motionsPacked([motionRow({ type: 'unlinked', moduleId: null })]), pattern: /module/i },
    { label: 'bar without motion', rows: () => motionsPacked([motionRow({ motion: null })]), pattern: /motion/i },
    { label: 'incomplete route (fromId without toId)', rows: () => motionsPacked([motionRow({ fromId: 'LL1', toId: null })]), pattern: /route/i },
    { label: 'gap with non-null id', rows: () => motionsPacked([motionRow({ type: 'gap', id: 'SECRET_ID', motion: null })]), pattern: /gap|unknown|id|null/i, secret: 'SECRET_ID' },
    { label: 'unknown with non-null motion', rows: () => motionsPacked([motionRow({ type: 'unknown', id: null, motion: 'SECRET_MOTION' })]), pattern: /gap|unknown|motion|null/i, secret: 'SECRET_MOTION' },
    { label: 'missing column', rows: () => { const { visitId: _v, ...columns } = motionsPacked([motionRow()]).columns; return { count: 1, columns }; }, pattern: /column/i },
  ])('refuses $label without echoing values', ({ requested = ['v1'], rows, pattern, secret }) => {
    const error = refusal(() => decodeMccVisitMotions(rows() as ColumnarRows, requested, summaryModules));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(pattern);
    if (secret) expect(error.message).not.toContain(secret);
  });
});
