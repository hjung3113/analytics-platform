// Reporting for the trace-based benchmark (#4443).
// Decision-grade metrics come straight from `analyze(recording, action)`.
// Diagnostics are labelled `≈` in `results.md` and no decision rule reads them.

import { LOCALE, VIEWPORT, runConditions } from './conditions.mjs';

const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : value;
const round4 = value => Number.isFinite(value) ? Math.round(value * 10000) / 10000 : value;
const median = values => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN;
};
const cell = value => Number.isFinite(value) ? String(value) : '–';

/** Primary ranking metric per action kind. */
export const primaryMetricOf = record => {
  if (record.kind === 'continuous') return record.frameP95;
  if (record.kind === 'window') return record.busy;
  return record.done;
};

export function summarize(records, { repeat }) {
  const keys = [...new Set(records.map(record => `${record.site}\u0000${record.id}`))];
  return keys.map(key => {
    const allRuns = records.filter(record => `${record.site}\u0000${record.id}` === key);
    const activeRuns = allRuns.filter(record => !record.superseded);
    const ok = activeRuns.filter(record => record.status === 'ok');
    const first = activeRuns[0] ?? allRuns[0];
    const byRepeat = n => ok.filter(record => record.repeat === n);
    const values = ok.map(primaryMetricOf);
    const medians = Array.from({ length: repeat }, (_, i) => median(byRepeat(i + 1).map(primaryMetricOf)));
    const spread = medians.length >= 2 && medians.every(Number.isFinite)
      ? Math.abs(medians[0] - medians[1]) / Math.max(medians[0], medians[1], 1e-9)
      : null;
    const pick = field => median(ok.map(record => record[field]).filter(Number.isFinite));
    return {
      site: first.site,
      id: first.id,
      area: first.area,
      role: first.role,
      kind: first.kind,
      runs: activeRuns.length,
      failed: activeRuns.length - ok.length,
      reasons: [...new Set(activeRuns.filter(record => record.status !== 'ok').map(record => record.reason))],
      absent: ok.some(record => record.absentBefore === false),
      retried: allRuns.filter(record => record.superseded).length,
      median: round1(median(values)),
      min: round1(values.length ? Math.min(...values) : NaN),
      max: round1(values.length ? Math.max(...values) : NaN),
      unstable: spread === null ? null : spread > 0.15,
      medians: medians.map(round1),
      done: round1(pick('done')),
      first: round1(pick('first')),
      seen: round1(pick('seen')),
      busy: round1(pick('busy')),
      longestTask: round1(pick('longestTask')),
      frameMedian: round1(pick('frameMedian')),
      frameP95: round1(pick('frameP95')),
      shift: round4(pick('shift')),
      shiftNoRecentInput: round4(pick('shiftNoRecentInput')),
      // Diagnostics (`≈` in markdown; never used by decision rules).
      mockWait: round1(pick('mockWait')),
      mockTimerMs: round1(pick('mockTimerMs')),
      doneNet: round1(pick('doneNet')),
      kb: round1(pick('kb')),
      requests: pick('requests'),
      download: round1(pick('download')),
      load: round1(median(ok.map(record => record.meta?.loadavg?.[0]).filter(Number.isFinite))),
      observed: observedNotes(ok),
      timers: [...new Set(ok.flatMap(record => record.mockTimers ?? []))].sort((a, b) => a - b),
    };
  });
}

/** What the app stated about itself in these runs; empty for a build that states nothing. */
function observedNotes(runs) {
  const gestures = [...new Set(runs.flatMap(run => run.gesture ?? []))];
  const ranges = runs.map(run => run.rangeDrawn).filter(Number.isFinite);
  const opened = runs.filter(run => typeof run.layoutCorrected === 'boolean');
  const corrected = opened.filter(run => run.layoutCorrected).length;
  return [
    gestures.length ? `gesture ${gestures.join(', ')}` : '',
    ranges.length ? `range drawn ${round1(median(ranges))} ms` : '',
    corrected ? `layout corrected ${corrected}/${opened.length}` : '',
  ].filter(Boolean);
}

const lineText = line => (line.bitsPerSecond ? `\`${line.name}\` (${line.latencyMs} ms latency, ${line.bitsPerSecond / 1e6} Mbit/s)` : 'no limit');

export function markdown(summary, records, { rounds, repeat, cpu, sites, origin, error = null, conditions = runConditions({ sites, cpu }) }) {
  const sorted = summary.slice().sort((a, b) => (a.runs === a.failed) - (b.runs === b.failed) || (b.median ?? -1) - (a.median ?? -1));
  const originLine = origin
    ? (origin.ok
      ? 'Origin verdict: **ok** (0 foreign requests across all contexts).'
      : `Origin verdict: **FAILED** — foreign: ${origin.foreign.slice(0, 5).join(', ') || 'none'}${origin.residual.length ? `; residual: ${origin.residual.slice(0, 5).join(', ')}` : ''}${origin.gaps?.length ? `; gaps: ${origin.gaps.map(g => `segment ${g.segment}${g.actionId ? ` (${g.actionId})` : ''}: ${g.reason}`).join(', ')}` : ''}.`)
    : 'Origin verdict: pending.';

  const lines = [
    '# Action timing',
    '',
    `Sites: ${sites.map(site => `${site.name} = ${site.target} (${conditions.builds[site.name]} build)`).join(', ')}. ${rounds} round(s) per site, whole set ${repeat}×; rounds alternate the sites. Chromium ${conditions.browser ?? '(version not stated)'}, ${VIEWPORT.width}×${VIEWPORT.height}, ${LOCALE}, CPU ${conditions.cpu}×. First visits: ${lineText(conditions.firstVisitLine)}. Repeat opens: ${lineText(conditions.repeatOpenLine)}. Server time: ${conditions.serverMs} ms (session answer of a production build).`,
    'DevTools `Runtime` share: excluded from first and repeat opens; included in in-app opens and every other action. First and repeat opens are not comparable with in-app opens, nor with results that lack this line.',
    '',
    originLine,
    ...(error ? ['', `Invocation status: **FAILED** — ${error}.`] : []),
    '',
    '- Decision-grade metrics (exact functions of the Chromium trace, clipped to `[start, end]`): `done` (primary for discrete/nav), `first`, `seen`, `busy` (sum of main-thread `RunTask`; primary for `window`), `longestTask` (longest clipped `RunTask`), `frameP95` / `frameMedian` (primary for continuous), `shift` (all `LayoutShift` scores).',
    '- Diagnostics marked `≈` are outside correctness decisions except for the clip rule: `shift(!ri) ≈` (exact `LayoutShift` sum excluding `had_recent_input`), `mock ≈` (idle part of mock-shaped timer lifetimes: 80, 120–180, 350 ms), `net ≈` (`done − mock`), `kb / req ≈` and `dl ≈` (renderer trace network events; navigation document requests start at commit).',
    '- `unstable`: the medians of the two whole-set repeats differ by more than 15 %.',
    '',
    '## Ranked table',
    '',
    '| # | action | area | role | ok | primary med (min–max) | first | busy | longest | shift | shift(!ri) ≈ | mock ≈ | net ≈ | kb / req ≈ | dl ≈ | load | unstable | notes |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];

  sorted.forEach((row, i) => {
    const numbers = row.runs === row.failed
      ? `**failed ${row.failed}/${row.runs}**: ${row.reasons.join('; ').slice(0, 200)}`
      : `${cell(row.median)} (${cell(row.min)}–${cell(row.max)})`;
    const kind = row.kind === 'continuous' ? ' (p95 frame)' : row.kind === 'window' ? ' (busy, fixed window)' : '';
    const notes = [
      row.absent ? '!absent (observable already on screen before the input)' : '',
      row.retried ? `${row.retried} retried` : '',
      ...row.observed,
    ].filter(Boolean).join('; ');
    lines.push(`| ${i + 1} | \`${row.site}/${row.id}\` | ${row.area} | ${row.role} | ${row.runs - row.failed}/${row.runs} | ${numbers}${kind} | ${cell(row.first)} | ${cell(row.busy)} | ${cell(row.longestTask)} | ${cell(row.shift)} | ${cell(row.shiftNoRecentInput)} | ${cell(row.mockWait)} | ${row.kind === 'continuous' ? '–' : cell(row.doneNet)} | ${cell(row.kb)} / ${cell(row.requests)} | ${cell(row.download)} | ${cell(row.load)} | ${row.unstable ? '**unstable**' : ''} | ${notes} |`);
  });

  const perArea = {};
  for (const row of summary) perArea[row.area] = (perArea[row.area] ?? 0) + 1;
  lines.push('', '## Actions per area', '', Object.entries(perArea).map(([area, count]) => `- ${area}: ${count}`).join('\n'), '');

  const roundLoads = new Map();
  for (const record of records) {
    if (record.superseded) continue;
    const key = `${record.repeat}.${record.round} ${record.site}`;
    const entry = roundLoads.get(key) ?? { start: record.meta?.loadavg, end: record.meta?.loadEnd, runs: 0 };
    entry.end = record.meta?.loadEnd ?? entry.end;
    entry.runs += 1;
    roundLoads.set(key, entry);
  }
  lines.push('## Load average per round (1 min, start → end of the round)', '', '| set.round site | runs | load start | load end |', '|---|---|---|---|');
  for (const [key, entry] of roundLoads) {
    lines.push(`| ${key} | ${entry.runs} | ${(entry.start ?? []).join(' ')} | ${(entry.end ?? []).join(' ')} |`);
  }
  return lines.join('\n');
}
