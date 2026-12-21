// Supervisor CLI for the action-speed benchmark (#4443, design §7).
// Contains NO Playwright import. Owns the schedule, deadlines, kill procedure K,
// OriginLedger, record composition, and every result file.
//
//   node scripts/perf/measure.mjs --site before=../../platform-web/dist-a --site after=../../platform-web/dist-b \
//        --rounds 5 --repeat 2 --profile 10 --out .perf-out
import { loadavg } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { actions as actionList } from './actions.mjs';
import { OriginLedger, formatOriginReason } from './origin.mjs';
import { markdown, primaryMetricOf, summarize } from './report.mjs';
import { DEFAULT_DEADLINES, attemptDeadline, openSegment } from './supervise.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = join(here, 'measure.worker.mjs');
export const CPU_SLOWDOWN = 6;
export const MAX_DEAD_SEGMENTS = 3;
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

const formatFailureReason = res => {
  if (res.failed === 'deadline') {
    const status = res.lastStatus !== null && res.lastStatus !== undefined
      ? `; lastStatus=${JSON.stringify(res.lastStatus)}`
      : '';
    return `attempt deadline in phase=${res.phase ?? 'unknown'}${status}`;
  }
  if (res.failed === 'exit') {
    const trimmed = res.stderrTail?.trim() ?? '';
    const tail = trimmed.length > 340
      ? `${trimmed.slice(0, 220)} ... ${trimmed.slice(-115)}`
      : trimmed;
    return `worker exit code=${res.exit?.code ?? 'null'} signal=${res.exit?.signal ?? 'null'}${tail ? ` stderr=${tail}` : ''}`;
  }
  if (res.failed === 'protocol') {
    return `worker protocol error: ${res.error?.message ?? 'unknown'}`;
  }
  return String(res.error?.message ?? 'worker error').split('\n')[0].slice(0, 400);
};

function buildRecordFromReply(site, action, { round, repeat, segmentNumber, origin, outcome }) {
  const record = {
    site: site.name,
    id: action.id,
    area: action.area,
    role: action.role ?? 'admin',
    kind: action.nav ? 'nav' : (action.kind ?? (action.download ? 'download' : 'discrete')),
    round,
    repeat,
    absentBefore: outcome?.absentBefore ?? null,
    origin,
    meta: {
      loadavg: loadavg().map(round1),
      segment: segmentNumber,
    },
  };

  let actionReason = null;
  if (outcome && outcome.ok === false) {
    actionReason = String(outcome.reason ?? 'action failed').split('\n')[0].slice(0, 400);
    record.status = 'failed';
    record.reason = actionReason;
    record.pageErrors = outcome.errors ?? [];
    record.pageText = outcome.pageText ?? null;
    if (outcome.screenshot) record.screenshot = outcome.screenshot;
  } else {
    const metrics = outcome?.metrics ?? outcome ?? {};
    Object.assign(record, { status: 'ok', ...metrics });
    if (outcome?.meta?.traceEndMs !== undefined) record.meta.traceEndMs = outcome.meta.traceEndMs;
    if (outcome?.meta?.eventCount !== undefined) record.meta.eventCount = outcome.meta.eventCount;
  }

  if (!origin.ok) {
    const originReason = formatOriginReason(origin.foreign);
    record.status = 'failed';
    record.reason = actionReason ? `${originReason} (${actionReason})` : originReason;
  }
  return record;
}

function buildKilledRecord(site, action, { round, repeat, segmentNumber, reason }) {
  return {
    site: site.name,
    id: action.id,
    area: action.area,
    role: action.role ?? 'admin',
    kind: action.nav ? 'nav' : (action.kind ?? (action.download ? 'download' : 'discrete')),
    round,
    repeat,
    absentBefore: null,
    origin: { ok: null, foreign: [], residual: [] },
    status: 'failed',
    reason: reason.slice(0, 400),
    pageErrors: [],
    pageText: null,
    meta: {
      loadavg: loadavg().map(round1),
      loadEnd: loadavg().map(round1),
      segment: segmentNumber,
    },
  };
}

/**
 * Single exit finalizer (L4): called only after kill procedure K is verified.
 * Computes the ONE origin verdict from the ledger, writes `results.json`, `results.md`,
 * and optional `profiles/*`, and returns `{ origin, exitCode }`.
 */
export async function finish({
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
  onStage = null,
}) {
  const errorMessage = error
    ? String(error?.message ?? error)
    : (records.length === 0 ? 'no action records captured' : null);
  onStage?.('verdict');
  const origin = ledger.verdict();
  const summary = summarize(records, { repeat });
  const report = markdown(summary, records, {
    rounds,
    repeat,
    cpu: options.cpu,
    sites,
    origin,
    error: errorMessage,
  });
  try {
    onStage?.('write');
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
    if (error) {
      attachReportError(error, writeError);
      throw error;
    }
    throw writeError;
  }

  return { origin, error: errorMessage, summary, report, exitCode: origin.ok && !errorMessage ? 0 : 1 };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  if ((deps.platform ?? process.platform) === 'win32') {
    throw new Error('measure.mjs requires POSIX process groups (win32 is unsupported)');
  }

  const {
    actions: providedActions = actionList,
    writeFileFn = writeFile,
    mkdirFn = mkdir,
    log = message => console.log(message),
    logError = message => console.error(message),
    workerPath = WORKER_PATH,
    spawnWorker,
    psFn,
    killFn,
    aliveFn,
    sleepFn,
    nowFn,
    setTimer,
    clearTimer,
    openTimeoutMs = DEFAULT_DEADLINES.open,
    attemptTimeoutMs,
    closeTimeoutMs = DEFAULT_DEADLINES.close,
    killWaitMs = DEFAULT_DEADLINES.killWait,
    maxDeadSegments = MAX_DEAD_SEGMENTS,
    onStage = null,
    signalTarget = process,
    requireBrowserGroup = true,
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
  const perAttemptMs = attemptTimeoutMs ?? attemptDeadline(options.timeout);
  const rounds = Math.max(1, Number(values.rounds ?? 5));
  const repeat = Math.max(1, Number(values.repeat ?? 1));
  const ledger = new OriginLedger();
  const records = [];
  let openedSites = sites;
  let segmentSeq = 0;
  let deadSegments = 0;
  let activeSegment = null;
  let attemptSeq = 0;
  let invocationError = null;
  let interruptedSignal = null;
  let interruptExitCode = null;
  let finalized = null;

  const segmentDeps = {
    ...(spawnWorker ? { spawnWorker } : {}),
    ...(psFn ? { psFn } : {}),
    ...(killFn ? { killFn } : {}),
    ...(aliveFn ? { aliveFn } : {}),
    ...(sleepFn ? { sleepFn } : {}),
    ...(nowFn ? { nowFn } : {}),
    ...(setTimer ? { setTimer } : {}),
    ...(clearTimer ? { clearTimer } : {}),
    killWaitMs,
  };

  const appendEntries = (entries, fallbackSite) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      ledger.record(
        entry.site ?? fallbackSite?.name,
        entry.contextId ?? entry.context,
        entry.url,
        entry.baseURL ?? fallbackSite?.url ?? fallbackSite?.target,
        entry.attempt ?? null,
      );
    }
  };

  const closeActiveSegment = async ({ reason = null, failedAttempt = null, expectCloseReply = false } = {}) => {
    const seg = activeSegment;
    if (!seg) return { verified: true, survivingPids: [] };
    activeSegment = null;
    let closeError = null;
    if (expectCloseReply) {
      const closeRes = await seg.call('close', {}, closeTimeoutMs);
      if ('reply' in closeRes) {
        onStage?.('close-reply');
        appendEntries(closeRes.reply?.entries, openedSites[0]);
        if (closeRes.reply?.error) {
          closeError = new Error(closeRes.reply.error.message ?? 'worker close error');
        }
      } else {
        const msg = `close failed: ${formatFailureReason(closeRes)}`;
        ledger.addGap({ segment: seg.number, attemptId: null, site: null, actionId: null, reason: msg });
        closeError = new Error(msg);
      }
    } else if (reason) {
      ledger.addGap({
        segment: seg.number,
        attemptId: failedAttempt?.attemptId ?? null,
        site: failedAttempt?.site ?? null,
        actionId: failedAttempt?.actionId ?? null,
        reason,
      });
    }
    const k = await seg.end();
    if (k.verified) onStage?.('k-verified');
    if (!k.verified) {
      const msg = `teardown unverified: surviving PIDs [${k.survivingPids.join(', ')}]`;
      closeError ??= new Error(msg);
      if (k.survivingPids.length && !String(closeError.message).includes('teardown unverified')) {
        closeError = new Error(`${closeError.message}; ${msg}`);
      }
    }
    return { ...k, error: closeError };
  };

  const ensureSegment = async () => {
    if (activeSegment) return activeSegment;
    segmentSeq += 1;
    const seg = openSegment(workerPath, { ...segmentDeps, number: segmentSeq });
    activeSegment = seg;
    const openRes = await seg.call('open', { options, sites }, openTimeoutMs);
    if (!('reply' in openRes)) {
      const msg = formatFailureReason(openRes);
      const k = await closeActiveSegment({ reason: `open failed: ${msg}` });
      if (!k.verified && k.error) {
        throw new Error(`${msg}; ${k.error.message}`);
      }
      throw new Error(msg);
    }
    if (requireBrowserGroup) {
      const snap = seg.snapshotGroups();
      if (!snap.groups.length) {
        const k = await closeActiveSegment({ reason: 'no browser process group found after open' });
        if (!k.verified && k.error) {
          throw new Error(`no browser process group found after open; ${k.error.message}`);
        }
        throw new Error('no browser process group found after open');
      }
    }
    if (Array.isArray(openRes.reply?.sites) && openRes.reply.sites.length) {
      openedSites = openRes.reply.sites;
    }
    return seg;
  };

  const onSignal = signal => {
    if (interruptedSignal) return;
    interruptedSignal = signal;
    interruptExitCode = signal === 'SIGINT' ? 130 : 143;
    invocationError ??= new Error(`interrupted by ${signal}`);
    if (activeSegment) {
      const seg = activeSegment;
      // Trigger K immediately so any in-flight call resolves and the loop exits into finally.
      void seg.end();
    }
  };

  signalTarget.on?.('SIGINT', onSignal);
  signalTarget.on?.('SIGTERM', onSignal);

  try {
    await mkdirFn(options.out, { recursive: true });
    await mkdirFn(`${options.out}/failures`, { recursive: true });
    if (actions.length > 0) {
      await ensureSegment();
    }

    outer:
    for (let iteration = 1; iteration <= repeat; iteration++) {
      for (let round = 1; round <= rounds; round++) {
        for (const site of openedSites) {
          const loadStart = loadavg();
          for (const action of actions) {
            if (interruptedSignal) break outer;

            const runOnce = async (isRetry) => {
              if (interruptedSignal) return { rec: null, killed: false, fatal: true };
              const seg = await ensureSegment();
              attemptSeq += 1;
              const currentAttemptId = attemptSeq;
              onStage?.('request');
              const res = await seg.call(
                'attempt',
                { attemptId: currentAttemptId, site: site.name, actionId: action.id, round, repeat: iteration },
                perAttemptMs,
              );
              if (interruptedSignal) {
                const reason = `interrupted by ${interruptedSignal}`;
                const rec = buildKilledRecord(site, action, { round, repeat: iteration, segmentNumber: seg.number, reason });
                return { rec, killed: true, fatal: true, reason };
              }
              if ('reply' in res) {
                onStage?.('reply');
                appendEntries(res.reply?.entries, site);
                const contextId = res.reply?.contextId ?? null;
                const origin = ledger.claimAttempt(site.name, contextId, currentAttemptId);
                const rec = buildRecordFromReply(site, action, {
                  round,
                  repeat: iteration,
                  segmentNumber: seg.number,
                  origin,
                  outcome: res.reply?.outcome,
                });
                if (isRetry) rec.retried = true;
                rec.meta.loadEnd = loadavg().map(round1);
                return { rec, killed: false, fatal: false };
              }
              const reason = formatFailureReason(res);
              const rec = buildKilledRecord(site, action, { round, repeat: iteration, segmentNumber: seg.number, reason });
              if (isRetry) rec.retried = true;
              return { rec, killed: true, fatal: false, reason, failedAttempt: { attemptId: currentAttemptId, site: site.name, actionId: action.id } };
            };

            const first = await runOnce(false);
            if (!first.killed && shouldRetry(first.rec)) {
              first.rec.superseded = true;
              records.push(first.rec);
              const second = await runOnce(true);
              records.push(second.rec);
              logError(`[${iteration}.${round}] ${site.name} ${action.id} (retried): ${second.rec.status === 'ok' ? `done ${second.rec.done} busy ${second.rec.busy} shift ${second.rec.shift}` : `FAILED ${second.rec.reason}`}`);
              if (second.killed) {
                if (second.fatal) break outer;
                onStage?.('write-intermediate');
                await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
                const k = await closeActiveSegment({ reason: second.reason, failedAttempt: second.failedAttempt });
                deadSegments += 1;
                if (!k.verified) throw k.error;
                if (deadSegments >= maxDeadSegments) {
                  throw new Error(`aborted after ${deadSegments} dead segments: ${second.reason}`);
                }
              } else {
                onStage?.('write-intermediate');
                await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
              }
            } else {
              records.push(first.rec);
              logError(`[${iteration}.${round}] ${site.name} ${action.id}: ${first.rec.status === 'ok' ? `done ${first.rec.done} busy ${first.rec.busy} shift ${first.rec.shift}` : `FAILED ${first.rec.reason}`}`);
              if (first.killed) {
                if (first.fatal) break outer;
                onStage?.('write-intermediate');
                await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
                const k = await closeActiveSegment({ reason: first.reason, failedAttempt: first.failedAttempt });
                deadSegments += 1;
                if (!k.verified) throw k.error;
                if (deadSegments >= maxDeadSegments) {
                  throw new Error(`aborted after ${deadSegments} dead segments: ${first.reason}`);
                }
              } else {
                onStage?.('write-intermediate');
                await writeFileFn(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
              }
            }
          }
          if (!interruptedSignal) {
            logError(`[${iteration}.${round}] ${site.name} round done, load ${loadStart.map(round1)} → ${loadavg().map(round1)}`);
          }
        }
      }
    }
  } catch (error) {
    invocationError = error;
  } finally {
    signalTarget.off?.('SIGINT', onSignal);
    signalTarget.off?.('SIGTERM', onSignal);
    // L4: Close active segment cleanly (or K if interrupted) and verify K BEFORE verdict/writes.
    if (activeSegment) {
      const k = await closeActiveSegment({
        expectCloseReply: !interruptedSignal,
        reason: interruptedSignal ? `interrupted by ${interruptedSignal}` : null,
      });
      if (k.error && !invocationError) {
        invocationError = k.error;
      }
    }
    try {
      finalized = await finish({
        ledger,
        records,
        options,
        sites: openedSites,
        rounds,
        repeat,
        profileN,
        error: invocationError,
        writeFileFn,
        mkdirFn,
        onStage,
      });
    } catch (finishErr) {
      if (invocationError && finishErr !== invocationError) {
        attachReportError(invocationError, finishErr);
      } else if (!invocationError) {
        invocationError = finishErr;
      }
      process.exitCode = interruptExitCode ?? 1;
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
        logError(`origin verdict FAILED (#2897): foreign=${finalized.origin.foreign.join(' ')} residual=${finalized.origin.residual.join(' ')} gaps=${finalized.origin.gaps.length}`);
      }
      if (finalized.error) {
        logError(`invocation FAILED: ${finalized.error}`);
      }
      if (interruptExitCode !== null) {
        process.exitCode = interruptExitCode;
        finalized.exitCode = interruptExitCode;
      } else if (finalized.exitCode !== 0) {
        process.exitCode = 1;
      }
    } else if (invocationError) {
      logError(`invocation FAILED: ${invocationError?.message ?? invocationError}`);
      process.exitCode = interruptExitCode ?? 1;
    }
  }
  if (invocationError) throw invocationError;
  return finalized;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = process.exitCode ?? 1;
  });
}
