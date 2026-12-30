/** Checks both fixed data sets before timing, so runs on two days or checkouts measure identical bars (#4934). */
import { fileURLToPath } from 'node:url';
import { checksum, evenChecksum, LINK, makeBars, makeEvenBars, MOTIONS, T0 } from '../../../platform-web/src/dev/fixtures/timeline-pair/data.ts';

const EXPECTED_FAB = '24 378139 344 56 3bfb52ea';
const EXPECTED_FAB_EXTRA = [
  [29, '29 458033 344 56 d71767c6'],
  [48, '48 761073 344 56 28ad7f59'],
];
const EXPECTED_FAB_GAPS = 'PM5:1794790800000-1794791160000:PM5 Stabilize,PM5 Process,PM5 Purge | *:1794813840000-1794814920000:*';
const EXPECTED_EVEN = '56 378112 c366924b';
const must = (holds, what) => { if (!holds) throw new Error(`the bars changed: ${what}`); };

export function checkData() {
  const day = makeBars(24);
  const fabLine = [day.hours, day.count, day.rows.length, day.modules.length, checksum(day)].join(' ');
  must(fabLine === EXPECTED_FAB, `fab «${fabLine}» instead of «${EXPECTED_FAB}»`);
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
  const fabGaps = day.gaps.map(g => {
    const rowIds = g.module ? day.rows.filter(r => r.module === g.module).map(r => r.id) : [];
    return `${g.module ?? '*'}:${T0 + g.from}-${T0 + g.to}:${rowIds.length ? rowIds.join(',') : '*'}`;
  }).join(' | ');
  must(fabGaps === EXPECTED_FAB_GAPS, `fab gaps «${fabGaps}» instead of «${EXPECTED_FAB_GAPS}»`);

  for (const [hours, expected] of EXPECTED_FAB_EXTRA) {
    const extra = makeBars(hours);
    const line = [extra.hours, extra.count, extra.rows.length, extra.modules.length, checksum(extra)].join(' ');
    must(line === expected, `fab ${hours}h «${line}» instead of «${expected}»`);
  }

  const even = makeEvenBars();
  const evenLine = [even.rowCount, even.count, evenChecksum(even)].join(' ');
  must(evenLine === EXPECTED_EVEN, `even «${evenLine}» instead of «${EXPECTED_EVEN}»`);
  for (let i = 0; i < even.count; i++) {
    must(even.end[i] >= even.start[i], `even bar ${i} ends before it starts`);
    if (i > 0) must(even.start[i] >= even.start[i - 1], `even bars out of order at ${i}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) checkData();
