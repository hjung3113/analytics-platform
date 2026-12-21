// Measures how long every user action takes in a built app (#4443). Plain Node + Playwright Chromium, no `@ap/*` import.
//
//   node scripts/perf/measure.mjs --site before=../../platform-web/dist-a --site after=../../platform-web/dist-b \
//        --rounds 5 --repeat 2 --profile 10 --out .perf-out
//
// Record once, then analyze: `record.mjs` records one immutable Chromium trace; `analyze.mjs` derives every number;
// `origin.mjs` owns the single invocation verdict; `report.mjs` renders `results.json` and `results.md`.
import { chromium } from '@playwright/test';
import { loadavg } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { actions as actionList } from './actions.mjs';
import { analyze } from './analyze.mjs';
import { OriginLedger, formatOriginReason } from './origin.mjs';
import { CLEANUP_TIMEOUT_MS, Site, StopTimeout, closeBounded, raceWithDeadline, recordAction } from './record.mjs';
import { markdown, primaryMetricOf, summarize } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const CPU_SLOWDOWN = 6;
const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : value;

function parseSites(values) {
  return (values.site ?? []).map(site => {
    const at = site.indexOf('=');
    if (at < 1) throw new Error(`--site ${site}: expected name=url`);
    return { name: site.slice(0, at), target: site.slice(at + 1) };
  });
}

/** Only an action that failed on a locator with no origin violation gets a second attempt. */
export const shouldRetry = record => (
  record.status === 'failed'
  && record.origin?.ok === true
  && /^locator\./.test(record.reason ?? '')
);

async function reactRegionOf(site) {
  const nothing = new Map();
  try {
    const html = await (await fetch(`${site.url}/`)).text();
    const source = html.match(/src="([^"]*\/index-[^"/]+\.js)"/)?.[1];
    if (!source) return nothing;
    const url = new URL(source, site.url).href;
    const text = await (await fetch(url)).text();
    const from = text.indexOf('react.transitional.element');
    const to = text.lastIndexOf('createRoot');
    if (from < 0 || to <= from) return nothing;
    const lines = [0];
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lines.push(at + 1);
    return new Map([['main', { lines }], [url, [Math.max(0, from - 200_000), to + 40_000]]]);
  } catch {
    return nothing;
  }
}

const attachReportError = (primary, reportError) => {
  if (primary && (typeof primary === 'object' || typeof primary === 'function')) {
    try {
      primary.reportError = reportError;
    } catch {
      // ignore non-extensible error objects
    }
  }
  return primary;
};

function buildRecord(site, action, { round, repeat, captured }) {
  const record = {
    site: site.name,
    id: action.id,
    area: action.area,
    role: action.role ?? 'admin',
    kind: action.nav ? 'nav' : (action.kind ?? (action.download ? 'download' : 'discrete')),
    round,
    repeat,
    absentBefore: captured.absentBefore,
    origin: captured.origin,
    meta: {
      loadavg: loadavg().map(round1),
    },
  };

  let actionReason = null;
  if (captured.error) {
    actionReason = String(captured.error?.message ?? captured.error).split('\n')[0].slice(0, 400);
    record.status = 'failed';
    record.reason = actionReason;
    record.pageErrors = captured.errors;
    record.pageText = captured.pageText;
    if (captured.screenshot) record.screenshot = captured.screenshot;
  } else {
    try {
      const metrics = analyze(captured.recording, action, { reactRegion: site.reactRegion });
      Object.assign(record, {
        status: 'ok',
        ...metrics,
      });
      record.meta.traceEndMs = captured.recording.meta.traceEndMs;
      record.meta.eventCount = captured.recording.meta.eventCount;
    } catch (error) {
      actionReason = String(error?.message ?? error).split('\n')[0].slice(0, 400);
      record.status = 'failed';
      record.reason = actionReason;
    }
  }

  if (!captured.origin.ok) {
    const originReason = formatOriginReason(captured.origin.foreign);
    record.status = 'failed';
    record.reason = actionReason ? `${originReason} (${actionReason})` : originReason;
  }
  if (captured.teardownError) {
    const teardownReason = String(captured.teardownError?.message ?? captured.teardownError).split('\n')[0].slice(0, 200);
    record.status = 'failed';
    record.reason = record.reason && !record.reason.includes(teardownReason)
      ? `${record.reason} (teardown: ${teardownReason})`
      : (record.reason ?? teardownReason);
  }
  return record;
}

/**
 * Single exit finalizer: closes sites and browser, computes the ONE origin verdict from the ledger,
 * writes it into both `results.json` and `results.md`, and returns `{ origin, exitCode }`.
 */
export async function finish({
  opened,
  browser,
  ledger,
  records,
  options,
  sites = [],
  rounds,
  repeat,
  profileN,
  error = null,
  writeFileFn = writeFile,
  mkdirFn = mkdir,
}) {
  const cleanupTimeoutMs = options.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS;
  let closeError = null;
  for (const site of opened) {
    try {
      await raceWithDeadline(
        Promise.resolve().then(() => site.close()),
        cleanupTimeoutMs,
        () => new StopTimeout({ phase: 'site-close', timeoutMs: cleanupTimeoutMs, lastStatus: null }),
      );
    } catch (err) {
      closeError ??= err;
    }
  }
  if (browser) {
    try {
      await closeBounded(browser, cleanupTimeoutMs, 'browser-close');
    } catch (err) {
      closeError ??= err;
    }
  }
  const invocationError = error ?? closeError;
  const errorMessage = invocationError
    ? String(invocationError?.message ?? invocationError)
    : (records.length === 0 ? 'no action records captured' : null);
  const origin = ledger.verdict();
  const summary = summarize(records, { repeat });
  const report = markdown(summary, records, {
    rounds,
    repeat,
    cpu: options.cpu,
    sites: opened.length ? opened.map(site => ({ name: site.name, target: site.target })) : sites,
    origin,
    error: errorMessage,
  });
  try {
    await mkdirFn(options.out, { recursive: true });
    await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, error: errorMessage, origin, summary, records }, null, 1));
    await writeFileFn(`${options.out}/results.md`, report);

    if (profileN > 0) {
      await mkdirFn(`${options.out}/profiles`, { recursive: true });
      const lines = [];
      const slowest = summary.filter(row => row.runs > row.failed).sort((a, b) => b.median - a.median).slice(0, profileN);
      for (const row of slowest) {
        const run = records
          .filter(record => !record.superseded && record.site === row.site && record.id === row.id && record.status === 'ok')
          .sort((a, b) => Math.abs(primaryMetricOf(a) - row.median) - Math.abs(primaryMetricOf(b) - row.median))[0];
        if (!run) continue;
        const split = {
          window: run.done,
          busy: run.busy,
          longestTask: run.longestTask,
          download: run.download,
          dataWait: { mockAdapter: run.mockWait, otherTimers: run.otherTimers?.length ?? 0 },
          script: { react: run.react ?? null, chartEngine: run.chartEngine ?? null, other: run.otherScript ?? null, total: run.cpu ?? null },
        };
        await writeFileFn(`${options.out}/profiles/${row.site}--${row.id}.json`, JSON.stringify({ action: `${row.site}/${row.id}`, split, topSelfTime: run.top ?? [], run }, null, 1));
        lines.push(`| ${row.site}/${row.id} | ${split.window} | ${split.busy} | ${split.longestTask} | ${split.download} | ${split.dataWait.mockAdapter} | ${split.script.react ?? '–'} | ${split.script.chartEngine ?? '–'} | ${split.script.other ?? '–'} |`);
      }
      if (slowest.length) {
        await writeFileFn(`${options.out}/profiles.md`, [
          '# CPU profile split of the slowest actions (ms, the run closest to its median)',
          '',
          'Collected from `ProfileChunk` trace events when `--profile` is enabled. Diagnostics (`download`, `mockAdapter`) and sampled script splits (`React`, `chart engine`, `other script`) are approximate (`≈`).',
          '',
          '| action | window | busy | longest | download ≈ | mock ≈ | React ≈ | chart engine ≈ | other script ≈ |',
          '|---|---|---|---|---|---|---|---|---|',
          ...lines,
          '',
        ].join('\n'));
      }
    }
  } catch (writeError) {
    if (invocationError) {
      attachReportError(invocationError, writeError);
      throw invocationError;
    }
    throw writeError;
  }

  return { origin, error: errorMessage, summary, report, exitCode: origin.ok && !errorMessage ? 0 : 1 };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const {
    launch = () => chromium.launch(),
    actions: providedActions = actionList,
    runRecord = recordAction,
    writeFileFn = writeFile,
    mkdirFn = mkdir,
    fetchReactRegion = reactRegionOf,
    createSite = (site, browser, options, ledger) => new Site(site, browser, options, ledger),
    log = message => console.log(message),
    logError = message => console.error(message),
  } = deps;

  const { values } = parseArgs({
    args: argv,
    options: {
      site: { type: 'string', multiple: true },
      only: { type: 'string' },
      rounds: { type: 'string' },
      repeat: { type: 'string' },
      out: { type: 'string' },
      profile: { type: 'string' },
      cpu: { type: 'string' },
      list: { type: 'boolean' },
      timeout: { type: 'string' },
    },
  });

  const actions = providedActions.filter(action => !values.only || new RegExp(values.only).test(`${action.id} ${action.area}`));
  if (values.list) {
    for (const action of actions) log(`${action.id}\t${action.area}\t${action.role ?? 'admin'}\t${action.kind ?? 'discrete'}\t${action.note ?? ''}`);
    log(`${actions.length} actions`);
    return { exitCode: 0 };
  }

  const sites = parseSites(values);
  if (!sites.length) throw new Error('Pass --site name=<dist dir or http origin> (repeatable)');

  const profileN = Number(values.profile ?? 0);
  const options = {
    cpu: Number(values.cpu ?? CPU_SLOWDOWN),
    profile: profileN > 0,
    out: resolve(values.out ?? `${here}/../../.perf-out`),
    timeout: Number(values.timeout ?? 60_000),
  };
  const rounds = Math.max(1, Number(values.rounds ?? 5));
  const repeat = Math.max(1, Number(values.repeat ?? 1));
  const ledger = new OriginLedger();
  const records = [];
  let browser = null;
  const opened = [];
  let attemptSeq = 0;

  let invocationError = null;
  let finalized = null;
  try {
    await mkdirFn(options.out, { recursive: true });
    await mkdirFn(`${options.out}/failures`, { recursive: true });
    browser = await launch();
    for (const site of sites) {
      opened.push(createSite(site, browser, options, ledger));
    }
    for (const site of opened) {
      await site.open();
      if (options.profile) site.reactRegion = await fetchReactRegion(site);
    }
    for (let iteration = 1; iteration <= repeat; iteration++) {
      for (let round = 1; round <= rounds; round++) {
        for (const site of opened) {
          const loadStart = loadavg();
          for (const action of actions) {
            const runOnce = async (isRetry) => {
              attemptSeq += 1;
              const captured = await runRecord(site, action, { round, repeat: iteration, ledger, attemptId: attemptSeq });
              const rec = buildRecord(site, action, { round, repeat: iteration, captured });
              if (isRetry) rec.retried = true;
              rec.meta.loadEnd = loadavg().map(round1);
              return { rec, teardownError: captured.teardownError ?? null };
            };
            const first = await runOnce(false);
            let teardownError = first.teardownError;
            if (shouldRetry(first.rec) && !teardownError) {
              first.rec.superseded = true;
              records.push(first.rec);
              const second = await runOnce(true);
              teardownError = second.teardownError;
              records.push(second.rec);
              logError(`[${iteration}.${round}] ${site.name} ${action.id} (retried): ${second.rec.status === 'ok' ? `done ${second.rec.done} busy ${second.rec.busy} shift ${second.rec.shift}` : `FAILED ${second.rec.reason}`}`);
            } else {
              records.push(first.rec);
              logError(`[${iteration}.${round}] ${site.name} ${action.id}: ${first.rec.status === 'ok' ? `done ${first.rec.done} busy ${first.rec.busy} shift ${first.rec.shift}` : `FAILED ${first.rec.reason}`}`);
            }
            if (teardownError) {
              await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1)).catch(() => {});
              throw teardownError;
            }
            await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
          }
          logError(`[${iteration}.${round}] ${site.name} round done, load ${loadStart.map(round1)} → ${loadavg().map(round1)}`);
        }
      }
    }
  } catch (error) {
    invocationError = error;
  } finally {
    try {
      finalized = await finish({
        opened,
        browser,
        ledger,
        records,
        options,
        sites,
        rounds,
        repeat,
        profileN,
        error: invocationError,
        writeFileFn,
        mkdirFn,
      });
    } catch (finishErr) {
      if (invocationError && finishErr !== invocationError) {
        attachReportError(invocationError, finishErr);
      } else if (!invocationError) {
        invocationError = finishErr;
      }
      process.exitCode = 1;
      const reportErr = invocationError?.reportError ?? (finishErr !== invocationError ? finishErr : null);
      if (reportErr) {
        logError(`final report write FAILED: ${reportErr?.message ?? reportErr}`);
      }
    }
    if (finalized) {
      const active = records.filter(record => !record.superseded);
      log(finalized.report.split('\n').slice(0, 6).join('\n'));
      log(`\n${active.filter(record => record.status === 'ok').length}/${active.length} runs ok (origin ok=${finalized.origin.ok}) → ${options.out}/results.md`);
      if (!finalized.origin.ok) {
        logError(`origin verdict FAILED (#2897): foreign=${finalized.origin.foreign.join(' ')} residual=${finalized.origin.residual.join(' ')}`);
      }
      if (finalized.error) {
        logError(`invocation FAILED: ${finalized.error}`);
      }
      if (finalized.exitCode !== 0) {
        process.exitCode = 1;
      }
    } else if (invocationError) {
      logError(`invocation FAILED: ${invocationError?.message ?? invocationError}`);
      process.exitCode = 1;
    }
  }
  if (invocationError) throw invocationError;
  return finalized;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
