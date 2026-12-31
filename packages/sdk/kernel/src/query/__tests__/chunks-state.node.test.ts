import { describe, expect, it, vi } from 'vitest';
import type { ApiResponse, MenuQueryResponse } from '@ap/contracts';
import {
  CHUNK_VERSION_CHANGED_MESSAGE,
  MAX_CONCURRENT_CHUNK_READS,
  RATE_LIMIT_DEFAULT_DELAY_MS,
  RATE_LIMIT_MAX_DELAY_MS,
  RATE_LIMIT_MAX_REFUSALS,
  initialChunksState,
  isChunksOutdated,
  nextRateLimitWakeAt,
  rateLimitDelayMs,
  startChunks,
  stepChunks,
  type ChunkInput,
  type ChunksMachineState,
} from '../chunks-state';
import { createChunksStore } from '../chunks';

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
const errResp = (message: string, extra: Partial<MenuQueryResponse<Raw>> = {}): MenuQueryResponse<Raw> => ({
  outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c-err', message, ...extra,
});
const rateLimited = (retryAfterSeconds?: number, correlationId = 'c-429'): MenuQueryResponse<Raw> => errResp('http_429', {
  correlationId,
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
    expect(started.map(s => s.key)).toEqual(['c2', 'c1', 'c3']);
    expect(state.entries.get('c2')?.part.status).toBe('reading');
    expect(state.entries.get('c0')?.part.status).toBe('waiting');
    expect(state.entries.get('c4')?.part.status).toBe('waiting');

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

    const shifted = stepChunks(firstBatch.state, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: fiveChunks,
      first: ['2026-09-25T12:00:00', '2026-09-25T13:00:00'],
    });
    expect(shifted.entries.get('c0')?.part.status).toBe('reading');
    expect(shifted.entries.get('c1')?.part.status).toBe('reading');
    expect(shifted.entries.get('c2')?.part.status).toBe('reading');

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
      expect(c2Part.response.correlationId).toBe('c-ok');
    }
  });

  it('records a missing ok body as an error with the reply trace and recovery', () => {
    const { state, started: [read] } = startChunks(openState(fiveChunks.slice(0, 1)), 1000);
    const response: ApiResponse<Raw> = { ...ok([]), data: null, recovery: { retryable: false } };
    const after = stepChunks(state, {
      ...read!, type: 'answer', response, now: 1100, decode, empty: emptyData,
    });
    expect(after.entries.get('c0')?.part).toMatchObject({
      status: 'failed', response: { outcome: 'error', data: null, correlationId: 'c-ok', recovery: { retryable: false } },
    });
  });

  it('keeps decoded object identity on chunk list change, drops removed chunks, and ignores late answers', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2)), 1000);
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: ok(['kept']), now: 1100, decode, empty: emptyData,
    });
    const keptData = s1.entries.get(started[0]!.key)?.part;
    expect(keptData?.status).toBe('ready');

    const nextList = [fiveChunks.find(c => c.key === started[0]!.key)!, fiveChunks[2]!];
    const s2 = stepChunks(s1, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: nextList, first: s1.first,
    });
    expect(s2.entries.has(started[1]!.key)).toBe(false);
    expect(s2.entries.get('c2')?.part.status).toBe('waiting');
    const keptAfter = s2.entries.get(started[0]!.key)?.part;
    expect(keptAfter?.status === 'ready' && keptData?.status === 'ready' && keptAfter.data === keptData.data).toBe(true);

    const s3 = stepChunks(s2, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    });
    expect(s3).toBe(s2);
  });

  it('retries only retryable failed chunks, leaving ready/waiting/reading/too_large/chunk_version_changed untouched', () => {
    const four = fiveChunks.slice(0, 4);
    const { state, started } = startChunks(openState(four, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);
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

    expect(stepChunks(s, { type: 'retry', key: 'c1' })).toBe(s);
    expect(stepChunks(s, { type: 'retry', key: 'c2' })).toBe(s);

    const retried = stepChunks(s, { type: 'retry' });
    expect(retried.entries.get('c0')?.part.status).toBe('waiting');
    expect(retried.entries.get('c1')?.part.status).toBe('failed');
    expect(retried.entries.get('c2')?.part.status).toBe('failed');
    expect(retried.entries.get('c3')?.part.status).toBe('waiting');
    expect(isChunksOutdated(retried)).toBe(true);

    const updatedList = four.map(c => (c.key === 'c2' ? chunk('c2', c.params.from, c.params.to, 'v2') : c));
    const afterUpdate = stepChunks(retried, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: updatedList, first: retried.first,
    });
    expect(isChunksOutdated(afterUpdate)).toBe(false);
    expect(afterUpdate.entries.get('c2')?.part.status).toBe('waiting');
  });

  it('leaves retryable: false failures untouched on keyed and unkeyed retry, retries failures without recovery, and resets all on denial retry', () => {
    const four = fiveChunks.slice(0, 4);
    const { state, started } = startChunks(openState(four, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);
    const finalError = errResp('permanent', { recovery: { retryable: false } });
    const finalTimeout: MenuQueryResponse<Raw> = { ...timeoutResp, recovery: { retryable: false } };
    const plainError = errResp('transient');
    let s = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c0', readId: started[0]!.readId,
      response: finalError, now: 1100, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[1]!.epoch, key: 'c1', readId: started[1]!.readId,
      response: plainError, now: 1100, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[2]!.epoch, key: 'c2', readId: started[2]!.readId,
      response: finalTimeout, now: 1100, decode, empty: emptyData,
    });

    expect(stepChunks(s, { type: 'retry', key: 'c0' })).toBe(s);
    expect(stepChunks(s, { type: 'retry', key: 'c2' })).toBe(s);

    const retried = stepChunks(s, { type: 'retry' });
    expect(retried.entries.get('c0')?.part.status).toBe('failed');
    expect(retried.entries.get('c1')?.part.status).toBe('waiting');
    expect(retried.entries.get('c2')?.part.status).toBe('failed');

    const { state: restarted, started: next } = startChunks(retried, 1200);
    const denied = stepChunks(restarted, {
      type: 'answer', epoch: next[0]!.epoch, key: next[0]!.key, readId: next[0]!.readId,
      response: forbidden, now: 1300, decode, empty: emptyData,
    });
    expect(denied.denial).toBe(forbidden);
    const reopened = stepChunks(denied, { type: 'retry' });
    expect(reopened.denial).toBeNull();
    for (const key of ['c0', 'c1', 'c2', 'c3']) {
      expect(reopened.entries.get(key)?.part.status).toBe('waiting');
    }
  });

  it('latches forbidden denial across list, first and readIdentity changes, clears only on retry() or accessKey change, and drops late answers', () => {
    const { state, started } = startChunks(openState(), 1000);
    const denied = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: forbidden, now: 1100, decode, empty: emptyData,
    });
    expect(denied.denial).toBe(forbidden);

    expect(stepChunks(denied, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    })).toBe(denied);

    const afterWatch = stepChunks(denied, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-2', chunks: fiveChunks.slice(0, 2),
      first: ['2026-09-25T12:00:00', '2026-09-25T13:00:00'],
    });
    expect(afterWatch.denial).toBe(forbidden);
    expect(startChunks(afterWatch, 1300).started).toEqual([]);

    expect(stepChunks(afterWatch, { type: 'retry', key: 'c0' }).denial).toBe(forbidden);
    const reopened = stepChunks(afterWatch, { type: 'retry' });
    expect(reopened.denial).toBeNull();
    expect(startChunks(reopened, 1400).started.length).toBe(2);

    const newAccess = stepChunks(denied, {
      type: 'bind', accessKey: 'acc-2', readIdentity: 'id-3', chunks: fiveChunks.slice(0, 2), first: denied.first,
    });
    expect(newAccess.denial).toBeNull();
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
    expect(stepChunks(suspended, {
      type: 'answer', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
      response: ok(['late']), now: 1200, decode, empty: emptyData,
    })).toBe(suspended);
  });

  it('bounds Retry-After delay: 0 waits 1s, default 60s, cap 60s', () => {
    expect(rateLimitDelayMs(rateLimited(0))).toBe(1_000);
    expect(rateLimitDelayMs(rateLimited(undefined))).toBe(RATE_LIMIT_DEFAULT_DELAY_MS);
    expect(rateLimitDelayMs(rateLimited(15))).toBe(15_000);
    expect(rateLimitDelayMs(rateLimited(999))).toBe(RATE_LIMIT_MAX_DELAY_MS);
  });

  it('429 rule 1: 429 with no episode puts chunk to waiting with refused=1 and probe=null while in-flight reads stay reading', () => {
    const { state, started } = startChunks(openState(), 0);
    const r1 = rateLimited(10, 'r429-1');
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: r1, now: 1_000, decode, empty: emptyData,
    });
    expect(paused.entries.get(started[0]!.key)?.part.status).toBe('waiting');
    expect(paused.entries.get(started[1]!.key)?.part.status).toBe('reading');
    expect(paused.entries.get(started[2]!.key)?.part.status).toBe('reading');
    expect(paused.rateLimit).toEqual({ resumeAt: 11_000, refused: 1, probe: null, response: r1 });
    expect(startChunks(paused, 5_000).started).toEqual([]);
  });

  it('429 rule 2: 429 of a non-probe read puts chunk to waiting and keeps the later resumeAt without changing refused or probe', () => {
    const { state, started } = startChunks(openState(), 0);
    const r1 = rateLimited(20, 'r429-1');
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: r1, now: 1_000, decode, empty: emptyData,
    });
    // Shorter delay (5s -> 10_000 < 21_000) keeps 21_000 and refused=1
    const s2 = stepChunks(s1, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: rateLimited(5, 'r429-2'), now: 5_000, decode, empty: emptyData,
    });
    expect(s2.entries.get(started[1]!.key)?.part.status).toBe('waiting');
    expect(s2.rateLimit).toEqual({ resumeAt: 21_000, refused: 1, probe: null, response: r1 });

    // Start a probe at 21_000 while started[2] is still in flight; started[2] gets a longer 429 -> updates resumeAt only, keeps probe & refused=1
    const probed = startChunks(s2, 21_000);
    expect(probed.started).toHaveLength(1);
    const s3 = stepChunks(probed.state, {
      type: 'answer', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
      response: rateLimited(30, 'r429-3'), now: 22_000, decode, empty: emptyData,
    });
    expect(s3.entries.get(started[2]!.key)?.part.status).toBe('waiting');
    expect(s3.rateLimit).toEqual({ resumeAt: 52_000, refused: 1, probe: probed.started[0]!.readId, response: r1 });
  });

  it('429 rule 3: 429 of probe increments refused, fails probe and waiting chunks at RATE_LIMIT_MAX_REFUSALS with this response, resets refused=0 and keeps resumeAt for early retry()', () => {
    expect(RATE_LIMIT_MAX_REFUSALS).toBe(3);
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2), ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
    // Refusal 1 (no episode -> refused=1)
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10, 'r1'), now: 0, decode, empty: emptyData,
    });
    const s2 = stepChunks(s1, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: rateLimited(10, 'r1b'), now: 0, decode, empty: emptyData,
    });
    expect(s2.rateLimit?.refused).toBe(1);

    // Probe 1 at t=10_000 gets 429 -> refused=2, probe=null, resumeAt=25_000
    const p1 = startChunks(s2, 10_000);
    const s3 = stepChunks(p1.state, {
      type: 'answer', epoch: p1.started[0]!.epoch, key: p1.started[0]!.key, readId: p1.started[0]!.readId,
      response: rateLimited(15, 'r2'), now: 10_000, decode, empty: emptyData,
    });
    expect(s3.entries.get(p1.started[0]!.key)?.part.status).toBe('waiting');
    expect(s3.rateLimit).toMatchObject({ resumeAt: 25_000, refused: 2, probe: null });

    // Probe 2 at t=25_000 gets 429 (refused===3) -> probe and waiting chunks fail with r3, refused resets to 0, resumeAt stays 45_000
    const p2 = startChunks(s3, 25_000);
    const r3 = rateLimited(20, 'r3');
    const s4 = stepChunks(p2.state, {
      type: 'answer', epoch: p2.started[0]!.epoch, key: p2.started[0]!.key, readId: p2.started[0]!.readId,
      response: r3, now: 25_000, decode, empty: emptyData,
    });
    expect(s4.entries.get('c0')?.part).toEqual({ status: 'failed', response: r3 });
    expect(s4.entries.get('c1')?.part).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
    expect(s4.rateLimit).toEqual({ resumeAt: 45_000, refused: 0, probe: null, response: r3 });

    // Early retry() at t=30_000 (< 45_000) puts failed chunks to waiting, waits until 45_000, then sends 1 probe
    const retried = stepChunks(s4, { type: 'retry' });
    expect(startChunks(retried, 30_000).started).toEqual([]);
    expect(nextRateLimitWakeAt(retried)).toBe(45_000);
    const afterDelay = startChunks(retried, 45_000);
    expect(afterDelay.started).toHaveLength(1);
    expect(afterDelay.state.rateLimit?.probe).toBe(afterDelay.started[0]!.readId);
  });

  it('gives no trace number to unsent waiting chunks when rate-limit refusals reach the limit', () => {
    const { state, started } = startChunks(openState(fiveChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
    expect(started.map(s => s.key)).toEqual(['c0', 'c1', 'c2']);
    let s = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c0', readId: started[0]!.readId,
      response: rateLimited(10, 'r1'), now: 0, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[1]!.epoch, key: 'c1', readId: started[1]!.readId,
      response: rateLimited(10, 'r1b'), now: 0, decode, empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[2]!.epoch, key: 'c2', readId: started[2]!.readId,
      response: rateLimited(10, 'r1c'), now: 0, decode, empty: emptyData,
    });
    const p1 = startChunks(s, 10_000);
    s = stepChunks(p1.state, {
      type: 'answer', epoch: p1.started[0]!.epoch, key: p1.started[0]!.key, readId: p1.started[0]!.readId,
      response: rateLimited(10, 'r2'), now: 10_000, decode, empty: emptyData,
    });
    const p2 = startChunks(s, 20_000);
    const r3 = rateLimited(10, 'r3');
    s = stepChunks(p2.state, {
      type: 'answer', epoch: p2.started[0]!.epoch, key: p2.started[0]!.key, readId: p2.started[0]!.readId,
      response: r3, now: 20_000, decode, empty: emptyData,
    });
    expect(s.entries.get(p2.started[0]!.key)?.part).toEqual({ status: 'failed', response: r3 });
    for (const key of ['c3', 'c4'] as const) {
      const part = s.entries.get(key)?.part;
      expect(part?.status).toBe('failed');
      if (part?.status === 'failed') expect(part.response.correlationId).toBe('');
    }
  });

  it('429 rule 4: any non-429 answer or rejection of the probe ends the episode; of another read has no effect on the episode', () => {
    const sixChunks = [...fiveChunks, chunk('c5', '2026-09-25T13:00:00', '2026-09-25T14:00:00')];
    const outcomes = [ok(['ok']), errResp('boom'), timeoutResp, tooLarge] as const;
    for (const resp of outcomes) {
      const { state, started } = startChunks(openState(sixChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
      const paused = stepChunks(state, {
        type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
        response: rateLimited(5), now: 0, decode, empty: emptyData,
      });
      const probed = startChunks(paused, 5_000);
      const probeRead = probed.started[0]!;

      // Non-probe answer leaves episode intact
      const afterOther = stepChunks(probed.state, {
        type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
        response: resp, now: 5_500, decode, empty: emptyData,
      });
      expect(afterOther.rateLimit).toBe(probed.state.rateLimit);
      // Non-probe rejection leaves episode intact
      const afterOtherReject = stepChunks(afterOther, {
        type: 'reject', epoch: started[2]!.epoch, key: started[2]!.key, readId: started[2]!.readId,
        error: new Error('net'),
      });
      expect(afterOtherReject.rateLimit).toBe(probed.state.rateLimit);

      // Probe non-429 answer ends episode and restores full concurrency
      const afterProbe = stepChunks(afterOtherReject, {
        type: 'answer', epoch: probeRead.epoch, key: probeRead.key, readId: probeRead.readId,
        response: resp, now: 6_000, decode, empty: emptyData,
      });
      expect(afterProbe.rateLimit).toBeNull();
      expect(startChunks(afterProbe, 6_000).started).toHaveLength(3);
    }

    // Probe rejection also ends the episode
    const { state, started } = startChunks(openState(fiveChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(5), now: 0, decode, empty: emptyData,
    });
    const probed = startChunks(paused, 5_000);
    const afterProbeReject = stepChunks(probed.state, {
      type: 'reject', epoch: probed.started[0]!.epoch, key: probed.started[0]!.key, readId: probed.started[0]!.readId,
      error: new Error('net'),
    });
    expect(afterProbeReject.rateLimit).toBeNull();
  });

  it('429 rule 5: at now >= resumeAt with probe null, waiting work and <3 in flight starts exactly one probe and nothing else while episode lives', () => {
    const { state, started } = startChunks(openState(fiveChunks, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(1), now: 0, decode, empty: emptyData,
    });
    // Before resumeAt: nothing starts
    expect(startChunks(paused, 999).started).toEqual([]);
    // At resumeAt with 2 pre-pause reads in flight (< 3): starts 1 probe
    const atResume = startChunks(paused, 1_000);
    expect(atResume.started).toHaveLength(1);
    expect(atResume.state.rateLimit?.probe).toBe(atResume.started[0]!.readId);
    // While probe is out: nothing else starts even if a pre-pause read finishes
    const afterOther = stepChunks(atResume.state, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['r1']), now: 1_100, decode, empty: emptyData,
    });
    expect(startChunks(afterOther, 1_100).started).toEqual([]);
  });

  it('429 rule 6: suspend, closed gate, list removal clear an aborted/removed probe while keeping resumeAt and refused; first change keeps live probe', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2), ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 0);
    const s1 = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10), now: 0, decode, empty: emptyData,
    });
    const p1 = startChunks(s1, 10_000);
    const s2 = stepChunks(p1.state, {
      type: 'answer', epoch: p1.started[0]!.epoch, key: p1.started[0]!.key, readId: p1.started[0]!.readId,
      response: rateLimited(15), now: 10_000, decode, empty: emptyData,
    });
    const p2 = startChunks(s2, 25_000);
    expect(p2.state.rateLimit).toMatchObject({ resumeAt: 25_000, refused: 2, probe: p2.started[0]!.readId });

    // first change keeps probe, resumeAt, and refused
    const firstChanged = stepChunks(p2.state, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: fiveChunks.slice(0, 2),
      first: ['2026-09-25T09:00:00', '2026-09-25T10:00:00'],
    });
    expect(firstChanged.rateLimit).toEqual(p2.state.rateLimit);

    // suspend clears probe, keeps resumeAt and refused
    const suspended = stepChunks(p2.state, { type: 'suspend' });
    expect(suspended.rateLimit).toMatchObject({ resumeAt: 25_000, refused: 2, probe: null });

    // closed gate clears probe, keeps resumeAt and refused
    const closedGate = stepChunks(p2.state, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', gateOpen: false, chunks: fiveChunks.slice(0, 2), first: p2.state.first,
    });
    expect(closedGate.rateLimit).toMatchObject({ resumeAt: 25_000, refused: 2, probe: null });

    // empty list clears probe, keeps resumeAt and refused
    const emptied = stepChunks(p2.state, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: [], first: p2.state.first,
    });
    expect(emptied.rateLimit).toMatchObject({ resumeAt: 25_000, refused: 2, probe: null });
  });

  it('429 rule 7: a new readIdentity or retry() out of a denial ends the episode', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 2)), 0);
    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10), now: 0, decode, empty: emptyData,
    });
    expect(paused.rateLimit).not.toBeNull();

    const newIdentity = stepChunks(paused, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-2', chunks: fiveChunks.slice(0, 2), first: paused.first,
    });
    expect(newIdentity.rateLimit).toBeNull();

    // Denial clears episode; retry() out of denial keeps episode null
    const denied = stepChunks(paused, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: forbidden, now: 1_000, decode, empty: emptyData,
    });
    expect(denied.rateLimit).toBeNull();
    const afterRetry = stepChunks(denied, { type: 'retry' });
    expect(afterRetry.rateLimit).toBeNull();
  });

  it('429 rule 8: nextRateLimitWakeAt returns resumeAt only when waiting, no probe is out, and <3 in flight', () => {
    const { state, started } = startChunks(openState(fiveChunks.slice(0, 4)), 0);
    expect(nextRateLimitWakeAt(state)).toBeNull();

    const paused = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: started[0]!.key, readId: started[0]!.readId,
      response: rateLimited(10), now: 1_000, decode, empty: emptyData,
    });
    expect(nextRateLimitWakeAt(paused)).toBe(11_000);

    // When probe is out (even with <3 in flight and another chunk still waiting) -> null
    const probed = startChunks(paused, 11_000);
    const probedWithSlot = stepChunks(probed.state, {
      type: 'answer', epoch: started[1]!.epoch, key: started[1]!.key, readId: started[1]!.readId,
      response: ok(['r1']), now: 11_100, decode, empty: emptyData,
    });
    expect(nextRateLimitWakeAt(probedWithSlot)).toBeNull();

    // When nothing waits (empty list) -> null
    const emptied = stepChunks(paused, {
      type: 'bind', accessKey: 'acc-1', readIdentity: 'id-1', chunks: [], first: paused.first,
    });
    expect(nextRateLimitWakeAt(emptied)).toBeNull();
  });

  it('finding 8: precomputes priority order on bind and does not recompute order on answers', () => {
    const shuffled = [fiveChunks[4]!, fiveChunks[1]!, fiveChunks[3]!, fiveChunks[0]!, fiveChunks[2]!];
    const s0 = openState(shuffled, ['2026-09-25T10:00:00', '2026-09-25T11:00:00']);
    expect(s0.order).toEqual(['c2', 'c1', 'c3', 'c0', 'c4']);

    const step1 = startChunks(s0, 1000);
    expect(step1.state.order).toBe(s0.order);
    const s1 = stepChunks(step1.state, {
      type: 'answer', epoch: step1.started[0]!.epoch, key: step1.started[0]!.key, readId: step1.started[0]!.readId,
      response: ok(['ok']), now: 1100, decode, empty: emptyData,
    });
    expect(s1.order).toBe(s0.order);
    const step2 = startChunks(s1, 1100);
    expect(step2.state.order).toBe(s0.order);
    expect(step2.started.map(s => s.key)).toEqual(['c0']);
  });

  it('finding G: preview cache is keyed by both binding identity and published state revision', async () => {
    let resolveRead!: (result: { response: MenuQueryResponse<Raw> }) => void;
    const binding1 = {
      accessKey: 'acc-1',
      readIdentity: 'id-1',
      gateOpen: true,
      chunks: fiveChunks.slice(0, 1),
      first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'] as readonly [string, string],
    };
    const binding2 = {
      ...binding1,
      first: ['2026-09-25T09:00:00', '2026-09-25T10:00:00'] as readonly [string, string],
    };

    const store = createChunksStore<Params, Raw, Decoded>({ current: {
      binding: binding1,
      read: () => new Promise<{ response: MenuQueryResponse<Raw> }>(r => { resolveRead = r; }),
      decode,
      empty: emptyData,
      acceptRefusal: () => {},
    } });
    store.bind(binding1);
    store.reveal();
    store.mount();

    // Preview of noncommitted binding2 is open and referentially stable within this revision
    const p1 = store.view(binding2);
    expect(p1.status).toBe('open');
    expect(store.view(binding2)).toBe(p1);

    // Deliver immediate denial -> store revision advances
    resolveRead({ response: forbidden });
    await new Promise(r => setTimeout(r, 0));

    // Same noncommitted binding2 object now sees the denied snapshot and stays stable within the new revision
    const p2 = store.view(binding2);
    expect(p2.status).toBe('denied');
    expect(store.view(binding2)).toBe(p2);
    store.unmount();
  });

  it('finding O: decoder throwing chunk_version_changed, not_found, or http_404 is a retryable local failure, unlike real server answers', () => {
    const three = fiveChunks.slice(0, 3);
    const { state, started } = startChunks(openState(three, ['2026-09-25T08:00:00', '2026-09-25T09:00:00']), 1000);
    const throwMsg = (msg: string) => (): Decoded => { throw msg; };

    let s = stepChunks(state, {
      type: 'answer', epoch: started[0]!.epoch, key: 'c0', readId: started[0]!.readId,
      response: ok(['a']), now: 1100, decode: throwMsg('chunk_version_changed'), empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[1]!.epoch, key: 'c1', readId: started[1]!.readId,
      response: ok(['b']), now: 1100, decode: throwMsg('not_found'), empty: emptyData,
    });
    s = stepChunks(s, {
      type: 'answer', epoch: started[2]!.epoch, key: 'c2', readId: started[2]!.readId,
      response: ok(['c']), now: 1100, decode: throwMsg('http_404'), empty: emptyData,
    });

    expect(isChunksOutdated(s)).toBe(false);
    expect(s.entries.get('c0')?.part.status).toBe('failed');
    expect(s.entries.get('c1')?.part.status).toBe('failed');
    expect(s.entries.get('c2')?.part.status).toBe('failed');

    // Every local decoder failure is retryable (single-key and all-keys)
    const retriedSingle = stepChunks(s, { type: 'retry', key: 'c0' });
    expect(retriedSingle.entries.get('c0')?.part.status).toBe('waiting');
    const retriedAll = stepChunks(s, { type: 'retry' });
    expect(retriedAll.entries.get('c0')?.part.status).toBe('waiting');
    expect(retriedAll.entries.get('c1')?.part.status).toBe('waiting');
    expect(retriedAll.entries.get('c2')?.part.status).toBe('waiting');

    // Now the same words as real server answers: chunk_version_changed is outdated and non-retryable
    const step2 = startChunks(retriedAll, 1200);
    let s2 = stepChunks(step2.state, {
      type: 'answer', epoch: step2.started[0]!.epoch, key: 'c0', readId: step2.started[0]!.readId,
      response: errResp('chunk_version_changed'), now: 1300, decode, empty: emptyData,
    });
    s2 = stepChunks(s2, {
      type: 'answer', epoch: step2.started[1]!.epoch, key: 'c1', readId: step2.started[1]!.readId,
      response: errResp('not_found'), now: 1300, decode, empty: emptyData,
    });
    s2 = stepChunks(s2, {
      type: 'answer', epoch: step2.started[2]!.epoch, key: 'c2', readId: step2.started[2]!.readId,
      response: errResp('http_404'), now: 1300, decode, empty: emptyData,
    });

    expect(isChunksOutdated(s2)).toBe(true);
    expect(stepChunks(s2, { type: 'retry', key: 'c0' })).toBe(s2);
    const retriedServer = stepChunks(s2, { type: 'retry' });
    expect(retriedServer.entries.get('c0')?.part.status).toBe('failed');
    expect(retriedServer.entries.get('c1')?.part.status).toBe('waiting');
    expect(retriedServer.entries.get('c2')?.part.status).toBe('waiting');
  });
});
