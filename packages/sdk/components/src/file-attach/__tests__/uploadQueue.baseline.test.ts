import { afterEach, expect, it, vi } from 'vitest';
import { createUploadQueue } from '../uploadQueue';

afterEach(() => vi.useRealTimers());

const rateLimit = { reason: 'rate_limit', retryAfterSeconds: 2 } as const;
const minuteLimit = { ...rateLimit, retryAfterSeconds: 60 };
const busy = { reason: 'busy' } as const;

it.each<[string, { replies: (typeof minuteLimit | typeof busy)[]; trace: string; remove?: string; jump?: number }]>([
  ['success only', { replies: [], trace: 'a@0 b@0 c@0' }],
  ['one 429', { replies: [rateLimit], trace: 'a@0 b@0 c@2000 a@2000' }],
  ['busy', { replies: [busy], trace: 'a@0 b@0 c@5000 a@5000' }],
  ['two delays', { replies: [rateLimit, busy], trace: 'a@0 b@0 c@5000 a@5000 b@5000' }],
  ['remove during pause', { replies: [rateLimit], remove: 'c', trace: 'a@0 b@0 a@2000' }],
  ['60-second wake after a forward wall-clock jump', { replies: [minuteLimit], jump: 300_000, trace: 'a@0 b@0 c@60000 a@60000 d@60000' }],
  ['60-second wake after a backward wall-clock jump', { replies: [minuteLimit], jump: -300_000, trace: 'a@0 b@0 c@60000 a@60000 d@60000' }],
])('replays the main send trace for %s', async (_name, { replies, remove, jump, trace }) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const sendOrder: string[] = [];
  const queue = createUploadQueue();
  queue.setEnabled(true);
  const add = (id: string) => queue.add(id, async () => {
    const refusal = replies[sendOrder.length];
    sendOrder.push(`${id}@${performance.now()}`);
    return refusal ?? 'uploaded';
  }, () => expect.unreachable('default queue gave up'));
  for (const id of ['a', 'b', 'c']) add(id);
  await vi.advanceTimersByTimeAsync(jump ? 59_999 : 0);
  expect(vi.getTimerCount()).toBe(replies.length ? 1 : 0);
  if (remove) queue.remove([remove]);
  if (jump) {
    vi.setSystemTime(Date.now() + jump);
    add('d');
    expect(sendOrder).toEqual(['a@0', 'b@0']);
  }
  await (jump ? vi.advanceTimersByTimeAsync(1) : vi.runAllTimersAsync());
  expect(sendOrder.join(' ')).toBe(trace);
});
