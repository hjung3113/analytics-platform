// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { checksum, LINK, makeBars, MOTIONS } from '../data.ts';

const day = makeBars(24);
const wafersOf = (i: number) => [...day.wafers.subarray(day.waferAt[i], day.waferAt[i + 1])];

describe('fixed bars of the timeline measurements (#4934)', () => {
  it('are the same on every machine', () => {
    expect([makeBars(2), day, makeBars(48)].map(b => ({ hours: b.hours, bars: b.count, rows: b.rows.length, modules: b.modules.length, sum: checksum(b) }))).toMatchInlineSnapshot(`
      [
        {
          "bars": 31772,
          "hours": 2,
          "modules": 56,
          "rows": 344,
          "sum": "32caf01f",
        },
        {
          "bars": 378139,
          "hours": 24,
          "modules": 56,
          "rows": 344,
          "sum": "3bfb52ea",
        },
        {
          "bars": 761073,
          "hours": 48,
          "modules": 56,
          "rows": 344,
          "sum": "28ad7f59",
        },
      ]
    `);
  });
  it('hold every case the rules must tell apart', () => {
    const modulesOf = new Map<number, string[]>();
    for (const stay of day.stays) modulesOf.set(stay.wafer, [...modulesOf.get(stay.wafer) ?? [], stay.module]);
    const visits = [...modulesOf.values()];
    expect(visits.some(m => new Set(m).size > 1), 'a wafer in two PMs').toBe(true);
    expect(visits.filter(m => new Set(m).size < m.length).length, 'a wafer in one PM twice').toBeGreaterThan(10);
    expect(day.stays.some(s => !s.exact), 'a bound instead of a time').toBe(true);
    expect(new Set(day.waferNames).size, 'a name used again').toBeLessThan(day.waferNames.length);
    expect(day.waferOut.includes(-1), 'a wafer still inside').toBe(true);
    expect(day.waferOut.every((out, w) => out === -1 || out > day.waferIn[w]!)).toBe(true);

    const seen = { purgeWithoutWafer: 0, lost: 0, two: 0, touching: 0, overlapping: 0 }, last = new Map<string, number>(), rowEnd = new Map<number, number>();
    for (let i = 0; i < day.count; i++) {
      const module = day.rows[day.row[i]!]!.module, wafers = wafersOf(i).length;
      if (MOTIONS[day.motion[i]!] === 'Purge' && day.link[i] === LINK.noWafer) seen.purgeWithoutWafer++;
      if (day.link[i] === LINK.lost) seen.lost++;
      if (wafers === 2) seen.two++;
      if (last.get(module) === day.start[i]) seen.touching++;
      if ((rowEnd.get(day.row[i]!) ?? 0) > day.start[i]!) seen.overlapping++;
      expect(wafers > 0).toBe(day.link[i] === LINK.linked);
      last.set(module, day.end[i]!); rowEnd.set(day.row[i]!, day.end[i]!);
      for (const gap of day.gaps) if ((gap.module === null || gap.module === module) && day.start[i]! >= gap.from && day.start[i]! < gap.to) throw new Error(`bar ${i} starts where ${module} has no data`);
    }
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(10);
    expect(day.gaps.map(g => g.module)).toEqual(['PM5', null]);
  });
});
