import { afterEach, expect, it, vi } from 'vitest';
import { createUploadQueue, createUploadState, step, type UploadSettled } from '../uploadQueue';

const entry = (id: string) => ({ id, send: async () => undefined, fail: () => {} });
const [a, b, c] = [entry('a'), entry('b'), entry('c')] as const;
const limit = { reason: 'rate_limit' } as const;
const pause = { reason: 'rate_limit', until: 60_000 } as const;
const bound = 15 * 60_000;
const base = createUploadState({ giveUpAfterMs: bound });
const active = { ...base, enabled: true, running: [a], stalledSince: 0 };
const settle = (result: UploadSettled) => ({ type: 'settled', entry: a, result } as const);
const add = { type: 'add', entry: a } as const;
const wake = { type: 'wake' } as const;
const send = (item: typeof a) => ({ type: 'send', entry: item });
const paused = { ...active, pause, waiting: [b, c] };
const resumed = { ...paused, waiting: [c], running: [a, b], pause: null };
const boundary = { ...active, waiting: [b], pause: { reason: 'busy', until: bound + 1 } as const };
const comparing = { ...base, waiting: [b], stalledSince: 0, compare: (left: string, right: string) => left.localeCompare(right) };
const full = { ...active, running: [a, b], waiting: [c] };
const disabled = { ...paused, enabled: false };
const expired = { ...paused, running: [], waiting: [a, b, c] };
const empty = { ...paused, waiting: [] };
const unpause = { type: 'pause', pause: null };
const alarm = { type: 'wake', at: 60_000 };

it.each([
  ['T1 ignores a running id', paused, { ...add, entry: entry('a') }, 0, paused, []],
  ['T1 ignores a waiting id', boundary, { type: 'add', entry: entry('b') }, 0, boundary, []],
  ['T2 inserts in compare order and starts a fresh episode', comparing, add, 1, { ...comparing, waiting: [a, b], stalledSince: null }, []],
  ['T3 clears an expired pause and fills both slots', expired, wake, 60_000, resumed, [unpause, send(a), send(b)]],
  ['T4 schedules exactly one wake during a pause', paused, wake, 59_999, paused, [alarm]],
  ['T4 skips the wake without waiting entries', empty, wake, 0, empty, []],
  ['T5 clears the stall on success', full, settle('uploaded'), 1, { ...full, running: [b, c], waiting: [], stalledSince: null }, [send(c)]],
  ['T6 preserves the pause and stall without waiting work', { ...active, pause }, settle(undefined), 1, { ...active, pause, running: [] }, []],
  ['T7 admits equality and retains the later pause', boundary, settle(limit), bound - 60_000,
    { ...boundary, waiting: [b, a], running: [] }, [{ type: 'wake', at: bound + 1 }]],
  ['T8 gives up beyond the deadline using the latest reason', paused, settle({ reason: 'busy' }), bound,
    { ...active, running: [], gaveUp: true }, [...[a, b, c].map(entry => ({ type: 'fail', entry, reason: 'busy' })), unpause]],
  ['T9 ignores a stale completion for a reused id', active, { ...settle(limit), entry: entry('a') }, 0, active, []],
  ['T10 removes a running entry and fills the freed slot', full, { type: 'remove', ids: new Set(['a']) }, 0, { ...full, waiting: [], running: [b, c] }, [send(c)]],
  ['T10 drops a cancelled batch before dispatch', expired, { type: 'remove', ids: new Set(['a', 'b', 'c']) }, 60_000, { ...expired, waiting: [] }, []],
  ['T11 reset clears the pause and episode', paused, { type: 'reset' }, 0, { ...base, enabled: true }, [unpause]],
  ['T12 disabling cancels the wake', paused, { type: 'enabled', enabled: false }, 0, disabled, []],
  ['T13 dispatches on wake', paused, wake, 60_000, resumed, [unpause, send(b)]],
] satisfies [string, Parameters<typeof step>[0], Parameters<typeof step>[1], number, unknown, unknown][])(
  '%s', (_name, state, event, now, next, effects) => expect(step(state, event, now)).toEqual([next, effects]),
);

it('retries immediately after give-up with a fresh episode', () => {
  const [failed] = step(paused, settle(limit), bound);
  const [restarted, effects] = step(failed, add, bound);
  expect(effects).toEqual([send(a)]);
  expect(step(restarted, settle(limit), bound)[1]).toEqual([{ type: 'pause', pause: { ...pause, until: bound + 60_000 } }, { type: 'wake', at: bound + 60_000 }]);
});

it.each([
  { files: 3, scenario: 'persistent 429', capacity: 0, delay: 60, stored: 0, end: bound, maxSends: 32 },
  { files: 1000, scenario: 'persistent 429', capacity: 0, delay: 60, stored: 0, end: bound, maxSends: 32 },
  { files: 1000, scenario: 'long 429 then short busy', capacity: 0, delay: 3600, stored: 0, end: 0, maxSends: 2 },
  { files: 400, scenario: '20 per window', capacity: 20, delay: 60, stored: 400, end: 19 * 60_000, maxSends: 438 },
  { files: 100, scenario: '12 per window', capacity: 12, delay: 60, stored: 100, end: 8 * 60_000, maxSends: 116 },
  { files: 2, scenario: '20 busy with a success', capacity: 0, delay: 5, stored: 2, end: 75_000, maxSends: 22 },
])('drains $files files under $scenario', ({ files, capacity, delay, stored, end, maxSends }) => {
  const waiting = Array.from({ length: files }, (_, index) => entry(String(index)));
  let [state, effects] = step({ ...base, enabled: true, waiting }, wake, 0);
  const failures = new Set<string>();
  let now = 0, sends = 0, uploaded = 0, admitted = 0, answers = 0;
  while (effects.length || state.running.length) {
    expect(state.running.length).toBeLessThanOrEqual(2);
    expect(new Set([...state.running, ...state.waiting]).size).toBe(state.running.length + state.waiting.length);
    let wakeAt = now;
    for (const effect of effects) {
      if (effect.type === 'send') {
        expect(now).toBeGreaterThanOrEqual(state.pause?.until ?? 0);
        expect(++sends).toBeLessThanOrEqual(maxSends);
      }
      if (effect.type === 'fail') {
        expect(now).toBe(end);
        expect(failures.has(effect.entry.id)).toBe(false);
        failures.add(effect.entry.id);
      }
      if (effect.type === 'wake') wakeAt = effect.at;
    }
    const next = state.running[0];
    if (next) {
      const attempt = ++answers;
      const result = delay === 5
        ? (attempt === 11 || attempt === 22 ? 'uploaded' : { reason: 'busy' } as const)
        : (admitted < capacity ? 'uploaded' : { ...limit, retryAfterSeconds: delay });
      const answer = delay === 3600 && attempt === 2 ? { reason: 'busy' } as const : result;
      if (answer === 'uploaded') { admitted += 1; uploaded += 1; }
      [state, effects] = step(state, { type: 'settled', entry: next, result: answer }, now);
    } else if (wakeAt > now) {
      now = wakeAt;
      admitted = 0;
      [state, effects] = step(state, wake, now);
    } else break;
  }
  expect([now, uploaded, failures.size, state.waiting.length]).toEqual([end, stored, files - stored, 0]);
});

afterEach(() => vi.useRealTimers());

it.each(['unpause', 'first send'] as const)('defers reserved sends when %s disables the driver', async trigger => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const queue = createUploadQueue({ onPause: status => {
    if (status === null && trigger === 'unpause') queue.setEnabled(false);
  } });
  const first = vi.fn(async () => {
    calls.push('first');
    if (trigger === 'first send') queue.setEnabled(false);
    return 'uploaded' as const;
  });
  const second = vi.fn(async () => { calls.push('second'); return 'uploaded' as const; });
  const third = vi.fn(async () => { calls.push('third'); return 'uploaded' as const; });
  queue.setEnabled(true);
  queue.add('refused', async () => limit, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  queue.remove(['refused']);
  queue.addBatch([
    { id: 'first', send: first, fail: vi.fn() },
    { id: 'second', send: second, fail: vi.fn() },
    { id: 'third', send: third, fail: vi.fn() },
  ]);

  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toEqual(trigger === 'unpause' ? [] : ['first']);

  queue.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toEqual(['first', 'second', 'third']);
});

it.each(['reset', 'disable', 'remove'] as const)('clears an armed driver wake on %s', async action => {
  vi.useFakeTimers();
  const queue = createUploadQueue();
  let settleOld!: (result: UploadSettled) => void;
  const old = new Promise<UploadSettled>(resolve => { settleOld = resolve; });
  queue.setEnabled(true);
  queue.addBatch([
    { id: 'refused', send: async () => limit, fail: vi.fn() },
    { id: 'in-flight', send: () => old, fail: vi.fn() },
  ]);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);

  if (action === 'reset') queue.reset();
  if (action === 'disable') queue.setEnabled(false);
  if (action === 'remove') queue.remove(['refused']);
  expect(vi.getTimerCount()).toBe(0);

  if (action === 'reset') {
    settleOld(limit);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  }
});
