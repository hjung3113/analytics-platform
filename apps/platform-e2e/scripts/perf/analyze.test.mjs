// Unit tests for the pure trace analyzer (#4443).
// Every fixture in ./fixtures/ is recorded from real Chromium on a synthetic page and modified only by named transforms.
// Run: node --test apps/platform-e2e/scripts/perf/analyze.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { IncompleteRecording, analyze, clip, hasOpenWork, resolveWindow } from './analyze.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const loadFixture = name => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8'));

// Named transforms applied to recorded Chromium fixtures (never hand-shaped events).
const clone = recording => ({ events: recording.events.map(e => ({ ...e })), meta: { ...recording.meta } });
const drop = (recording, predicate) => {
  const next = clone(recording);
  next.events = next.events.filter(e => !predicate(e));
  return next;
};
const shift = (recording, predicate, deltaUs) => {
  const next = clone(recording);
  next.events = next.events.map(e => (predicate(e) ? { ...e, ts: e.ts + deltaUs } : e));
  return next;
};
const truncateAfter = (recording, cutoffTs) => drop(recording, e => e.ts > cutoffTs);
const append = (recording, extraEvents) => {
  const next = clone(recording);
  next.events.push(...extraEvents);
  return next;
};

const discreteFixture = loadFixture('discrete');
const windowFixture = loadFixture('window');
const continuousFixture = loadFixture('continuous');
const navFixture = loadFixture('nav');

const discreteAction = { id: 'synthetic.discrete', kind: 'discrete', done: { role: 'text' } };
const settleAction = { id: 'synthetic.discrete', kind: 'discrete', done: 'settle' };
const windowAction = { id: 'synthetic.window', kind: 'window', windowMs: 200 };
const continuousAction = { id: 'synthetic.continuous', kind: 'continuous' };
const navAction = { id: 'synthetic.nav', kind: 'nav', nav: true, done: 'settle' };

// --- Acceptance #2: single clip, tail invariance, head boundary, additivity ---

test('tail invariance: removing or adding non-ap: events after end leaves the analyzed record identical', () => {
  const base = analyze(discreteFixture, discreteAction);
  const win = resolveWindow(discreteFixture, discreteAction);

  const tailDropped = drop(discreteFixture, e => !e.name.startsWith('ap:') && e.ts > win.end);
  assert.deepEqual(analyze(tailDropped, discreteAction), base);

  // Clone real recorded events from inside W and shift them strictly past win.end.
  const sampleTask = discreteFixture.events.find(e => e.name === 'RunTask' && e.ph === 'X' && win.onMain(e));
  const sampleShift = discreteFixture.events.find(e => e.name === 'LayoutShift' && win.onMain(e));
  const sampleCommit = discreteFixture.events.find(e => e.name === 'Commit' && e.ph === 'X' && win.onMain(e));
  const tailAdded = append(discreteFixture, [
    { ...sampleTask, ts: win.end + 5_000, dur: 40_000 },
    { ...sampleShift, ts: win.end + 10_000 },
    { ...sampleCommit, ts: win.end + 20_000, dur: 500 },
  ]);
  assert.deepEqual(analyze(tailAdded, discreteAction), base);
});

test('tail: a later ap:change before quiet moves end or throws IncompleteRecording', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const doneMark = win.marks.find(m => m.name === 'ap:done');
  const changeMark = win.marks.find(m => m.name === 'ap:change');

  // Shift a copy of ap:change to +100 ms after ap:done (still >= 300 ms before ap:stop).
  const lateOk = append(discreteFixture, [{ ...changeMark, ts: doneMark.ts + 100_000 }]);
  const resultLate = analyze(lateOk, discreteAction);
  assert.ok(resultLate.done > analyze(discreteFixture, discreteAction).done);

  // Shift a copy of ap:change to +450 ms after ap:done (< 300 ms before ap:stop) -> throws SHORT_QUIET.
  const lateTooClose = append(discreteFixture, [{ ...changeMark, ts: doneMark.ts + 450_000 }]);
  assert.throws(
    () => analyze(lateTooClose, discreteAction),
    err => err instanceof IncompleteRecording && err.code === 'SHORT_QUIET',
  );
});

test('head boundary: nothing at or before start counts; a span crossing start counts only its inside part', () => {
  const win = resolveWindow(windowFixture, windowAction);
  const taskSample = windowFixture.events.find(e => e.name === 'RunTask' && e.ph === 'X' && win.onMain(e));
  const shiftSample = discreteFixture.events.find(e => e.name === 'LayoutShift');

  // Exact instant at start is excluded; strictly inside is included.
  assert.equal(clip(win, { kind: 'instant', ts: win.start }), null);
  assert.equal(clip(win, { kind: 'instant', ts: win.start - 1 }), null);
  assert.deepEqual(clip(win, { kind: 'instant', ts: win.start + 1 }), { ts: win.start + 1 });

  // Span ending exactly at start contributes nothing; span crossing start contributes only inside part.
  assert.equal(clip(win, { kind: 'span', start: win.start - 20_000, end: win.start }), null);
  const cross = clip(win, { kind: 'span', start: win.start - 15_000, end: win.start + 10_000 });
  assert.deepEqual(cross, { lo: win.start, hi: win.start + 10_000, dur: 10_000 });

  // End-to-end through analyze: add a RunTask and LayoutShift at/before start -> busy & shift unchanged.
  const base = analyze(windowFixture, windowAction);
  const withHeadNoise = append(windowFixture, [
    { ...taskSample, ts: win.start - 10_000, dur: 10_000 },
    { ...shiftSample, pid: win.pid, tid: win.tid, ts: win.start },
  ]);
  const noisy = analyze(withHeadNoise, windowAction);
  assert.equal(noisy.busy, base.busy);
  assert.equal(noisy.shift, base.shift);

  // Add a RunTask crossing start by 12 ms -> busy increases by exactly 12 ms (rounded 0.1 ms).
  const withCrossing = append(windowFixture, [
    { ...taskSample, ts: win.start - 20_000, dur: 32_000 },
  ]);
  const crossed = analyze(withCrossing, windowAction);
  assert.ok(Math.abs((crossed.busy - base.busy) - 12) <= 0.11, `expected +12 ms, got ${crossed.busy - base.busy}`);
});

test('additivity: for any split m in W, span metrics over [start, m] + [m, end] equal W', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const m = Math.round((win.start + win.end) / 2);
  const left = { ...win, end: m };
  const right = { ...win, start: m };

  // Check every RunTask, timer lifetime, and request lifetime directly via clip().
  const tasks = discreteFixture.events.filter(e => e.name === 'RunTask' && e.ph === 'X' && win.onMain(e));
  const sumSpan = w => tasks.reduce((acc, e) => acc + (clip(w, { kind: 'span', start: e.ts, end: e.ts + e.dur })?.dur ?? 0), 0);
  assert.equal(sumSpan(left) + sumSpan(right), sumSpan(win));

  // Instant metrics partition strictly into (start, m] and (m, end].
  const commits = win.commits;
  const countInstant = w => commits.reduce((acc, c) => acc + (clip(w, { kind: 'instant', ts: c.ts + c.dur }) ? 1 : 0), 0);
  assert.equal(countInstant(left) + countInstant(right), countInstant(win));

  // End-to-end analyze() additivity on windowFixture split at m = 100 ms.
  const full = analyze(windowFixture, { id: 'w', kind: 'window', windowMs: 200 });
  const firstHalf = analyze(windowFixture, { id: 'w1', kind: 'window', windowMs: 100 });
  const t0 = windowFixture.events.find(e => e.name === 'ap:t0');
  const shiftedSecond = shift(windowFixture, e => e.name === 'ap:t0', 100_000);
  // Ensure ap:rec remains >= 350 ms before shifted ap:t0 (it is already -384.5 ms, shifting t0 forward makes margin larger).
  assert.ok(t0.ts + 100_000 - shiftedSecond.events.find(e => e.name === 'ap:rec').ts >= 350_000);
  const secondHalf = analyze(shiftedSecond, { id: 'w2', kind: 'window', windowMs: 100 });
  assert.ok(Math.abs((firstHalf.busy + secondHalf.busy) - full.busy) <= 0.11, `busy ${firstHalf.busy} + ${secondHalf.busy} vs ${full.busy}`);
  assert.equal(firstHalf.frames + secondHalf.frames, full.frames);
  assert.equal(firstHalf.changes + secondHalf.changes, full.changes);
});

// --- Acceptance #4: every IncompleteRecording precondition throws ---

test('each IncompleteRecording precondition removed one at a time throws', () => {
  const cases = [
    ['DATA_LOSS', () => ({ ...clone(discreteFixture), meta: { ...discreteFixture.meta, dataLossOccurred: true } }), discreteAction],
    ['MISSING_T0', () => drop(discreteFixture, e => e.name === 'ap:t0'), discreteAction],
    ['MISSING_STOP', () => drop(discreteFixture, e => e.name === 'ap:stop'), discreteAction],
    ['MISSING_REC', () => drop(discreteFixture, e => e.name === 'ap:rec'), discreteAction],
    ['SHORT_PRE_INPUT', () => shift(discreteFixture, e => e.name === 'ap:rec', 150_000), discreteAction],
    ['MISSING_DONE', () => drop(discreteFixture, e => e.name === 'ap:done'), discreteAction],
    ['MISSING_CLOSED', () => drop(continuousFixture, e => e.name === 'ap:closed'), continuousAction],
    ['SHORT_QUIET', () => {
      const done = discreteFixture.events.find(e => e.name === 'ap:done');
      const stop = discreteFixture.events.find(e => e.name === 'ap:stop');
      return shift(discreteFixture, e => e.name === 'ap:stop', (done.ts + 100_000) - stop.ts);
    }, discreteAction],
    ['COMMIT_AFTER_STOP', () => {
      const win = resolveWindow(discreteFixture, discreteAction);
      const done = discreteFixture.events.find(e => e.name === 'ap:done');
      const endCommit = win.commits.find(c => c.ts >= done.ts);
      return shift(discreteFixture, e => e.name === 'Commit' && e.ph === 'X' && win.onMain(e) && e.ts >= done.ts, (win.stopTs + 5_000) - endCommit.ts);
    }, discreteAction],
    ['STOP_BEFORE_END', () => {
      const t0 = windowFixture.events.find(e => e.name === 'ap:t0');
      const stop = windowFixture.events.find(e => e.name === 'ap:stop');
      return shift(windowFixture, e => e.name === 'ap:stop', (t0.ts + 100_000) - stop.ts);
    }, windowAction],
    ['MISSING_COMMIT', () => {
      const done = discreteFixture.events.find(e => e.name === 'ap:done');
      return drop(discreteFixture, e => e.name === 'Commit' && e.ts >= done.ts);
    }, discreteAction],
  ];

  for (const [expectedCode, makeBad, action] of cases) {
    assert.throws(
      () => analyze(makeBad(), action),
      err => err instanceof IncompleteRecording && err.code === expectedCode,
      `expected IncompleteRecording(${expectedCode})`,
    );
  }

  // Truncating the trace before ap:stop fails with MISSING_STOP.
  const win = resolveWindow(discreteFixture, discreteAction);
  assert.throws(
    () => analyze(truncateAfter(discreteFixture, win.end + 10_000), discreteAction),
    err => err instanceof IncompleteRecording && err.code === 'MISSING_STOP',
  );
});

// --- FINAL11–19 cases as named transforms on recorded fixtures ---

test('FINAL19 C3: cancelled timer removed after window end is pendingAtEnd and invariant to tail removal', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const cancelledInstall = discreteFixture.events.find(e => e.name === 'TimerInstall' && e.args?.data?.timeout === 350);
  assert.ok(cancelledInstall, 'fixture must record 350 ms timer install');
  const removeEvent = discreteFixture.events.find(e => e.name === 'TimerRemove' && e.args?.data?.timerId === cancelledInstall.args.data.timerId);
  assert.ok(removeEvent && removeEvent.ts > win.end, 'fixture must record TimerRemove after win.end');

  const withRemove = analyze(discreteFixture, discreteAction);
  const withoutRemove = analyze(drop(discreteFixture, e => e.name === 'TimerRemove' && e.args?.data?.timerId === cancelledInstall.args.data.timerId), discreteAction);
  assert.equal(withRemove.pendingAtEnd.timers, withoutRemove.pendingAtEnd.timers);
  assert.ok(withRemove.pendingAtEnd.timers >= 1);
  assert.equal(withRemove.mockTimerMs, withoutRemove.mockTimerMs);
  assert.equal(withRemove.mockWait, withoutRemove.mockWait);
});

test('FINAL19 C3: timer firing inside W without an install in the recording is counted as unknownStart', () => {
  const install80 = discreteFixture.events.find(e => e.name === 'TimerInstall' && e.args?.data?.timeout === 80);
  assert.ok(install80);
  const withoutInstall = drop(discreteFixture, e => e.name === 'TimerInstall' && e.args?.data?.timerId === install80.args.data.timerId);
  const result = analyze(withoutInstall, discreteAction);
  assert.ok(result.unknownStart.timers >= 1);
});

test('FINAL19 C2: ResourceFinish moved past window end becomes pendingAtEnd with zero completed bytes in W', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const finish = discreteFixture.events.find(e => e.name === 'ResourceFinish');
  assert.ok(finish && finish.ts <= win.end);

  const movedPastEnd = shift(discreteFixture, e => e.name === 'ResourceFinish', (win.end + 50_000) - finish.ts);
  const pendingResult = analyze(movedPastEnd, discreteAction);
  assert.equal(pendingResult.pendingAtEnd.requests, 1);
  assert.equal(pendingResult.kb, 0);

  // Dropping that post-end ResourceFinish produces the exact same result (tail invariant).
  const droppedResult = analyze(drop(discreteFixture, e => e.name === 'ResourceFinish'), discreteAction);
  assert.deepEqual(droppedResult, pendingResult);
});

test('FINAL11 C2: fixed window ignores a later ap:change past windowMs', () => {
  const base = analyze(windowFixture, windowAction);
  assert.equal(base.done, 200);
  assert.equal(base.changes, 0); // the synthetic window fixture marks ap:change at +245 ms
  const withoutLateChange = drop(windowFixture, e => e.name === 'ap:change');
  assert.deepEqual(analyze(withoutLateChange, windowAction), base);
});

test('FINAL19 C2: continuous action ends at exact ap:closed and ignores trailing commits', () => {
  const base = analyze(continuousFixture, continuousAction);
  const win = resolveWindow(continuousFixture, continuousAction);
  const trailingCommits = continuousFixture.events.filter(e => e.name === 'Commit' && e.ph === 'X' && win.onMain(e) && e.ts + e.dur > win.end);
  assert.ok(trailingCommits.length > 0, 'fixture should have commits after ap:closed');
  const trimmed = drop(continuousFixture, e => e.name === 'Commit' && e.ts + (e.dur ?? 0) > win.end);
  assert.deepEqual(analyze(trimmed, continuousAction), base);
});

test('nav fixture analyzes from navigationStart (ap:t0 startTime=0) without requiring ap:rec', () => {
  const result = analyze(navFixture, navAction);
  assert.ok(result.done > 0);
  assert.ok(result.first !== null && result.first <= result.done);
  assert.ok(result.requests >= 2);
  assert.ok(result.kb > 0);
});

test('settle mode ignores missing ap:done when ap:change exists and uses last change as seen & done', () => {
  const noDone = drop(discreteFixture, e => e.name === 'ap:done');
  const result = analyze(noDone, settleAction);
  assert.equal(result.seen, result.done);
  assert.ok(result.done > 0);
});

// --- C3: tail unmatched completions and first-answer window bounds ---

test('C3 tail: unmatched TimerFire after window end is ignored', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const base = analyze(discreteFixture, discreteAction);
  const timerFire = discreteFixture.events.find(e => e.name === 'TimerFire' && win.onMain(e));
  assert.ok(timerFire, 'fixture must contain a main-thread TimerFire');
  const tailFire = {
    ...timerFire,
    ts: win.end + 20_000,
    args: { data: { ...timerFire.args?.data, timerId: 999_999 } },
  };
  const next = append(discreteFixture, [tailFire]);
  assert.deepEqual(analyze(next, discreteAction), base);
});

test('C3 tail: unmatched ResourceFinish after window end is ignored', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const base = analyze(discreteFixture, discreteAction);
  const finish = discreteFixture.events.find(e => e.name === 'ResourceFinish' && e.pid === win.pid);
  assert.ok(finish, 'fixture must contain a ResourceFinish');
  const tailFinish = {
    ...finish,
    ts: win.end + 20_000,
    args: { data: { ...finish.args?.data, requestId: '999999.999' } },
  };
  const next = append(discreteFixture, [tailFinish]);
  assert.deepEqual(analyze(next, discreteAction), base);
});

test('C3: ap:first moved after window end throws IncompleteRecording(FIRST_OUTSIDE_WINDOW)', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const firstMark = win.marks.find(m => m.name === 'ap:first');
  assert.ok(firstMark, 'fixture must contain ap:first');
  const afterEnd = shift(discreteFixture, e => e.name === 'ap:first', (win.end + 20_000) - firstMark.ts);
  assert.throws(
    () => analyze(afterEnd, discreteAction),
    err => err instanceof IncompleteRecording && err.code === 'FIRST_OUTSIDE_WINDOW',
  );
});

test('C3: ap:first inside W whose commit finishes after window end throws IncompleteRecording(FIRST_OUTSIDE_WINDOW)', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const firstMark = win.marks.find(m => m.name === 'ap:first');
  assert.ok(firstMark, 'fixture must contain ap:first');
  const endCommit = win.commits.find(c => c.ts + c.dur === win.end);
  assert.ok(endCommit, 'fixture must have commit ending at win.end');
  const nextCommit = win.commits.find(c => c.ts > endCommit.ts);
  assert.ok(nextCommit, 'fixture must have a trailing commit after win.end');
  // Place ap:first strictly inside W, after endCommit.ts, so its first commit with c.ts >= firstMark.ts is nextCommit (after win.end).
  const targetTs = Math.min(win.end - 1, endCommit.ts + 1);
  assert.ok(targetTs > endCommit.ts && targetTs <= win.end);
  const shifted = shift(discreteFixture, e => e.name === 'ap:first', targetTs - firstMark.ts);
  assert.throws(
    () => analyze(shifted, discreteAction),
    err => err instanceof IncompleteRecording && err.code === 'FIRST_OUTSIDE_WINDOW',
  );
});

test('C3 head: ap:first at or before start is ignored', () => {
  const win = resolveWindow(discreteFixture, discreteAction);
  const firstMark = win.marks.find(m => m.name === 'ap:first');
  assert.ok(firstMark, 'fixture must contain ap:first');
  const atStart = shift(discreteFixture, e => e.name === 'ap:first', win.start - firstMark.ts);
  assert.equal(analyze(atStart, discreteAction).first, null);
  const beforeStart = shift(discreteFixture, e => e.name === 'ap:first', (win.start - 10_000) - firstMark.ts);
  assert.equal(analyze(beforeStart, discreteAction).first, null);
});

// --- C4: continuous recording without frame gaps is IncompleteRecording ---

test('C4: continuous recording with zero or one in-window Commit throws IncompleteRecording(NO_FRAME_GAPS)', () => {
  const win = resolveWindow(continuousFixture, continuousAction);
  const inWindowCommits = win.commits.filter(c => clip(win, { kind: 'instant', ts: c.ts + c.dur }));
  assert.ok(inWindowCommits.length >= 2, 'continuous fixture must have >= 2 in-window commits');

  const zeroCommits = drop(
    continuousFixture,
    e => e.name === 'Commit' && e.ph === 'X' && win.onMain(e) && e.ts + e.dur > win.start && e.ts + e.dur <= win.end,
  );
  assert.throws(
    () => analyze(zeroCommits, continuousAction),
    err => err instanceof IncompleteRecording && err.code === 'NO_FRAME_GAPS',
  );

  const keepTs = inWindowCommits[0].ts;
  const oneCommit = drop(
    continuousFixture,
    e => e.name === 'Commit' && e.ph === 'X' && win.onMain(e) && e.ts + e.dur > win.start && e.ts + e.dur <= win.end && e.ts !== keepTs,
  );
  assert.throws(
    () => analyze(oneCommit, continuousAction),
    err => err instanceof IncompleteRecording && err.code === 'NO_FRAME_GAPS',
  );
});

test('open work: a timer or a request without its end, and only one that can still answer in the time left', () => {
  const [ended, timerSet, interval] = ['discrete', 'window', 'continuous'].map(loadFixture);
  const without = (recording, name) => drop(recording, e => e.name === name).events;
  assert.equal(hasOpenWork(ended.events, 60_000), false);
  assert.equal(hasOpenWork(without(ended, 'ResourceFinish'), 60_000), true);
  assert.equal(hasOpenWork(timerSet.events, 60_000), true);
  // Its timer is due after the time left, like the minutes-long timers of a cache.
  assert.equal(hasOpenWork(timerSet.events, -10_000), false);
  assert.equal(hasOpenWork(interval.events, 60_000), false);
  // An interval that only fired goes on.
  assert.equal(hasOpenWork(without(interval, 'TimerRemove'), 60_000), true);
  assert.equal(hasOpenWork(without(ended, 'ap:t0'), 60_000), true);
});
