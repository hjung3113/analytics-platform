// Process-isolated supervisor for the action-speed benchmark (#4443, design §7).
// Contains NO Playwright import. Owns spawn, one timer per call, continuous browser-group
// ownership (pgidDir + stop.flag handshake), kill procedure K, reply validation hook,
// and zombie-aware OS death verification.
import { execFileSync, fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_DEADLINES = {
  open: 120_000,
  close: 30_000,
  contract: 60_000,
  killWait: 5_000,
  psTimeout: 2_000,
};

export const SIGNAL_EXIT_CODES = {
  SIGINT: 130,
  SIGTERM: 143,
  SIGHUP: 129,
};

/** Hard supervisor deadline for one attempt call (matches design §7). */
export const attemptDeadline = timeoutMs => 3 * timeoutMs + 60_000;

const STDERR_TAIL_BYTES = 4096;

/** Returns false when a `ps` row stat marks a zombie or dead process (Z, X, x). */
export const isRowLive = row => !(typeof row?.stat === 'string' && /^[ZXx]/.test(row.stat.trim()));

/** Parses the single state character from Linux `/proc/<pid>/stat` (safe when comm contains spaces or parens). */
export function parseProcStatState(content) {
  if (typeof content !== 'string') return null;
  const closeParen = content.lastIndexOf(')');
  if (closeParen < 0) return null;
  const rest = content.slice(closeParen + 1).trimStart();
  return rest.length > 0 ? rest[0] : null;
}

/**
 * Parses `ps -A -o pid= -o ppid= -o pgid= -o stat= -o lstart=` into `{ pid, ppid, pgid, stat, start }[]`.
 * Uses repeated `-o` flags to avoid procps comma-list personality ambiguity (C14) and a hard timeout (C2).
 */
export function listProcesses({ timeoutMs = DEFAULT_DEADLINES.psTimeout } = {}) {
  const out = execFileSync(
    'ps',
    ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'stat=', '-o', 'lstart='],
    { encoding: 'utf8', timeout: Math.max(100, timeoutMs) },
  );
  const rows = [];
  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const pgid = Number(parts[2]);
    if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid)) {
      rows.push({
        pid,
        ppid,
        pgid,
        stat: parts.length >= 4 ? parts[3] : null,
        start: parts.length >= 5 ? parts.slice(4).join(' ') : null,
      });
    }
  }
  return rows;
}

/** Collects all descendants of `rootPid` from a `ps` row snapshot. */
export function snapshotDescendants(rootPid, rows) {
  const byParent = new Map();
  for (const row of rows) {
    let list = byParent.get(row.ppid);
    if (!list) { list = []; byParent.set(row.ppid, list); }
    list.push(row);
  }
  const seen = new Set([rootPid]);
  const out = [];
  const stack = [rootPid];
  while (stack.length) {
    const parent = stack.pop();
    const children = byParent.get(parent);
    if (!children) continue;
    for (const child of children) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      stack.push(child.pid);
    }
  }
  return out;
}

/**
 * Zombie-aware POSIX liveness probe (C14).
 * - `ESRCH` -> dead (`false`).
 * - `EPERM` -> alive (`true`).
 * - Linux: inspects `/proc/<pid>/stat` state; treats `Z`, `X`, `x` and `ENOENT` as dead.
 * - Other POSIX (macOS/BSD): inspects `ps -o stat= -p <pid>`; treats `Z*`, `X*`, and empty exit-1 as dead.
 */
export function isAlive(pid, deps = {}) {
  const {
    platform = process.platform,
    killFn = (target, sig) => process.kill(target, sig),
    readFileFn = (path, enc) => readFileSync(path, enc),
    execFileFn = (cmd, args, opts) => execFileSync(cmd, args, opts),
  } = deps;

  try {
    killFn(pid, 0);
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    return error?.code === 'EPERM';
  }

  if (platform === 'linux') {
    try {
      const stat = readFileFn(`/proc/${pid}/stat`, 'utf8');
      const state = parseProcStatState(stat);
      if (state === null) return true;
      return !/^[ZXx]$/.test(state);
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      return true;
    }
  }

  try {
    const out = String(execFileFn('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 1_000 }) ?? '').trim();
    if (!out) return false;
    return !/^[ZXx]/.test(out);
  } catch (error) {
    if (error?.status === 1 && !String(error?.stdout ?? '').trim()) return false;
    return true;
  }
}

/** Default POSIX signal sender; ignores ESRCH (already gone). */
export function sendSignal(target, signal) {
  try {
    process.kill(target, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

const getSupervisorPgid = (rows, supervisorPid = process.pid) => {
  const self = rows.find(row => row.pid === supervisorPid);
  return self ? self.pgid : null;
};

const readRegisteredPgids = pgidDir => {
  if (!pgidDir || !existsSync(pgidDir)) return { pgids: [], error: null };
  try {
    const pgids = [];
    for (const name of readdirSync(pgidDir)) {
      const n = Number(name);
      if (Number.isInteger(n) && n > 1) pgids.push(n);
    }
    return { pgids, error: null };
  } catch (error) {
    if (error?.code === 'ENOENT') return { pgids: [], error: null };
    return { pgids: [], error: `pgidDir read failed: ${error?.message ?? error}` };
  }
};

const safeKill = (killFn, target, signal, signalErrors = null) => {
  try {
    killFn(target, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH' && signalErrors) {
      signalErrors.push({ target, signal, code: error?.code ?? null, message: String(error?.message ?? error) });
    }
  }
};

const isGroupRecycled = (pgid, rows, recordedGroupsMeta) => {
  const meta = recordedGroupsMeta?.get?.(pgid);
  if (!meta?.leaderStart) return false;
  const leader = rows.find(row => row.pid === pgid && isRowLive(row));
  if (!leader || !leader.start) return false;
  return leader.start !== meta.leaderStart;
};

const isPidRecycled = (pid, rows, recordedPidsMeta) => {
  const meta = recordedPidsMeta?.get?.(pid);
  if (!meta?.start) return false;
  const row = rows.find(item => item.pid === pid && isRowLive(item));
  if (!row || !row.start) return false;
  return row.start !== meta.start;
};

const runInventory = (psFn, timeoutMs) => {
  try {
    const rows = psFn({ timeoutMs });
    if (!Array.isArray(rows)) {
      return { rows: [], error: 'process inventory returned non-array' };
    }
    return { rows, error: null };
  } catch (error) {
    return { rows: [], error: `process inventory failed: ${error?.message ?? error}` };
  }
};

const defaultSleep = ms => new Promise(done => setTimeout(done, ms));

/**
 * Kill procedure K (design §7, C2, C14):
 * 1. Write `stopFlag` (prevents any in-flight `launch-browser.sh` wrapper from exec'ing Chromium).
 * 2. SIGSTOP the worker so it cannot spawn more children.
 * 3. Take a bounded `ps` snapshot and read `pgidDir`, failing loudly if inventory fails.
 * 4. Merge recorded PIDs/groups (skipping recycled PGIDs whose leader start changed) and SIGKILL them
 *    plus the worker's own group (never the supervisor's group). Record non-ESRCH signal errors.
 * 5. Verify worker exit, all live non-zombie tracked PIDs, AND all live non-zombie members of owned groups.
 * 6. Return `{ verified, survivingPids, error }`.
 */
export async function killProcessTree({
  workerPid,
  workerExited = Promise.resolve(),
  isWorkerExited = () => true,
  recordedPids = [],
  recordedGroups = [],
  recordedPidsMeta = new Map(),
  recordedGroupsMeta = new Map(),
  pgidDir = null,
  stopFlag = null,
  psFn = listProcesses,
  killFn = sendSignal,
  aliveFn = isAlive,
  sleepFn = defaultSleep,
  nowFn = () => Date.now(),
  waitMs = DEFAULT_DEADLINES.killWait,
  supervisorPid = process.pid,
}) {
  // 1. Disallow any pending browser launcher wrapper from exec'ing Chromium.
  if (stopFlag) {
    try {
      writeFileSync(stopFlag, '1');
    } catch { /* best-effort; SIGSTOP + ps + verification still run */ }
  }

  // 2. Freeze worker so it cannot fork new children while we snapshot.
  if (workerPid && !isWorkerExited()) {
    safeKill(killFn, workerPid, 'SIGSTOP');
  }

  const deadline = nowFn() + waitMs;
  const signalErrors = [];
  let inventoryError = null;

  // 3. Bounded process inventory + pre-open pgidDir registrations.
  const firstInv = runInventory(psFn, Math.min(DEFAULT_DEADLINES.psTimeout, Math.max(100, waitMs)));
  if (firstInv.error) inventoryError = firstInv.error;
  const rows = firstInv.rows;
  const reg = readRegisteredPgids(pgidDir);
  if (reg.error && !inventoryError) inventoryError = reg.error;

  const supervisorPgid = getSupervisorPgid(rows, supervisorPid);
  const pids = new Set(recordedPids.filter(pid => Number.isInteger(pid) && pid > 0 && pid !== supervisorPid));
  const candidateGroups = new Set([
    ...recordedGroups,
    ...reg.pgids,
  ].filter(pgid => Number.isInteger(pgid) && pgid > 1 && pgid !== supervisorPgid));

  if (workerPid) {
    const desc = snapshotDescendants(workerPid, rows);
    for (const row of desc) {
      if (row.pid > 0 && row.pid !== supervisorPid) {
        pids.add(row.pid);
        if (row.start && !recordedPidsMeta.has(row.pid)) {
          recordedPidsMeta.set(row.pid, { start: row.start, pgid: row.pgid });
        }
      }
      if (row.pgid > 1 && row.pgid !== supervisorPgid) {
        candidateGroups.add(row.pgid);
      }
    }
    const workerRow = rows.find(row => row.pid === workerPid);
    const workerPgid = workerRow?.pgid ?? workerPid;
    if (workerPgid > 1 && workerPgid !== supervisorPgid) {
      candidateGroups.add(workerPgid);
    }
  }

  // Filter out recycled PGIDs whose leader start timestamp changed since we recorded ownership.
  const groups = new Set();
  for (const pgid of candidateGroups) {
    if (isGroupRecycled(pgid, rows, recordedGroupsMeta)) continue;
    groups.add(pgid);
    const leader = rows.find(row => row.pid === pgid && isRowLive(row));
    if (leader?.start && !recordedGroupsMeta.has(pgid)) {
      recordedGroupsMeta.set(pgid, { leaderStart: leader.start });
    }
  }

  // Also include any live non-zombie member of an owned group (even if reparented before snapshot).
  for (const row of rows) {
    if (row.pid > 0 && row.pid !== supervisorPid && groups.has(row.pgid) && isRowLive(row)) {
      pids.add(row.pid);
    }
  }

  // 4. SIGKILL every owned group and the worker's own group.
  for (const pgid of groups) {
    safeKill(killFn, -pgid, 'SIGKILL', signalErrors);
  }
  if (workerPid && workerPid !== supervisorPid && workerPid !== supervisorPgid) {
    safeKill(killFn, -workerPid, 'SIGKILL', signalErrors);
  }
  if (workerPid && !isWorkerExited() && workerPid !== supervisorPid) {
    safeKill(killFn, workerPid, 'SIGKILL', signalErrors);
  }

  // 5. Wait up to `waitMs` for worker exit AND all owned PIDs/group members to be gone (non-zombie).
  let exitDone = isWorkerExited();
  workerExited.then(() => { exitDone = true; }, () => { exitDone = true; });

  const checkSurviving = (snapRows) => {
    const byPid = new Map();
    for (const row of snapRows) byPid.set(row.pid, row);
    const alive = new Set();

    const checkOne = pid => {
      if (!Number.isInteger(pid) || pid <= 0 || pid === supervisorPid) return;
      const row = byPid.get(pid);
      if (row) {
        if (!isRowLive(row)) return; // zombie / dead process
        if (isPidRecycled(pid, snapRows, recordedPidsMeta)) return;
      }
      if (aliveFn(pid)) alive.add(pid);
    };

    if (workerPid && !exitDone) checkOne(workerPid);
    for (const pid of pids) {
      if (pid === workerPid && exitDone) continue;
      checkOne(pid);
    }
    // Check EVERY live non-zombie member currently belonging to an owned group (catches reparented renderers).
    for (const row of snapRows) {
      if (row.pid <= 0 || row.pid === supervisorPid) continue;
      if (!groups.has(row.pgid)) continue;
      if (isGroupRecycled(row.pgid, snapRows, recordedGroupsMeta)) continue;
      if (!isRowLive(row)) continue;
      if (aliveFn(row.pid)) alive.add(row.pid);
    }
    return [...alive];
  };

  let latestRows = rows;
  let remaining = checkSurviving(latestRows);

  while (!inventoryError && nowFn() < deadline) {
    if (exitDone && remaining.length === 0) {
      return { verified: true, survivingPids: [], error: null, signalErrors };
    }
    await sleepFn(Math.min(10, Math.max(1, deadline - nowFn())));
    const inv = runInventory(psFn, Math.min(DEFAULT_DEADLINES.psTimeout, Math.max(100, deadline - nowFn())));
    if (inv.error) {
      inventoryError = inv.error;
      break;
    }
    latestRows = inv.rows;
    remaining = checkSurviving(latestRows);
  }

  if (!exitDone && workerPid && !remaining.includes(workerPid)) {
    const workerRow = latestRows.find(row => row.pid === workerPid);
    if (!workerRow || isRowLive(workerRow)) remaining.push(workerPid);
  }

  const verified = !inventoryError && exitDone && remaining.length === 0;
  const parts = [];
  if (inventoryError) parts.push(inventoryError);
  if (signalErrors.length) {
    parts.push(`signal errors: ${signalErrors.map(e => `${e.signal}(${e.target})=${e.code ?? e.message}`).join(', ')}`);
  }
  return {
    verified,
    survivingPids: remaining,
    error: parts.length ? parts.join('; ') : null,
    signalErrors,
  };
}

const defaultSpawnWorker = (workerPath, extraEnv = {}) => fork(workerPath, [], {
  detached: true,
  stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  env: { ...process.env, ...extraEnv },
});

const releaseChildHandles = child => {
  try {
    if (child.connected) child.disconnect?.();
  } catch { /* ignore */ }
  try { child.stderr?.destroy?.(); } catch { /* ignore */ }
  try { child.stdout?.destroy?.(); } catch { /* ignore */ }
  try { child.stdin?.destroy?.(); } catch { /* ignore */ }
  try { child.unref?.(); } catch { /* ignore */ }
};

/**
 * Opens one isolated worker segment (`{ call, snapshotGroups, end, number }`).
 * Listeners for `message`, `exit`, `error`, and `stderr` are attached at spawn (L1).
 * `call` never rejects and never hangs; any non-reply (including reply schema validation failure)
 * means the caller must record the gap and end the segment via K before any report I/O (L2, C10, C12).
 */
export function openSegment(workerPath, deps = {}) {
  const {
    spawnWorker = defaultSpawnWorker,
    psFn = listProcesses,
    killFn = sendSignal,
    aliveFn = isAlive,
    sleepFn = defaultSleep,
    nowFn = () => Date.now(),
    killWaitMs = DEFAULT_DEADLINES.killWait,
    number = 1,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = id => clearTimeout(id),
    supervisorPid = process.pid,
    validateReply = null,
    controlDir = true,
  } = deps;

  let segDir = null;
  let pgidDir = null;
  let stopFlag = null;
  const segEnv = {};
  if (controlDir) {
    segDir = mkdtempSync(join(tmpdir(), 'ap-bench-seg-'));
    pgidDir = join(segDir, 'pgids');
    stopFlag = join(segDir, 'stop.flag');
    mkdirSync(pgidDir, { recursive: true });
    segEnv.AP_BENCH_PGID_DIR = pgidDir;
    segEnv.AP_BENCH_STOP_FLAG = stopFlag;
  }

  const child = spawnWorker(workerPath, segEnv);
  let stderrTail = '';
  let exitInfo = null;
  let exited = false;
  let endPromise = null;
  let nextId = 1;
  let pending = null;
  let resolveExit;
  const workerExited = new Promise(done => { resolveExit = done; });
  const recordedPids = new Set();
  const recordedGroups = new Set();
  const recordedPidsMeta = new Map();
  const recordedGroupsMeta = new Map();

  const appendStderr = chunk => {
    stderrTail += String(chunk);
    if (stderrTail.length > STDERR_TAIL_BYTES) {
      stderrTail = stderrTail.slice(-STDERR_TAIL_BYTES);
    }
  };

  const finishPending = outcome => {
    if (!pending) return;
    const current = pending;
    pending = null;
    if (current.timer !== null) {
      clearTimer(current.timer);
      current.timer = null;
    }
    current.resolve(outcome);
  };

  // L1: Attach every listener at spawn before any request is sent.
  child.stderr?.on?.('data', appendStderr);

  child.on('message', message => {
    if (!message || typeof message !== 'object') {
      if (pending) {
        finishPending({
          failed: 'protocol',
          error: { message: 'malformed non-object worker message' },
          phase: pending.phase,
          lastStatus: pending.lastStatus,
          exit: exitInfo,
          stderrTail,
        });
      }
      return;
    }
    if (message.type === 'phase') {
      if (pending && (message.attemptId == null || pending.attemptId == null || message.attemptId === pending.attemptId)) {
        if (typeof message.phase === 'string') pending.phase = message.phase;
        if (message.lastStatus !== undefined) pending.lastStatus = message.lastStatus;
      }
      return;
    }
    // L2 / F7: Drop replies with unknown or closed IDs silently.
    if (!pending || typeof message.id !== 'number' || message.id !== pending.id) {
      return;
    }
    if (message.ok === true) {
      if (validateReply) {
        let validationError = null;
        try {
          validationError = validateReply(pending.op, message.value, pending.args);
        } catch (err) {
          validationError = err?.message ?? String(err);
        }
        if (validationError) {
          finishPending({
            failed: 'protocol',
            error: { message: `invalid ${pending.op} reply: ${validationError}` },
            phase: pending.phase,
            lastStatus: pending.lastStatus,
            exit: exitInfo,
            stderrTail,
          });
          return;
        }
      }
      finishPending({ reply: message.value });
    } else if (message.ok === false) {
      finishPending({
        failed: 'error',
        error: message.error ?? { message: 'worker returned error without details' },
        phase: pending.phase,
        lastStatus: pending.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    } else {
      finishPending({
        failed: 'protocol',
        error: { message: 'malformed worker reply (missing boolean ok)' },
        phase: pending.phase,
        lastStatus: pending.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    }
  });

  child.on('error', error => {
    appendStderr(`\n[spawn error] ${error?.message ?? error}`);
    if (!exitInfo) exitInfo = { code: null, signal: null, error: String(error?.message ?? error) };
    if (pending) {
      finishPending({
        failed: 'exit',
        phase: pending.phase,
        lastStatus: pending.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    }
  });

  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
    resolveExit(exitInfo);
    if (pending) {
      finishPending({
        failed: 'exit',
        phase: pending.phase,
        lastStatus: pending.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    }
  });

  /**
   * Snapshots detached browser process groups after `open` (L9, C2).
   * Never falls back to the worker's own process group, and records leader start times
   * so K cannot kill a recycled PGID.
   */
  const snapshotGroups = () => {
    if (!child.pid) return { pids: [], groups: [], error: null };
    const inv = runInventory(psFn, DEFAULT_DEADLINES.psTimeout);
    const reg = readRegisteredPgids(pgidDir);
    const error = inv.error ?? reg.error;
    const rows = inv.rows;
    const supervisorPgid = getSupervisorPgid(rows, supervisorPid);
    const desc = snapshotDescendants(child.pid, rows);
    const pids = [];
    const groups = new Set();
    for (const row of desc) {
      if (row.pid > 0 && row.pid !== supervisorPid) {
        recordedPids.add(row.pid);
        if (row.start && !recordedPidsMeta.has(row.pid)) {
          recordedPidsMeta.set(row.pid, { start: row.start, pgid: row.pgid });
        }
        pids.push(row.pid);
      }
      if (row.pgid > 1 && row.pgid !== supervisorPgid && row.pgid !== child.pid) {
        recordedGroups.add(row.pgid);
        groups.add(row.pgid);
      }
    }
    for (const pgid of reg.pgids) {
      if (pgid > 1 && pgid !== supervisorPgid && pgid !== child.pid) {
        recordedGroups.add(pgid);
        groups.add(pgid);
      }
    }
    for (const pgid of groups) {
      const leader = rows.find(row => row.pid === pgid && isRowLive(row));
      if (leader?.start && !recordedGroupsMeta.has(pgid)) {
        recordedGroupsMeta.set(pgid, { leaderStart: leader.start });
      }
    }
    return { pids, groups: [...groups], error };
  };

  /**
   * Sends one request and waits for reply, exit, or deadline. Never rejects and never hangs.
   */
  const call = (op, args, deadlineMs) => new Promise(resolveCall => {
    if (exited || endPromise) {
      resolveCall({
        failed: 'exit',
        phase: op,
        lastStatus: null,
        exit: exitInfo ?? { code: null, signal: null },
        stderrTail,
      });
      return;
    }
    if (pending) {
      resolveCall({
        failed: 'protocol',
        error: { message: `overlapping worker call (${op} while ${pending.op} pending)` },
        phase: op,
        lastStatus: null,
        exit: exitInfo,
        stderrTail,
      });
      return;
    }
    const id = nextId++;
    const state = {
      id,
      op,
      args,
      attemptId: args?.attemptId ?? null,
      phase: op,
      lastStatus: null,
      timer: null,
      resolve: resolveCall,
    };
    pending = state;
    // L1: Arm the deadline timer BEFORE calling send().
    state.timer = setTimer(() => {
      finishPending({
        failed: 'deadline',
        phase: state.phase,
        lastStatus: state.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    }, Math.max(0, deadlineMs));

    try {
      const sent = child.send({ id, op, args });
      if (sent === false) {
        // Node may still deliver if buffered; leave pending until reply/exit/deadline.
      }
    } catch (error) {
      finishPending({
        failed: 'error',
        error: { name: error?.name ?? 'Error', message: String(error?.message ?? error) },
        phase: state.phase,
        lastStatus: state.lastStatus,
        exit: exitInfo,
        stderrTail,
      });
    }
  });

  /** Ends the segment through kill procedure K (idempotent). Releases child handles before returning (L9). */
  const end = () => {
    if (endPromise) return endPromise;
    endPromise = (async () => {
      if (pending) {
        finishPending({
          failed: 'exit',
          phase: pending.phase,
          lastStatus: pending.lastStatus,
          exit: exitInfo ?? { code: null, signal: null },
          stderrTail,
        });
      }
      try {
        const result = await killProcessTree({
          workerPid: child.pid,
          workerExited,
          isWorkerExited: () => exited,
          recordedPids: [...recordedPids],
          recordedGroups: [...recordedGroups],
          recordedPidsMeta,
          recordedGroupsMeta,
          pgidDir,
          stopFlag,
          psFn,
          killFn,
          aliveFn,
          sleepFn,
          nowFn,
          waitMs: killWaitMs,
          supervisorPid,
        });
        return {
          ...result,
          exit: exitInfo,
          stderrTail,
        };
      } finally {
        // L9: Ensure child handles cannot hold the supervisor CLI open even if K was unverified.
        releaseChildHandles(child);
        if (segDir) {
          try { rmSync(segDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    })();
    return endPromise;
  };

  return {
    number,
    pid: child.pid,
    call,
    snapshotGroups,
    end,
    get recordedGroups() { return [...recordedGroups]; },
    get recordedPids() { return [...recordedPids]; },
    get stderrTail() { return stderrTail; },
    get exitInfo() { return exitInfo; },
    get ended() { return endPromise !== null; },
  };
}
