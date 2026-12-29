import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wallClockEpochMs } from '@ap/contracts';
import { mcc } from '../../endpoints';
import {
  bumpMccChunkVersion,
  currentMccChunkVersion,
  generateMccBars,
  generateMccSummary,
  resetMccChunkVersions,
} from '../index';

const EQ_ID = 'EQP0001';
const FROM = '2026-09-25T00:15:00';
const TO = '2026-09-25T04:40:00';

describe('MCC synthetic mock source', () => {
  beforeEach(() => {
    resetMccChunkVersions();
  });
  afterEach(() => {
    resetMccChunkVersions();
  });

  it('produces identical bars for a chunk read alone vs inside a longer period, with all required synthetic cases', () => {
    const longFrom = wallClockEpochMs('2026-09-25T00:00:00')!;
    const longTo = wallClockEpochMs('2026-09-25T04:00:00')!;
    const c0From = wallClockEpochMs('2026-09-25T00:00:00')!;
    const c0To = wallClockEpochMs('2026-09-25T00:30:00')!;
    const c1From = wallClockEpochMs('2026-09-25T00:30:00')!;
    const c1To = wallClockEpochMs('2026-09-25T01:00:00')!;
    const c2From = wallClockEpochMs('2026-09-25T01:00:00')!;
    const c2To = wallClockEpochMs('2026-09-25T01:30:00')!;
    const c3From = wallClockEpochMs('2026-09-25T01:30:00')!;
    const c3To = wallClockEpochMs('2026-09-25T02:00:00')!;

    const longRows = generateMccBars(EQ_ID, longFrom, longTo);
    const c1Alone = generateMccBars(EQ_ID, c1From, c1To);
    const c1FromLong = longRows.filter(r => r.start < c1To && r.end >= c1From);
    expect(c1Alone).toEqual(c1FromLong);

    // Carried bar spans c0, c1, c2 with exact same id, start, end.
    const c0 = generateMccBars(EQ_ID, c0From, c0To);
    const c2 = generateMccBars(EQ_ID, c2From, c2To);
    const c3 = generateMccBars(EQ_ID, c3From, c3To);
    const carriedInC0 = c0.find(r => r.type === 'bar' && r.id?.includes('pm1-carry-3'));
    const carriedInC1 = c1Alone.find(r => r.id === carriedInC0?.id);
    const carriedInC2 = c2.find(r => r.id === carriedInC0?.id);
    expect(carriedInC0).toBeDefined();
    expect(carriedInC1).toEqual(carriedInC0);
    expect(carriedInC2).toEqual(carriedInC0);

    // Chunk 3 (pattern 3) is empty.
    expect(c3).toEqual([]);

    // Boundary bar ends exactly at c0To === c1From and appears in both chunks with identical id, start, end.
    const boundaryInC0 = c0.find(r => r.type === 'bar' && r.end === c0To);
    expect(boundaryInC0).toBeDefined();
    const boundaryInC1 = c1Alone.find(r => r.id === boundaryInC0?.id);
    expect(boundaryInC1).toEqual(boundaryInC0);
    expect(boundaryInC1?.start).toBeLessThan(c1From);
    expect(boundaryInC1?.end).toBe(c1From);

    // Transfers with routes, fractional-second starts, overlapping bars, single-module gap, all-module gap, unknown.
    expect(longRows.some(r => r.type === 'bar' && r.fromId !== null && r.toId !== null)).toBe(true);
    expect(longRows.some(r => r.type === 'bar' && r.start % 1000 !== 0)).toBe(true);
    expect(longRows.some(r => r.type === 'gap' && r.moduleId !== null)).toBe(true);
    expect(longRows.some(r => r.type === 'gap' && r.moduleId === null)).toBe(true);
    expect(longRows.some(r => r.type === 'unknown')).toBe(true);

    const pm1Proc = c0.filter(r => r.type === 'bar' && r.moduleId === 'm-pm1' && r.motion === 'Process');
    const hasOverlap = pm1Proc.some((a, idx) => pm1Proc.slice(idx + 1).some(b => a.start < b.end && b.start < a.end));
    expect(hasOverlap).toBe(true);
  });

  it('splits summary at :00/:30 with cut first and last borders and emits empty-chunk marker rows', () => {
    const summaryRows = generateMccSummary(EQ_ID, FROM, TO, currentMccChunkVersion);
    expect(summaryRows[0]!.from).toBe('2026-09-25T00:15:00');
    expect(summaryRows[0]!.to).toBe('2026-09-25T00:30:00');
    expect(summaryRows[summaryRows.length - 1]!.from).toBe('2026-09-25T04:30:00');
    expect(summaryRows[summaryRows.length - 1]!.to).toBe('2026-09-25T04:40:00');
    expect(summaryRows.some(r => r.moduleId === null && r.started === 0 && r.busyMs === 0)).toBe(true);
  });

  it('bumps chunk version deterministically and declares single-equipment limits on both endpoints', () => {
    const v1 = currentMccChunkVersion(EQ_ID, '2026-09-25T00:00:00', '2026-09-25T00:30:00');
    const v2 = bumpMccChunkVersion(EQ_ID, '2026-09-25T00:00:00', '2026-09-25T00:30:00');
    expect(v2).not.toBe(v1);
    expect(mcc.summary.limits?.maxEquipment).toBe(1);
    expect(mcc.bars.limits?.maxEquipment).toBe(1);
    expect(mcc.bars.limits?.maxRows).toBe(30_000);
    expect(mcc.bars.chunk?.maxMinutes).toBe(30);
  });

  it('declares modules referenced only by a gap in [00:35:00, 00:35:01) without emitting an empty marker alongside it', () => {
    const shortFrom = '2026-09-25T00:35:00';
    const shortTo = '2026-09-25T00:35:01';
    const bars = generateMccBars(EQ_ID, wallClockEpochMs(shortFrom)!, wallClockEpochMs(shortTo)!);
    expect(bars.some(r => r.type === 'gap' && r.moduleId === 'm-pm2')).toBe(true);
    expect(bars.some(r => r.type === 'bar' && r.moduleId === 'm-pm2')).toBe(false);

    const summaryRows = generateMccSummary(EQ_ID, shortFrom, shortTo, currentMccChunkVersion);
    const pm2Row = summaryRows.find(r => r.moduleId === 'm-pm2');
    expect(pm2Row).toBeDefined();
    expect(pm2Row?.motion).toBeNull();
    expect(pm2Row?.started).toBe(0);
    expect(pm2Row?.busyMs).toBe(0);
    expect(summaryRows.some(r => r.moduleId === null)).toBe(false);
  });

  it('emits a zero-count kind row when a kind only appears via a carried bar ending at chunk from', () => {
    const boundaryFrom = '2026-09-25T00:30:00';
    const boundaryTo = '2026-09-25T01:00:00';
    const fromMs = wallClockEpochMs(boundaryFrom)!;
    const toMs = wallClockEpochMs(boundaryTo)!;

    const bars = generateMccBars(EQ_ID, fromMs, toMs);
    const boundaryBar = bars.find(r => r.type === 'bar' && r.start < fromMs && r.end === fromMs);
    expect(boundaryBar).toBeDefined();

    const summaryRows = generateMccSummary(EQ_ID, boundaryFrom, boundaryTo, currentMccChunkVersion);
    const kindRow = summaryRows.find(
      r =>
        r.moduleId === boundaryBar?.moduleId &&
        r.motion === boundaryBar?.motion &&
        r.fromId === boundaryBar?.fromId &&
        r.toId === boundaryBar?.toId,
    );
    expect(kindRow).toBeDefined();
    expect(kindRow?.motion).toBe(boundaryBar?.motion);
    expect(kindRow?.started).toBe(0);
    expect(kindRow?.busyMs).toBe(0);
  });
});
