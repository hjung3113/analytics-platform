/** Checks the fixed bars before each measurement, so numbers of two machines or two days are about the same data (#4934). */
import { checksum, LINK, makeBars, MOTIONS } from '../../../platform-web/src/dev/fixtures/timeline-bench/data.ts';

const EXPECTED = ['2 31772 344 56 32caf01f', '24 378139 344 56 3bfb52ea', '48 761073 344 56 28ad7f59'];
const must = (holds, what) => { if (!holds) throw new Error(`the bars changed: ${what}`); };
export function checkData() {
  const day = makeBars(24), made = [makeBars(2), day, makeBars(48)].map(b => [b.hours, b.count, b.rows.length, b.modules.length, checksum(b)].join(' '));
  made.forEach((line, i) => must(line === EXPECTED[i], `«${line}» instead of «${EXPECTED[i]}»`));
  const wafersOf = i => [...day.wafers.subarray(day.waferAt[i], day.waferAt[i + 1])];
  const modulesOf = new Map();
  for (const stay of day.stays) modulesOf.set(stay.wafer, [...modulesOf.get(stay.wafer) ?? [], stay.module]);
  const visits = [...modulesOf.values()];
  must(visits.some(m => new Set(m).size > 1), 'a wafer in two PMs');
  must(visits.filter(m => new Set(m).size < m.length).length > 10, 'a wafer in one PM twice');
  must(day.stays.some(s => !s.exact), 'a bound instead of a time');
  must(new Set(day.waferNames).size < day.waferNames.length, 'a name used again');
  must(day.waferOut.includes(-1), 'a wafer still inside');
  must(day.waferOut.every((out, w) => out === -1 || out > day.waferIn[w]), 'a wafer leaves after it came in');

  const seen = { purgeWithoutWafer: 0, lost: 0, two: 0, touching: 0, overlapping: 0 }, last = new Map(), rowEnd = new Map();
  for (let i = 0; i < day.count; i++) {
    const module = day.rows[day.row[i]].module, wafers = wafersOf(i).length;
    if (MOTIONS[day.motion[i]] === 'Purge' && day.link[i] === LINK.noWafer) seen.purgeWithoutWafer++;
    if (day.link[i] === LINK.lost) seen.lost++;
    if (wafers === 2) seen.two++;
    if (last.get(module) === day.start[i]) seen.touching++;
    if ((rowEnd.get(day.row[i]) ?? 0) > day.start[i]) seen.overlapping++;
    must((wafers > 0) === (day.link[i] === LINK.linked), `bar ${i} has a wafer only when it is linked to one`);
    last.set(module, day.end[i]); rowEnd.set(day.row[i], day.end[i]);
    for (const gap of day.gaps) if ((gap.module === null || gap.module === module) && day.start[i] >= gap.from && day.start[i] < gap.to) throw new Error(`bar ${i} starts where ${module} has no data`);
  }
  for (const [name, count] of Object.entries(seen)) must(count > 10, name);
  must(day.gaps.map(g => g.module).join() === 'PM5,', 'a gap of one Module and one of all');
}
