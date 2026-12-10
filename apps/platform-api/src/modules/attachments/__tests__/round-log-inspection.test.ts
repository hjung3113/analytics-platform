import { Readable } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { createAttachmentsService } from '../service.js';

const actor = { actor_id: '22222222-2222-4222-8222-222222222222', workspace_id: '11111111-1111-4111-8111-111111111111' };
const id = '44444444-4444-4444-8444-444444444444';

function stalledInspection() {
  const streams: Readable[] = [];
  const get = vi.fn(async () => {
    const stream = new Readable({ read() {} });
    streams.push(stream);
    return { stream, mimeType: 'application/gzip', size: 1 };
  });
  const service = createAttachmentsService({
    storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() },
    db: { execute: async () => ({ rows: [{
      storage_key: `${actor.workspace_id}/${id}/batch.gz`, size_bytes: 1, name: 'batch.gz',
      sha256: 'a'.repeat(64), intake_profile: 'log-archive', uploaded_by_actor_id: actor.actor_id, linked: false,
    }] }) } as never,
    auditService: {} as never, idempotencyService: {} as never, vocReadService: {} as never,
  });
  const inspect = (signal?: AbortSignal) => service.inspectRoundLogUploads(actor, [id], signal);
  return { inspect, get, streams };
}

it('refuses a third concurrent inspection before opening its storage object', async () => {
  const t = stalledInspection();
  const stop = new AbortController();
  const pending = Array.from({ length: 3 }, () => t.inspect(stop.signal));
  const settled = Promise.allSettled(pending);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(t.get).toHaveBeenCalledTimes(2);
    expect(await pending[2]).toEqual({ status: 'busy' });
  } finally {
    stop.abort();
    await settled;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
});

it('times out stalled streams on the server and releases inspection capacity', async () => {
  vi.useFakeTimers();
  const t = stalledInspection();
  const stop = new AbortController();
  const pending = [t.inspect(stop.signal), t.inspect(stop.signal)];
  const settled = Promise.allSettled(pending);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(t.streams).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.streams.every(stream => stream.destroyed)).toBe(true);
    expect(await Promise.all(pending)).toEqual([{ status: 'timeout' }, { status: 'timeout' }]);
    const retry = t.inspect(stop.signal);
    const retrySettled = Promise.allSettled([retry]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await retrySettled).toEqual([{ status: 'fulfilled', value: { status: 'timeout' } }]);
    expect(t.get).toHaveBeenCalledTimes(3);
  } finally {
    stop.abort();
    await settled;
    vi.useRealTimers();
  }
});
