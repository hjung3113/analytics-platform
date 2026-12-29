import { describe, expect, it } from 'vitest';
import { wallClockEpochMs } from '@ap/contracts';
import { splitMccChunks, type MccBarRow } from '../../endpoints';
import { generateMccBars, MCC_MEASURING_EQUIPMENT, mccSyntheticModules } from '../index';
import { summarizeMccBars } from '../summary';
import { baseChunkVersion } from '../version';
import { ORDINARY_OBSERVED_THROUGH } from '../ordinaryStory';

const ORDINARY = 'PHOTO0103';
const DAY_FROM = wallClockEpochMs('2026-09-25T09:00:00')!;
const HOUR = 3_600_000;
/** 20 minutes on a 930 px plot draw about 0.78 px a second, so 4 s is about 3 px. */
const VISIBLE_MS = 4_000;

type Transfer = { id: string; start: number; end: number; fromId: string | null; toId: string | null };

/** Get bars of one robot that start in `[from, to)`, oldest first, read in 30-minute chunks. */
function transfersOf(equipment: string, from: number, to: number, robot: string): Transfer[] {
  const transfers: Transfer[] = [];
  for (const chunk of splitMccChunks(from, to)) {
    for (const row of generateMccBars(equipment, chunk.fromMs, chunk.toMs)) {
      if (row.type === 'bar' && row.moduleId === robot && row.start >= chunk.fromMs && row.start < chunk.toMs) {
        transfers.push({ id: row.id!, start: row.start, end: row.end, fromId: row.fromId, toId: row.toId });
      }
    }
  }
  return transfers.sort((a, b) => a.start - b.start);
}

function barsOf(equipment: string, from: number, to: number): MccBarRow[] {
  const bars: MccBarRow[] = [];
  for (const chunk of splitMccChunks(from, to)) bars.push(...generateMccBars(equipment, chunk.fromMs, chunk.toMs));
  return bars;
}

function overlaps(bars: readonly MccBarRow[]): boolean {
  const sorted = [...bars].sort((a, b) => a.start - b.start);
  return sorted.some((bar, index) => sorted.slice(index + 1).some(other => other.start < bar.end && bar.start < other.end));
}

describe('MCC synthetic source', () => {
  it.each(['VTM1', 'VTM2', 'VTM3', 'VTM4'])('lets robot %s do one transfer at a time on ordinary equipment over 48 hours', robot => {
    const transfers = transfersOf(ORDINARY, ORDINARY_OBSERVED_THROUGH - 48 * HOUR, ORDINARY_OBSERVED_THROUGH, robot);
    expect(transfers.length).toBeGreaterThan(1_000);
    for (const transfer of transfers) {
      expect(transfer.end - transfer.start).toBeGreaterThanOrEqual(VISIBLE_MS);
    }
    for (let i = 1; i < transfers.length; i++) {
      expect(transfers[i]!.start).toBeGreaterThanOrEqual(transfers[i - 1]!.end + VISIBLE_MS);
    }
    expect(transfers.some(transfer => transfer.fromId?.startsWith('LL') && transfer.toId?.startsWith('PM'))).toBe(true);
    expect(transfers.some(transfer => transfer.fromId?.startsWith('PM') && transfer.toId?.startsWith('LL'))).toBe(true);
    expect(new Set(transfers.map(transfer => transfer.end - transfer.start)).size).toBeGreaterThan(5);
  });

  it('reuses physical slots without replaying a previous answer or its scope filter', () => {
    const end = DAY_FROM + 30 * 60_000;
    const initial = generateMccBars(ORDINARY, DAY_FROM, end);
    const { id, start } = initial.find(row => row.type === 'bar')!;
    const restricted = generateMccBars(ORDINARY, DAY_FROM, end, {
      visit: () => true, boundary: () => true, bar: row => row.id !== id,
    });
    expect(restricted.some(row => row.id === id)).toBe(false);
    initial.find(row => row.id === id)!.start = start + 1;
    expect(generateMccBars(ORDINARY, DAY_FROM, end).find(row => row.id === id)?.start).toBe(start);
  });

  it('keeps 300 to 400 thousand bars a day on the measuring equipment, with overlapping bars in one row', () => {
    const started = new Set(
      barsOf(MCC_MEASURING_EQUIPMENT, DAY_FROM, DAY_FROM + 24 * HOUR)
        .filter(bar => bar.type === 'bar' && bar.start >= DAY_FROM && bar.start < DAY_FROM + 24 * HOUR)
        .map(bar => bar.id),
    ).size;
    expect(started).toBeGreaterThanOrEqual(300_000);
    expect(started).toBeLessThanOrEqual(400_000);

    // A carried bar repeats in both of its chunks; count it once.
    const bars = new Map<string, MccBarRow>();
    for (const bar of barsOf(MCC_MEASURING_EQUIPMENT, DAY_FROM, DAY_FROM + HOUR)) {
      if (bar.type === 'bar') bars.set(bar.id!, bar);
    }
    const byRow = new Map<string, MccBarRow[]>();
    for (const bar of bars.values()) {
      if (bar.moduleId === null || bar.motion === null) continue;
      const key = `${bar.moduleId}:${bar.motion}`;
      byRow.set(key, [...(byRow.get(key) ?? []), bar]);
    }
    expect([...byRow.values()].some(overlaps)).toBe(true);
  });

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('reads a chunk alone with the bars it has inside a longer period (%s)', equipment => {
    const from = wallClockEpochMs('2026-09-25T00:00:00')!;
    const to = wallClockEpochMs('2026-09-25T04:00:00')!;
    const long = generateMccBars(equipment, from, to);
    const chunks = splitMccChunks(from, to);
    const offsetLotWindow = { fromMs: from + 8 * 60_000, toMs: from + 53 * 60_000 };
    for (const chunk of [...chunks, offsetLotWindow]) {
      expect(generateMccBars(equipment, chunk.fromMs, chunk.toMs)).toEqual(long.filter(row => row.start < chunk.toMs && row.end >= chunk.fromMs));
    }

    // A bar that crosses a chunk border is the same row in both chunks.
    const carried = chunks
      .slice(1)
      .flatMap(chunk => long.filter(row => row.type === 'bar' && row.start < chunk.fromMs && row.end > chunk.fromMs).map(row => ({ chunk, row })))
      .find(({ row }) => row.motion === 'Get');
    expect(carried).toBeDefined();
    const { chunk, row } = carried!;
    const before = generateMccBars(equipment, chunk.fromMs - HOUR, chunk.fromMs);
    const after = generateMccBars(equipment, chunk.fromMs, chunk.fromMs + HOUR);
    expect(before.find(candidate => candidate.id === row.id)).toEqual(row);
    expect(after.find(candidate => candidate.id === row.id)).toEqual(row);
  });

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('counts the summary from the bars of each chunk (%s)', equipment => {
    const from = wallClockEpochMs('2026-09-25T00:00:00')!;
    const to = wallClockEpochMs('2026-09-25T04:00:00')!;
    const summary = summarizeMccBars(equipment, '2026-09-25T00:00:00', '2026-09-25T04:00:00', baseChunkVersion, generateMccBars, mccSyntheticModules);
    for (const chunk of splitMccChunks(from, to)) {
      const counted = new Map<string, { started: number; busyMs: number }>();
      for (const bar of generateMccBars(equipment, chunk.fromMs, chunk.toMs)) {
        if (bar.type !== 'bar' || bar.moduleId === null || bar.motion === null) continue;
        const key = JSON.stringify([bar.moduleId, bar.motion, bar.fromId, bar.toId]);
        const count = counted.get(key) ?? { started: 0, busyMs: 0 };
        if (bar.start >= chunk.fromMs && bar.start < chunk.toMs) count.started += 1;
        count.busyMs += Math.max(0, Math.min(bar.end, chunk.toMs) - Math.max(bar.start, chunk.fromMs));
        counted.set(key, count);
      }
      const rows = summary
        .filter(row => row.from === chunk.from && row.to === chunk.to && row.motion !== null)
        .map(row => [JSON.stringify([row.moduleId, row.motion, row.fromId, row.toId]), row.started, row.busyMs] as const)
        .sort();
      expect(rows).toEqual([...counted].map(([key, count]) => [key, count.started, count.busyMs] as const).sort());
    }
  });

  it('keeps the missing data intervals', () => {
    const plant = barsOf(ORDINARY, wallClockEpochMs('2026-09-26T07:00:00')!, wallClockEpochMs('2026-09-26T08:00:00')!);
    expect(plant.some(row => row.type === 'gap' && row.moduleId === null
      && row.start === wallClockEpochMs('2026-09-26T07:24:00') && row.end === wallClockEpochMs('2026-09-26T07:36:00'))).toBe(true);
    expect(plant.some(row => row.type === 'bar' && row.start < wallClockEpochMs('2026-09-26T07:36:00')! && row.end > wallClockEpochMs('2026-09-26T07:24:00')!)).toBe(false);

    const chamber = barsOf(ORDINARY, wallClockEpochMs('2026-09-26T00:30:00')!, wallClockEpochMs('2026-09-26T01:30:00')!);
    expect(chamber.some(row => row.type === 'gap' && row.moduleId === 'PM5'
      && row.start === wallClockEpochMs('2026-09-26T01:00:00') && row.end === wallClockEpochMs('2026-09-26T01:06:00'))).toBe(true);
  });

  it('lists every Module of the equipment in mcc.summary even when a Module has no bars in the period', () => {
    const modulesWithIdle = new Map([
      ...mccSyntheticModules,
      ['PM9', { id: 'PM9', name: 'PM9', type: 'PM' }],
    ]);
    const summary = summarizeMccBars(
      ORDINARY,
      '2026-09-25T09:00:00',
      '2026-09-25T09:30:00',
      baseChunkVersion,
      generateMccBars,
      modulesWithIdle,
    );
    const pm9 = summary.find(row => row.moduleId === 'PM9');
    expect(pm9).toBeDefined();
    expect(pm9?.moduleName).toBe('PM9');
    expect(pm9?.moduleType).toBe('PM');
    expect(pm9?.motion).toBeNull();
    expect(pm9?.started).toBe(0);
    expect(pm9?.busyMs).toBe(0);
    // Also when the entire period has zero bars at all: every module still appears with a module-only row and no empty-chunk marker mixes in.
    const silentSummary = summarizeMccBars(
      ORDINARY,
      '2026-09-25T09:00:00',
      '2026-09-25T09:30:00',
      baseChunkVersion,
      () => [],
      modulesWithIdle,
    );
    expect(new Set(silentSummary.map(row => row.moduleId))).toEqual(new Set(modulesWithIdle.keys()));
    expect(silentSummary.some(row => row.moduleId === null)).toBe(false);
  });
});
