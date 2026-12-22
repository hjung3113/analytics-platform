// Compares a trial build with main against the spread of two copies of the same main build (#4493).
// Usage: node compare.mjs --main <site> --same <site> --trial <site> <results.json> [more.json]
// Reads what `measure.mjs` wrote. Exits non-zero only when the samples cannot be compared, never because of a speed.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { formatOriginReason } from './origin.mjs';
import { primaryMetricOf } from './report.mjs';

const ROLES = ['main', 'same', 'trial'];
// Drops the noise of floating-point subtraction only. Verdicts and the printed numbers use the same values, so they cannot disagree.
const exact = value => Math.round(value * 1e6) / 1e6;
const median = values => {
  const s = values.toSorted((a, b) => a - b);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};
const spreadOf = values => ({ median: exact(median(values)), min: exact(Math.min(...values)), max: exact(Math.max(...values)) });

const roundOf = record => `${record.repeat}.${record.round}`;
const roundText = key => {
  const [repeat, round] = key.split('.');
  return `round ${round}${repeat === '1' ? '' : ` of set ${repeat}`}`;
};

/** Why a whole results file cannot be compared, or null. */
function runFault({ options, conditions, error, origin }, sites) {
  if (!conditions) return 'states no run conditions; use the results.json of a finished run';
  if (options?.profile) return 'was recorded with --profile, which changes what it measures';
  if (error) return `the run failed: ${error}`;
  if (origin?.ok !== true) return `the run failed its origin check${origin?.foreign?.length ? `: ${formatOriginReason(origin.foreign)}` : ''}`;
  const missing = ROLES.filter(role => !Object.hasOwn(conditions.builds, sites[role]));
  if (missing.length) return `has no site ${missing.map(role => sites[role]).join(', ')}`;
  const builds = ROLES.map(role => conditions.builds[sites[role]]);
  return new Set(builds).size > 1 ? `the sites are different builds: ${builds.join(', ')}` : null;
}

/** Why one expected sample cannot be used, or null. */
function sampleFault(record) {
  if (!record) return 'missing';
  if (record.status !== 'ok') return `failed (${record.reason ?? 'no reason'})`;
  return Number.isFinite(primaryMetricOf(record)) ? null : 'no primary metric';
}

/** One row, or the faults that prevent it. `rounds` are the rounds the run holds for any action and site. */
function compareAction(id, records, rounds, sites) {
  const faults = [];
  const values = {};
  for (const role of ROLES) {
    const site = sites[role];
    const samples = new Map(records.filter(record => record.site === site).map(record => [roundOf(record), record]));
    if (!samples.size) {
      faults.push(`${id}: no sample on site ${site}`);
      continue;
    }
    for (const round of rounds) {
      const fault = sampleFault(samples.get(round));
      if (fault) faults.push(`${id}: site ${site}, ${roundText(round)}: ${fault}`);
    }
    values[role] = rounds.map(round => samples.get(round)).map(record => (record ? primaryMetricOf(record) : NaN));
  }
  if (faults.length) return { faults };
  // Paired by round: the sites alternate inside one, so a slow drift of the machine cancels out.
  const minusMain = role => values[role].map((value, i) => value - values.main[i]);
  const same = minusMain('same');
  const trialDiff = spreadOf(minusMain('trial'));
  const spread = exact(Math.max(...same.map(Math.abs)));
  return {
    faults,
    row: {
      id,
      kind: records[0].kind,
      medians: Object.fromEntries(ROLES.map(role => [role, exact(median(values[role]))])),
      trialDiff,
      sameDiff: spreadOf(same),
      spread,
      verdict: Math.abs(trialDiff.median) <= spread ? 'inside' : 'outside',
    },
  };
}

/** Compares `runs` (`{ file, results }`), each apart: `{ sections: [{ file, cpu, rounds, rows }], faults }`. */
export function compare(runs, sites) {
  const sections = [];
  const faults = [];
  const conditionsOf = ({ results }) => ({ ...results.conditions, cpu: null });
  for (const run of runs) {
    const { file, results } = run;
    const [reference] = runs;
    const twin = sections.find(section => section.cpu === results.conditions?.cpu);
    const fault = runFault(results, sites)
      ?? (reference.results.conditions && !isDeepStrictEqual(conditionsOf(run), conditionsOf(reference)) ? `run conditions differ from ${reference.file}` : null)
      ?? (twin ? `CPU ${twin.cpu}× is already in ${twin.file}` : null);
    if (fault) {
      faults.push(`${file}: ${fault}`);
      continue;
    }
    const names = ROLES.map(role => sites[role]);
    const records = results.records.filter(record => !record.superseded && names.includes(record.site));
    const rounds = [...new Set(records.map(roundOf))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const compared = [...new Set(records.map(record => record.id))]
      .map(id => compareAction(id, records.filter(record => record.id === id), rounds, sites));
    if (!compared.length) faults.push(`${file}: holds no samples`);
    faults.push(...compared.flatMap(action => action.faults).map(text => `${file}: ${text}`));
    sections.push({ file, cpu: results.conditions.cpu, rounds: rounds.length, rows: compared.flatMap(action => action.row ?? []) });
  }
  return { sections, faults };
}

const METRIC = { continuous: 'p95 frame', window: 'busy' };
const signed = value => (value > 0 ? `+${value}` : String(value));
const diffText = diff => `${signed(diff.median)} (${signed(diff.min)} to ${signed(diff.max)})`;

export function comparisonText({ sections }, sites) {
  return sections.map(({ file, cpu, rounds, rows }) => [
    `## CPU ${cpu}× — ${file}, ${rounds} round(s), ms`,
    '',
    `| action | metric | ${sites.main} | ${sites.same} | ${sites.trial} | ${sites.trial} − ${sites.main} | ${sites.same} − ${sites.main} | same-build spread |`,
    '|---|---|---|---|---|---|---|---|',
    ...rows.map(row => `| \`${row.id}\` | ${METRIC[row.kind] ?? 'done'} | ${row.medians.main} | ${row.medians.same} | ${row.medians.trial} | ${diffText(row.trialDiff)} | ${diffText(row.sameDiff)} | ${row.verdict} ±${row.spread} |`),
    '',
  ].join('\n')).join('\n');
}

export async function main(argv = process.argv.slice(2), { read = path => readFile(path, 'utf8'), log = console.log, logError = console.error } = {}) {
  const { values: sites, positionals: files } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { main: { type: 'string' }, same: { type: 'string' }, trial: { type: 'string' } },
  });
  if (new Set(ROLES.map(role => sites[role]).filter(Boolean)).size !== ROLES.length) {
    throw new Error('Pass three different sites: --main <site> --same <site> --trial <site>');
  }
  if (!files.length) throw new Error('Pass the results.json of a measure.mjs run');
  const runs = [];
  for (const file of files) runs.push({ file, results: JSON.parse(await read(file)) });
  const compared = compare(runs, sites);
  log(comparisonText(compared, sites));
  for (const fault of compared.faults) logError(`Not comparable — ${fault}`);
  return compared.faults.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
