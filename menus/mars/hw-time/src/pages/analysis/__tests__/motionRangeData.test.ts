import { describe, expect, it } from 'vitest';
import type { HwTimeMotionDays } from '../../../endpoints';
import { summarizeMotionRange } from '../motionRangeData';

const TOLERANCE_SECONDS = 1e-12;

describe('Motion range aggregation', () => {
  it.each([7, 25, 4044])('matches raw observations for unequal daily counts (seed %i)', seed => {
    let state = seed;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
    const dates = ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25'];
    const ids = ['SYNTH0001', 'SYNTH0002', 'SYNTH0003'];
    const binWidth = 0.25;
    const raw = dates.flatMap((date, day) => ids.flatMap((equipmentId, equipment) =>
      Array.from({ length: (day + equipment) % 4 + 1 }, () => ({
        equipmentId, at: `${date}T12:00:00`, seconds: day + random() * 3,
      }))));
    const bins = Array.from({ length: 28 }, (_, index) => {
      const start = index * binWidth;
      const end = start + binWidth;
      return { start, end, count: raw.filter(run => run.seconds >= start && run.seconds < end).length };
    });
    const data: HwTimeMotionDays = {
      bounds: { lower: null, upper: null }, bins,
      days: dates.map(date => {
        const day = raw.filter(run => run.at.startsWith(date));
        return {
          date,
          equipment: ids.map(equipmentId => {
            const runs = day.filter(run => run.equipmentId === equipmentId);
            return { equipmentId, count: runs.length, sumSeconds: runs.reduce((sum, run) => sum + run.seconds, 0) };
          }),
          binCounts: bins.map(({ start, end }) => day.filter(run => run.seconds >= start && run.seconds < end).length),
        };
      }),
    };
    expect(data.days).toHaveLength(dates.length);
    const full = summarizeMotionRange(data, null);

    for (const from of dates) for (const to of dates.filter(date => date >= from)) {
      const selected = raw.filter(run => run.at.slice(0, 10) >= from && run.at.slice(0, 10) <= to);
      const summary = summarizeMotionRange(data, { from, to }, full);
      expect(summary.runs).toBe(selected.length);
      expect(summary.rows).toHaveLength(ids.length);
      for (const row of summary.rows) {
        const runs = selected.filter(run => run.equipmentId === row.equipmentId);
        const mean = runs.reduce((sum, run) => sum + run.seconds, 0) / runs.length;
        const all = raw.filter(run => run.equipmentId === row.equipmentId);
        const fullMean = all.reduce((sum, run) => sum + run.seconds, 0) / all.length;
        expect(row.count).toBe(runs.length);
        expect(Math.abs(row.mean - mean)).toBeLessThan(TOLERANCE_SECONDS);
        expect(Math.abs(row.delta - (mean - fullMean))).toBeLessThan(TOLERANCE_SECONDS);
      }
      expect(summary.bins.map(bin => [bin.start, bin.end])).toEqual(full.bins.map(bin => [bin.start, bin.end]));
      expect(summary.bins.map(bin => bin.count)).toEqual(full.bins.map(({ start, end }) =>
        selected.filter(run => run.seconds >= start && run.seconds < end).length));
    }
  });
});
