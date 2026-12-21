// Process-isolated supervisor for the action-speed benchmark (#4443, design §7).
// Contains NO Playwright import. Owns spawn, one timer per call, kill procedure K
// (including the browser's detached process group), and death verification.
import { execFileSync, fork } from 'node:child_process';

export const DEFAULT_DEADLINES = {
  open: 120_000,
  close: 30_000,
  contract: 60_000,
  killWait: 5_000,
};

/** Hard supervisor deadline for one attempt call (matches design §7). */
export const attemptDeadline = timeoutMs => 3 * timeoutMs + 60_000;

const STDERR_TAIL_BYTES = 4096;

/** Parses `ps -A -o pid=,ppid=,pgid=` into `{ pid, ppid, pgid }[]`. POSIX only. */
export function listProcesses() {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' });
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
      rows.push({ pid, ppid, pgid });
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

/** Default POSIX liveness probe. */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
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

const safeKill = (killFn, target, signal) => {
  try {
    killFn(target, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') {
      // Ignore unexpected errors here; verification step checks actual survival.
    }
  }
};

const defaultSleep = ms => new Promise(done => setTimeout(done, ms));

/**
 * Kill procedure K (design §7):
 * 1. SIGSTOP the worker so it cannot spawn more children.
 * 2. Snapshot its descendants (`ps -A -o pid=,ppid=,pgid=`) and merge recorded PIDs/groups.
 * 3. SIGKILL each recorded/descendant group and the worker's own group (never the supervisor's group).
 * 4. Wait up to `waitMs` for the worker exit event and for every recorded PID to be gone.
 * 5. Return `{ verified, survivingPids }`.
 */
export async function killProcessTree({
  workerPid,
  workerExited = Promise.resolve(),
  isWorkerExited = () => true,
  recordedPids = [],
  recordedGroups = [],
  psFn = listProcesses,
  killFn = sendSignal,
  aliveFn = isAlive,
  sleepFn = defaultSleep,
  nowFn = () => Date.now(),
  waitMs = DEFAULT_DEADLINES.killWait,
  supervisorPid = process.pid,
}) {
  // 1. Freeze worker so it cannot fork new children while we snapshot.
  if (workerPid && !isWorkerExited()) {
    safeKill(killFn, workerPid, 'SIGSTOP');
  }

  // 2. Snapshot descendants and combine with previously recorded PIDs/groups.
  let rows = [];
  try {
    rows = psFn() ?? [];
  } catch {
    rows = [];
  }
  const supervisorPgid = getSupervisorPgid(rows, supervisorPid);
  const pids = new Set(recordedPids.filter(pid => Number.isInteger(pid) && pid > 0 && pid !== supervisorPid));
  const groups = new Set(recordedGroups.filter(pgid => Number.isInteger(pgid) && pgid > 1 && pgid !== supervisorPgid));

  if (workerPid) {
    const desc = snapshotDescendants(workerPid, rows);
    for (const row of desc) {
      if (row.pid > 0 && row.pid !== supervisorPid) pids.add(row.pid);
      if (row.pgid > 1 && row.pgid !== supervisorPgid) groups.add(row.pgid);
    }
    const workerRow = rows.find(row => row.pid === workerPid);
    const workerPgid = workerRow?.pgid ?? workerPid;
    if (workerPgid > 1 && workerPgid !== supervisorPgid) {
      groups.add(workerPgid);
    }
  }

  // 3. SIGKILL every descendant/browser group and the worker's own group.
  for (const pgid of groups) {
    safeKill(killFn, -pgid, 'SIGKILL');
  }
  if (workerPid && workerPid !== supervisorPid && workerPid !== supervisorPgid) {
    safeKill(killFn, -workerPid, 'SIGKILL');
  }
  // Ensure worker PID itself is killed even if a fake/special setup didn't put it in its own group.
  if (workerPid && !isWorkerExited() && workerPid !== supervisorPid) {
    safeKill(killFn, workerPid, 'SIGKILL');
  }

  // 4. Wait up to `waitMs` for worker exit event AND all recorded PIDs to disappear.
  const deadline = nowFn() + waitMs;
  let exitDone = isWorkerExited();
  workerExited.then(() => { exitDone = true; }, () => { exitDone = true; });

  const surviving = () => {
    const alive = [];
    if (workerPid && !exitDone && aliveFn(workerPid)) alive.push(workerPid);
    for (const pid of pids) {
      if (pid === workerPid && exitDone) continue;
      if (aliveFn(pid)) alive.push(pid);
    }
    return alive;
  };

  while (nowFn() < deadline) {
    const rem = surviving();
    if (exitDone && rem.length === 0) {
      return { verified: true, survivingPids: [] };
    }
    await sleepFn(Math.min(10, Math.max(1, deadline - nowFn())));
  }

  // 5. Final check after wait expires.
  const remaining = surviving();
  if (!exitDone && workerPid && !remaining.includes(workerPid)) {
    remaining.push(workerPid);
  }
  return {
    verified: exitDone && remaining.length === 0,
    survivingPids: remaining,
  };
}

const defaultSpawnWorker = workerPath => fork(workerPath, [], {
  detached: true,
  stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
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
 * `call` never rejects and never hangs; any non-reply result means the caller must end the segment via K (L2).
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
  } = deps;

  const child = spawnWorker(workerPath);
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
   * Snapshots descendants of the worker right after `open` so the browser's detached
   * process group is recorded before any attempt can freeze or kill the worker (L9).
   */
  const snapshotGroups = () => {
    if (!child.pid) return { pids: [], groups: [] };
    let rows = [];
    try {
      rows = psFn() ?? [];
    } catch {
      rows = [];
    }
    const supervisorPgid = getSupervisorPgid(rows, supervisorPid);
    const desc = snapshotDescendants(child.pid, rows);
    const pids = [];
    const groups = new Set();
    for (const row of desc) {
      if (row.pid > 0 && row.pid !== supervisorPid) {
        recordedPids.add(row.pid);
        pids.push(row.pid);
      }
      if (row.pgid > 1 && row.pgid !== supervisorPgid && row.pgid !== child.pid) {
        recordedGroups.add(row.pgid);
        groups.add(row.pgid);
      }
    }
    // Also accept descendants that share worker's pgid when no separate pgid exists (reported separately if needed).
    if (groups.size === 0) {
      for (const row of desc) {
        if (row.pgid > 1 && row.pgid !== supervisorPgid) {
          recordedGroups.add(row.pgid);
          groups.add(row.pgid);
        }
      }
    }
    return { pids, groups: [...groups] };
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
      const result = await killProcessTree({
        workerPid: child.pid,
        workerExited,
        isWorkerExited: () => exited,
        recordedPids: [...recordedPids],
        recordedGroups: [...recordedGroups],
        psFn,
        killFn,
        aliveFn,
        sleepFn,
        nowFn,
        waitMs: killWaitMs,
        supervisorPid,
      });
      // L9: Ensure child handles cannot hold the supervisor CLI open even if K was unverified.
      releaseChildHandles(child);
      return {
        ...result,
        exit: exitInfo,
        stderrTail,
      };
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
