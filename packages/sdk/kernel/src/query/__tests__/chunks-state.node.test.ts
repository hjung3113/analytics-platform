import { describe, expect, it, vi } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import {
  CHUNK_VERSION_CHANGED_MESSAGE,
  MAX_CONCURRENT_CHUNK_READS,
  RATE_LIMIT_DEFAULT_DELAY_MS,
  RATE_LIMIT_GIVE_UP_MS,
  RATE_LIMIT_MAX_DELAY_MS,
  initialChunksState,
  isChunksOutdated,
  nextRateLimitWakeAt,
  rateLimitDelayMs,
  startChunks,
  stepChunks,
  type ChunkInput,
  type ChunksMachineState,
} from '../chunks-state';

type Params = { from: string; to: string; version: string };
type Raw = { rows: string[] };
type Decoded = { items: string[]; version: string };

const chunk = (key: string, from: string, to: string, version = 'v1'): ChunkInput<Params> => ({
  key,
  params: { from, to, version },
  paramsHash: JSON.stringify({ from, to, version }),
});

const ok = (rows: string[]): ApiResponse<Raw> => ({
  outcome: 'ok', data: { rows }, assessments: [], trust: null, correlationId: 'c-ok',
});
const emptyResp = (data: Raw | null = null): ApiResponse<Raw> => ({
  outcome: 'empty', data, assessments: [], trust: null, correlationId: 'c-empty',
});
const errResp = (message: string, extra: Partial<ApiResponse<Raw>> = {}): ApiResponse<Raw> => ({
  outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c-err', message, ...extra,
});
const rateLimited = (retryAfterSeconds?: number): ApiResponse<Raw> => errResp('http_429', {
  capacity: retryAfterSeconds === undefined ? { reason: 'rate_limit' } : { reason: 'rate_limit', retryAfterSeconds },
});
const forbidden: ApiResponse<Raw> = {
  outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'c-403',
};
const tooLarge: ApiResponse<Raw> = {
  outcome: 'too_large', data: null, assessments: [], trust: null, correlationId: 'c-big',
};
const timeoutResp: ApiResponse<Raw> = {
  outcome: 'timeout', data: null, assessments: [], trust: null, correlationId: 'c-to',
};
const versionChanged: ApiResponse<Raw> = errResp(CHUNK_VERSION_CHANGED_MESSAGE);

const decode = (data: Raw, params: Params): Decoded => ({ items: data.rows, version: params.version });
const emptyData: Raw = { rows: [] };

const fiveChunks = [
  chunk('c0', '2026-09-25T08:00:00', '2026-09-25T09:00:00'),
  chunk('c1', '2026-09-25T09:00:00', '2026-09-25T10:00:00'),
  chunk('c2', '2026-09-25T10:00:00', '2026-09-25T11:00:00'),
  chunk('c3', '2026-09-25T11:00:00', '2026-09-25T12:00:00'),
  chunk('c4', '2026-09-25T12:00:00', '2026-09-25T13:00:00'),
];

function openState(
  chunks: readonly ChunkInput<Params>[] = fiveChunks,
  first: readonly [string, string] = ['2026-09-25T10:00:00', '2026-09-25T11:00:00'],
): ChunksMachineState<Params, Decoded, Raw> {
  return initialChunksState<Params, Decoded, Raw>({
    accessKey: 'acc-1',
    readIdentity: 'id-1',
    chunks,
    first,
  });
}

describe('chunks-state pure machine', () => {
  it('orders waiting chunks touching first, then nearest to first, ties by time, capped at MAX_CONCURRENT_CHUNK_READS', () => {
    expect(MAX_CONCURRENT_CHUNK_READS).toBe(3);
    const { state, started } = startChunks(openState(), 1000);
    // first = [10:00, 11:00] -> c2 touches it; c1 and c3 are adjacent (distance 0 outside, tie by time -> c1 then c3)
    expect(started.map(s => s.key)).toEqual(['c2', 'c1', 'c3']);
    expect(state.entries.get('c2')?.part.status).toBe('reading');
    expect(state.entries.get('c0')?.part.status).toBe('waiting');
    expect(state.entries.get('c4')?.part.status).toBe('waiting');

    // Answer c2 so one slot opens; c0 and c4 are equidistant (1h away) -> tie by time -> c0 first
    const afterC2 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c2', readId: started[0]!.readId,
      response: ok(['r2']), now: 1100, decode, empty: emptyData,
    });
    const next = startChunks(afterC2, 1100);
    expect(next.started.map(s => s.key)).toEqual(['c0']);
  });

  it('changing first never aborts running reads and only reorders waiting chunks', () => {
    const firstBatch = startChunks(openState(fiveChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);
    expect(firstBatch.started.map(s => s.key)).toEqual(['c0', 'c1', 'c2']);

    // Shift visible window to c4 while c0, c1, c2 are still reading
    const shifted = stepChunks(firstBatch.state, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: fiveChunks,
      first: ['2026-09-25T12:00:00', '2026-09-25T13:00:00'],
    });
    expect(shifted.entries.get('c0')?.part.status).toBe('reading');
    expect(shifted.entries.get('c1')?.part.status).toBe('reading');
    expect(shifted.entries.get('c2')?.part.status).toBe('reading');

    // Complete c0 -> next started must be c4 (touching new first), not c3
    const answered = stepChunks(shifted, {
      type: 'answer', epoch: firstBatch.started[0]!.epoch, key: 'c0', readId: firstBatch.started[0]!.readId,
      response: ok(['r0']), now: 1200, decode, empty: emptyData,
    });
    const next = startChunks(answered, 1200);
    expect(next.started.map(s => s.key)).toEqual(['c4']);
  });

  it('decodes ok and empty once on arrival and wraps a throwing decode as failed', () => {
    const spy = vi.fn(decode);
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 3), ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);

    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c0', readId: started[0]!.readId,
      response: ok(['a']), now: 1100, decode: spy, empty: emptyData,
    });
    const s2 = stepChunks(s1, {
      type: 'answer', epoch: started[1]!.epoch, key: 'c1', readId: started[1]!.readId,
      response: emptyResp(null), now: 1100, decode: spy, empty: emptyData,
    });
    const throwingDecode = (): Decoded => { throw new Error('bad payload'); };
    const s3 = stepChunks(s2, {
      type: 'answer', epoch: started[2]!.epoch, key: 'c2', readId: started[2]!.readId,
      response: ok(['b']), now: 1100, decode: throwingDecode, empty: emptyData,
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(s3.entries.get('c0')?.part).toMatchObject({ status: 'ready', data: { items: ['a'], version: 'v1' } });
    expect(s3.entries.get('c1')?.part).toMatchObject({ status: 'ready', data: { items: [], version: 'v1' } });
    const c2Part = s3.entries.get('c2')?.part;
    expect(c2Part?.status).toBe('failed');
    if (c2Part?.status === 'failed') {
      expect(c2Part.response.outcome).toBe('error');
      expect(c2Part.response.message).toContain('bad payload');
    }
  });

  it('keeps decoded object identity on chunk list change, drops removed chunks, and ignores late answers', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2)), 1000);
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: ok(['kept']), now: 1100, decode, empty: emptyData,
    });
    const keptData = s1.entries.get(started[0]!.key)?.part;
    expect(keptData?.status).toBe('ready');

    // Remove started[1] and add c2
    const nextList = [fiveChunks.find(c => c.key === started[0]!.key)!, fiveChunks[2]!];
    const s2 = stepChunks(s1, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: nextList, first: s1.first,
    });
    expect(s2.entries.has(started[1]!.key)).toBe(false);
    expect(s2.entries.get('c2')?.part.status).toBe('waiting');
    const keptAfter = s2.entries.get(started[0]!.key)?.part;
    expect(keptAfter?.status === 'ready' && keptData?.status === 'ready' && keptAfter.data === keptData.data).toBe(true);

    // Late answer for removed chunk is ignored
    const s3 = stepChunks(s2, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    });
    expect(s3).toBe(s2);
  });

  it('retries only retryable failed chunks, leaving ready/waiting/reading/too_large/chunk_version_changed untouched', () => {
    const four = fiveChunks.slice(0, 4);
    const { state, started } = startChunks(openState(four, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);
    // c0 -> timeout (retryable), c1 -> too_large (non-retryable), c2 -> chunk_version_changed (non-retryable)
    let s = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c0', readId: started[0]!.readId,
      response: timeoutResp, now: 1100, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[1]!.epoch, key: 'c1', readId: started[1]!.readId,
      response: tooLarge, now: 1100, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[2]!.epoch, key: 'c2', readId: started[2]!.readId,
      response: versionChanged, now: 1100, decode, empty: emptyData,
    });
    expect(isChunksOutdated(s)).toBe(true);

    // retry('c1') and retry('c2') are no-ops
    expect(stepChunks(s, { type: 'retry', key: 'c1' })).toBe(s);
    expect(stepChunks(s, { type: 'retry', key: 'c2' })).toBe(s);

    // retry() only moves c0 back to waiting
    const retried = stepChunks(s, { type: 'retry' });
    expect(retried.entries.get('c0')?.part.status).toBe('waiting');
    expect(retried.entries.get('c1')?.part.status).toBe('failed');
    expect(retried.entries.get('c2')?.part.status).toBe('failed');
    expect(retried.entries.get('c3')?.part.status).toBe('waiting');
    expect(isChunksOutdated(retried)).toBe(true);

    // Replacing c2 with v2 clears outdated
    const updatedList = four.map(c => (c.key === 'c2' ? chunk('c2', c.params.from, c.params.to, 'v2') : c));
    const afterUpdate = stepChunks(retried, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: updatedList, first: retried.first,
    });
    expect(isChunksOutdated(afterUpdate)).toBe(false);
    expect(afterUpdate.entries.get('c2')?.part.status).toBe('waiting');
  });

  it('latches forbidden denial across list, first and readIdentity changes, clears only on retry() or accessKey change, and drops late answers', () => {
    const { state, started } = startChunks(openState(), 1000);
    const denied = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: forbidden, now: 1100, decode, empty: emptyData,
    });
    expect(denied.denial).toBe(forbidden);

    // Late answer from another in-flight read is ignored
    expect(stepChunks(denied, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    })).toBe(denied);

    // Watch/readIdentity, list, and first changes keep denial latched
    const afterWatch = stepChunks(denied, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-2', chunks: fiveChunks.slice(0, 2),
      first: ['2026-09-25T12:00:00', '2026-09-25T13:00:00'],
    });
    expect(afterWatch.denial).toBe(forbidden);
    expect(startChunks(afterWatch, 1300).started).toEqual([]);

    // retry(key) does not clear denial; retry() does
    expect(stepChunks(afterWatch, { type: 'retry', key: 'c0' }).denial).toBe(forbidden);
    const reopened = stepChunks(afterWatch, { type: 'retry' });
    expect(reopened.denial).toBeNull();
    expect(startChunks(reopened, 1400).started.length).toBe(2);

    // New accessKey also clears denial
    const newAccess = stepChunks(denied, {
      type: 'bind', accessKey: 'acc-2', readIdentity: 'id-3', chunks: fiveChunks.slice(0, 2), first: denied.first,
    });
    expect(newAccess.denial).toBeNull();
  });

  it('handles HTTP 429: delay cap/default, pause, single probe, full resume on answer, 429 during pause, and 2-min give-up', () => {
    expect(rateLimitDelayMs(rateLimited(undefined))).toBe(RATE_LIMIT_DEFAULT_DELAY_MS);
    expect(rateLimitDelayMs(rateLimited(15))).toBe(15_000);
    expect(rateLimitDelayMs(rateLimited(999))).toBe(RATE_LIMIT_MAX_DELAY_MS);

    const { state, started } = startChunks(openState(), 0);
    // First chunk gets 429 with 10s delay -> returns to waiting, pause until 10_000, deadline 120_000
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10), now: 1_000, decode, empty: emptyData,
    });
    expect(paused.entries.get(started[0]!.key)?.part.status).toBe('waiting');
    expect(paused.rateLimit).toMatchObject({ mode: 'paused', resumeAt: 11_000, deadlineAt: 121_000 });
    expect(nextRateLimitWakeAt(paused)).toBe(11_000);
    // No new read starts during pause; in-flight reads continue
    expect(startChunks(paused, 5_000).started).toEqual([]);

    // Second in-flight chunk gets 429 with 20s delay during pause -> extends resumeAt, keeps original deadlineAt
    const paused2 = stepChunks(paused, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: rateLimited(20), now: 5_000, decode, empty: emptyData,
    });
    expect(paused2.rateLimit).toMatchObject({ mode: 'paused', resumeAt: 25_000, deadlineAt: 121_000 });

    // Third in-flight chunk fails with ordinary error -> does not clear pause
    const paused3 = stepChunks(paused2, {
      type: 'answer', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
      response: timeoutResp, now: 6_000, decode, empty: emptyData,
    });
    expect(paused3.rateLimit?.mode).toBe('paused');

    // At t = 25_000, pause ends -> probing mode starts ONLY 1 read
    const probe = startChunks(stepChunks(paused3, { type: 'tick', now: 25_000 }), 25_000);
    expect(probe.state.rateLimit?.mode).toBe('probing');
    expect(probe.started).toHaveLength(1);
    expect(startChunks(probe.state, 25_100).started).toEqual([]);

    // Probe answers ok -> rateLimit clears and remaining waiting chunks resume up to concurrency 3
    const resumed = stepChunks(probe.state, {
      type: 'answer', epoch: probe.started[0]!.epoch, key: probe.started[0]!.key, readId: probe.started[0]!.readId,
      response: ok(['ok']), now: 26_000, decode, empty: emptyData,
    });
    expect(resumed.rateLimit).toBeNull();
    expect(startChunks(resumed, 26_000).started).toHaveLength(3);

    // Now test 2-minute give-up: 429 at t=0, no answer by t=120_000
    const s0 = startChunks(openState(fiveChunks.slice(0, 2)), 0);
    const r429 = rateLimited(60);
    const p0 = stepChunks(s0.state, {
      type: 'answer', epoch: s0.started[0]!.epoch, key: s0.started[0]!.key, readId: s0.started[0]!.readId,
      response: r429, now: 0, decode, empty: emptyData,
    });
    const p1 = stepChunks(p0, {
      type: 'answer', epoch: s0.started[1]!.epoch, key: s0.started[1]!.key, readId: s0.started[1]!.readId,
      response: r429, now: 0, decode, empty: emptyData,
    });
    const givenUp = stepChunks(p1, { type: 'tick', now: RATE_LIMIT_GIVE_UP_MS });
    expect(givenUp.rateLimit).toBeNull();
    expect(givenUp.entries.get('c0')?.part).toEqual({ status: 'failed', response: r429 });
    expect(givenUp.entries.get('c1')?.part).toEqual({ status: 'failed', response: r429 });

    // retry() starts again after give-up
    const afterRetry = stepChunks(givenUp, { type: 'retry' });
    expect(startChunks(afterRetry, RATE_LIMIT_GIVE_UP_MS + 1000).started).toHaveLength(2);
  });

  it('suspend puts reading chunks back to waiting while keeping ready and failed parts', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 3)), 1000);
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: ok(['done']), now: 1100, decode, empty: emptyData,
    });
    const s2 = stepChunks(s1, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: timeoutResp, now: 1100, decode, empty: emptyData,
    });
    const suspended = stepChunks(s2, { type: 'suspend' });
    expect(suspended.entries.get(started[0]!.key)?.part.status).toBe('ready');
    expect(suspended.entries.get(started[1]!.key)?.part.status).toBe('failed');
    expect(suspended.entries.get(started[2]!.key)?.part.status).toBe('waiting');
    // Late answer from suspended read is ignored
    expect(stepChunks(suspended, {
      type: 'answer', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    })).toBe(suspended);
  });

  it('point 1: suspend pauses the 429 give-up clock, keeps resumeAt, and restarts 2 minutes on return', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2)), 0);
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10), now: 0, decode, empty: emptyData,
    });
    const suspended = stepChunks(paused, { type: 'suspend' });

    // Return after 5s (< resumeAt 10s): resumeAt is kept, deadline restarts to 5_000 + 120_000
    const earlyReturn = startChunks(suspended, 5_000);
    expect(earlyReturn.started).toEqual([]);
    expect(earlyReturn.state.rateLimit).toMatchObject({
      mode: 'paused',
      resumeAt: 10_000,
      deadlineAt: 5_000 + RATE_LIMIT_GIVE_UP_MS,
    });

    // Return after 5 minutes (> original 120s deadline): waiting chunks do NOT fail; 1 probe starts with fresh 2-min deadline
    const lateReturn = startChunks(suspended, 300_000);
    expect(lateReturn.started).toHaveLength(1);
    expect(lateReturn.state.rateLimit).toMatchObject({
      mode: 'probing',
      deadlineAt: 300_000 + RATE_LIMIT_GIVE_UP_MS,
    });
    expect(lateReturn.state.entries.get(started[0]!.key)?.part.status).not.toBe('failed');
  });

  it('point 2: any non-429 answer (error, timeout, too_large) ends probing and restores full concurrency', () => {
    for (const resp of [errResp('boom'), timeoutResp, tooLarge]) {
      const { state, started } = startChunks(openState(fiveChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
      const p0 = stepChunks(state, {
        type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
        response: rateLimited(5), now: 0, decode, empty: emptyData,
      });
      const p1 = stepChunks(p0, {
        type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
        response: rateLimited(5), now: 0, decode, empty: emptyData,
      });
      const p2 = stepChunks(p1, {
        type: 'answer', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
        response: rateLimited(5), now: 0, decode, empty: emptyData,
      });
      const probe = startChunks(p2, 5_000);
      expect(probe.state.rateLimit?.mode).toBe('probing');
      expect(probe.started).toHaveLength(1);

      const afterProbe = stepChunks(probe.state, {
        type: 'answer', epoch: probe.started[0]!.epoch, key: probe.started[0]!.key, readId: probe.started[0]!.readId,
        response: resp, now: 6_000, decode, empty: emptyData,
      });
      expect(afterProbe.rateLimit).toBeNull();
      // Concurrency returns to 3 immediately
      expect(startChunks(afterProbe, 6_000).started).toHaveLength(3);
    }
  });

  it('point 3: a Retry-After delay of 0 waits at least 1 second', () => {
    expect(rateLimitDelayMs(rateLimited(0))).toBe(1_000);
  });
});
