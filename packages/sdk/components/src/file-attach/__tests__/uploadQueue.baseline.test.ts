import { afterEach, expect, it, vi } from 'vitest';
import { createUploadQueue } from '../uploadQueue';

afterEach(() => vi.useRealTimers());

const rateLimit = { reason: 'rate_limit', retryAfterSeconds: 2 } as const;
const busy = { reason: 'busy' } as const;

it.each([
  { name: 'success only', replies: [], trace: 'a@0 b@0 c@0' },
  { name: 'one 429', replies: [rateLimit], trace: 'a@0 b@0 c@2000 a@2000' },
  { name: 'busy', replies: [busy], trace: 'a@0 b@0 c@5000 a@5000' },
  { name: 'two delays', replies: [rateLimit, busy], trace: 'a@0 b@0 c@5000 a@5000 b@5000' },
  { name: 'remove during pause', replies: [rateLimit], remove: 'c', trace: 'a@0 b@0 a@2000' },
])('replays the main send trace for $name', async ({ replies, remove, trace }) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const start = Date.now();
  const sendOrder: string[] = [];
  const queue = createUploadQueue();
  queue.setEnabled(true);
  for (const id of ['a', 'b', 'c']) {
    queue.add(id, async () => {
      const refusal = replies[sendOrder.length];
      sendOrder.push(`${id}@${Date.now() - start}`);
      return refusal ?? 'uploaded';
    }, () => expect.unreachable('default queue gave up'));
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(replies.length ? 1 : 0);
  if (remove) queue.remove([remove]);
  await vi.runAllTimersAsync();
  expect(sendOrder.join(' ')).toBe(trace);
});
