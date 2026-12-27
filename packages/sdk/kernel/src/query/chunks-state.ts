import type { ApiResponse } from '@ap/contracts';
import { classifyProtectedRead } from './protected-read-result';
import { errorEnvelope } from './query';

/** At most this many chunk reads run at once under normal operation. */
export const MAX_CONCURRENT_CHUNK_READS = 3;
/** Minimum wait on HTTP 429 so a Retry-After of 0 cannot spin in a tight loop. */
export const RATE_LIMIT_MIN_DELAY_MS = 1_000;
/** Wait when HTTP 429 carries no usable Retry-After delay. */
export const RATE_LIMIT_DEFAULT_DELAY_MS = 60_000;
/** Cap on a single server Retry-After wait. */
export const RATE_LIMIT_MAX_DELAY_MS = 60_000;
/** After this long without any answered chunk during rate limiting, waiting chunks fail. */
export const RATE_LIMIT_GIVE_UP_MS = 120_000;
/** Server error message signalling that the requested chunk version has changed. */
export const CHUNK_VERSION_CHANGED_MESSAGE = 'chunk_version_changed';

export type ChunkTimeParams = { readonly from: string; readonly to: string };

export type ChunkInput<P extends ChunkTimeParams> = {
  readonly key: string;
  readonly params: P;
  readonly paramsHash: string;
};

export type ChunkPart<D, T> =
  | { readonly status: 'waiting' }
  | { readonly status: 'reading' }
  | { readonly status: 'ready'; readonly data: D; readonly response: ApiResponse<T> }
  | { readonly status: 'failed'; readonly response: ApiResponse<T> };

export type RateLimitState<T> =
  | { readonly mode: 'paused'; readonly resumeAt: number; readonly deadlineAt: number | null; readonly lastResponse: ApiResponse<T> }
  | { readonly mode: 'probing'; readonly deadlineAt: number | null; readonly lastResponse: ApiResponse<T> };

export type ChunkEntry<P extends ChunkTimeParams, D, T> = {
  readonly key: string;
  readonly params: P;
  readonly paramsHash: string;
  readonly part: ChunkPart<D, T>;
  readonly readId: number | null;
};

export type ChunksMachineState<P extends ChunkTimeParams, D, T> = {
  readonly accessKey: string;
  readonly readIdentity: string;
  readonly gateOpen: boolean;
  readonly epoch: number;
  readonly nextReadId: number;
  readonly denial: ApiResponse<T> | null;
  readonly entries: ReadonlyMap<string, ChunkEntry<P, D, T>>;
  readonly first: readonly [from: string, to: string];
  readonly rateLimit: RateLimitState<T> | null;
};

export type StartedChunkRead<P extends ChunkTimeParams> = {
  readonly key: string;
  readonly params: P;
  readonly epoch: number;
  readonly readId: number;
};

export type ChunksBinding<P extends ChunkTimeParams> = {
  readonly accessKey: string;
  readonly readIdentity: string;
  readonly gateOpen?: boolean;
  readonly chunks: readonly ChunkInput<P>[];
  readonly first: readonly [from: string, to: string];
};

export type ChunksEvent<P extends ChunkTimeParams, D, T> =
  | ({ readonly type: 'bind' } & ChunksBinding<P>)
  | {
    readonly type: 'answer';
    readonly epoch: number;
    readonly key: string;
    readonly readId: number;
    readonly response: ApiResponse<T>;
    readonly now: number;
    readonly decode: (data: T, params: P) => D;
    readonly empty: T;
    readonly canRead?: boolean;
  }
  | {
    readonly type: 'reject';
    readonly epoch: number;
    readonly key: string;
    readonly readId: number;
    readonly error: unknown;
  }
  | { readonly type: 'tick'; readonly now: number }
  | { readonly type: 'retry'; readonly key?: string }
  | { readonly type: 'pauseWait' }
  | { readonly type: 'suspend' };

const CALENDAR_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function parseTimeMs(value: string): number {
  const match = CALENDAR_TIME.exec(value);
  if (match) {
    const [y, mo, d, h, mi, s] = match.slice(1).map(Number) as [number, number, number, number, number, number];
    return Date.UTC(y, mo - 1, d, h, mi, s);
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function isChunkVersionChanged(response: ApiResponse<unknown>): boolean {
  return response.outcome === 'error' && response.message === CHUNK_VERSION_CHANGED_MESSAGE;
}

export function isRetryableChunkFailure(response: ApiResponse<unknown>): boolean {
  if (response.outcome === 'too_large') return false;
  if (isChunkVersionChanged(response)) return false;
  return true;
}

export function rateLimitDelayMs(response: ApiResponse<unknown>): number {
  const seconds = response.capacity?.retryAfterSeconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return RATE_LIMIT_DEFAULT_DELAY_MS;
  }
  return Math.max(RATE_LIMIT_MIN_DELAY_MS, Math.min(seconds * 1000, RATE_LIMIT_MAX_DELAY_MS));
}

export function isChunksOutdated<P extends ChunkTimeParams, D, T>(state: ChunksMachineState<P, D, T>): boolean {
  if (state.denial !== null) return false;
  for (const entry of state.entries.values()) {
    if (entry.part.status === 'failed' && isChunkVersionChanged(entry.part.response)) return true;
  }
  return false;
}

export function nextRateLimitWakeAt<P extends ChunkTimeParams, D, T>(state: ChunksMachineState<P, D, T>): number | null {
  if (state.denial !== null || state.rateLimit === null) return null;
  if (state.rateLimit.mode === 'paused') {
    return state.rateLimit.deadlineAt === null
      ? state.rateLimit.resumeAt
      : Math.min(state.rateLimit.resumeAt, state.rateLimit.deadlineAt);
  }
  return state.rateLimit.deadlineAt;
}

export function toPartsMap<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
): ReadonlyMap<string, ChunkPart<D, T>> {
  const parts = new Map<string, ChunkPart<D, T>>();
  for (const [key, entry] of state.entries) {
    parts.set(key, entry.part);
  }
  return parts;
}

function waitingEntries<P extends ChunkTimeParams, D, T>(
  chunks: readonly ChunkInput<P>[],
): ReadonlyMap<string, ChunkEntry<P, D, T>> {
  const entries = new Map<string, ChunkEntry<P, D, T>>();
  for (const chunk of chunks) {
    entries.set(chunk.key, {
      key: chunk.key,
      params: chunk.params,
      paramsHash: chunk.paramsHash,
      part: { status: 'waiting' },
      readId: null,
    });
  }
  return entries;
}

function hasPendingWork<P extends ChunkTimeParams, D, T>(entries: ReadonlyMap<string, ChunkEntry<P, D, T>>): boolean {
  for (const entry of entries.values()) {
    if (entry.part.status === 'waiting' || entry.part.status === 'reading') return true;
  }
  return false;
}

function failWaitingEntries<P extends ChunkTimeParams, D, T>(
  entries: ReadonlyMap<string, ChunkEntry<P, D, T>>,
  response: ApiResponse<T>,
): ReadonlyMap<string, ChunkEntry<P, D, T>> {
  let changed = false;
  const next = new Map<string, ChunkEntry<P, D, T>>();
  for (const [key, entry] of entries) {
    if (entry.part.status === 'waiting') {
      changed = true;
      next.set(key, { ...entry, part: { status: 'failed', response }, readId: null });
    } else {
      next.set(key, entry);
    }
  }
  return changed ? next : entries;
}

export function initialChunksState<P extends ChunkTimeParams, D, T>(
  binding: ChunksBinding<P>,
  epoch = 0,
  nextReadId = 1,
): ChunksMachineState<P, D, T> {
  return {
    accessKey: binding.accessKey,
    readIdentity: binding.readIdentity,
    gateOpen: binding.gateOpen ?? true,
    epoch,
    nextReadId,
    denial: null,
    entries: waitingEntries(binding.chunks),
    first: binding.first,
    rateLimit: null,
  };
}

function chunkOrderKey(params: ChunkTimeParams, firstStart: number, firstEnd: number): readonly [tier: number, distance: number, from: number, to: number] {
  const cFrom = parseTimeMs(params.from);
  const cTo = parseTimeMs(params.to);
  const overlaps = firstStart < firstEnd
    ? cFrom < firstEnd && cTo > firstStart
    : cFrom <= firstStart && firstStart <= cTo;
  if (overlaps) return [0, 0, cFrom, cTo];
  const distance = cTo <= firstStart ? firstStart - cTo : cFrom - firstEnd;
  return [1, distance, cFrom, cTo];
}

function compareWaiting<P extends ChunkTimeParams, D, T>(
  a: ChunkEntry<P, D, T>,
  b: ChunkEntry<P, D, T>,
  firstStart: number,
  firstEnd: number,
): number {
  const [aTier, aDist, aFrom, aTo] = chunkOrderKey(a.params, firstStart, firstEnd);
  const [bTier, bDist, bFrom, bTo] = chunkOrderKey(b.params, firstStart, firstEnd);
  if (aTier !== bTier) return aTier - bTier;
  if (aDist !== bDist) return aDist - bDist;
  if (aFrom !== bFrom) return aFrom - bFrom;
  if (aTo !== bTo) return aTo - bTo;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export function stepChunks<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
  event: ChunksEvent<P, D, T>,
): ChunksMachineState<P, D, T> {
  switch (event.type) {
    case 'bind': {
      const nextGateOpen = event.gateOpen ?? true;
      if (event.accessKey !== state.accessKey) {
        return initialChunksState(event, state.epoch + 1, state.nextReadId);
      }
      if (event.readIdentity !== state.readIdentity) {
        return {
          ...state,
          readIdentity: event.readIdentity,
          gateOpen: nextGateOpen,
          epoch: state.epoch + 1,
          entries: waitingEntries(event.chunks),
          first: event.first,
          rateLimit: null,
        };
      }
      if (state.gateOpen !== nextGateOpen) {
        const nextEntries = waitingEntries<P, D, T>(event.chunks);
        const nextRateLimit = state.rateLimit && hasPendingWork(nextEntries)
          ? (nextGateOpen ? state.rateLimit : { ...state.rateLimit, deadlineAt: null })
          : null;
        return {
          ...state,
          gateOpen: nextGateOpen,
          epoch: state.epoch + 1,
          entries: nextEntries,
          first: event.first,
          rateLimit: nextRateLimit,
        };
      }
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      let entriesChanged = event.chunks.length !== state.entries.size;
      for (const chunk of event.chunks) {
        const existing = state.entries.get(chunk.key);
        if (state.denial === null && nextGateOpen && existing && existing.paramsHash === chunk.paramsHash) {
          nextEntries.set(chunk.key, existing);
        } else {
          entriesChanged = true;
          nextEntries.set(chunk.key, {
            key: chunk.key,
            params: chunk.params,
            paramsHash: chunk.paramsHash,
            part: { status: 'waiting' },
            readId: null,
          });
        }
      }
      const firstChanged = event.first[0] !== state.first[0] || event.first[1] !== state.first[1];
      const nextRateLimit = state.rateLimit && hasPendingWork(nextEntries) ? state.rateLimit : null;
      if (!entriesChanged && !firstChanged && nextRateLimit === state.rateLimit) return state;
      return {
        ...state,
        entries: entriesChanged ? nextEntries : state.entries,
        first: firstChanged ? event.first : state.first,
        rateLimit: nextRateLimit,
      };
    }

    case 'answer': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const { response, now } = event;
      const canRead = event.canRead ?? true;

      if (response.capacity?.reason === 'rate_limit') {
        const nextEntries = new Map(state.entries);
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null });
        const deadlineAt = !canRead
          ? null
          : (state.rateLimit?.deadlineAt ?? now + RATE_LIMIT_GIVE_UP_MS);
        if (deadlineAt !== null && now >= deadlineAt) {
          return {
            ...state,
            entries: failWaitingEntries(nextEntries, response),
            rateLimit: null,
          };
        }
        const delay = rateLimitDelayMs(response);
        const resumeAt = state.rateLimit?.mode === 'paused'
          ? Math.max(state.rateLimit.resumeAt, now + delay)
          : now + delay;
        return {
          ...state,
          entries: nextEntries,
          rateLimit: { mode: 'paused', resumeAt, deadlineAt, lastResponse: response },
        };
      }

      const classified = classifyProtectedRead({ status: 'done', response }, true);
      if (classified.status === 'denied') {
        const reset = new Map<string, ChunkEntry<P, D, T>>();
        for (const [key, item] of state.entries) {
          reset.set(key, { ...item, part: { status: 'waiting' }, readId: null });
        }
        return {
          ...state,
          epoch: state.epoch + 1,
          denial: classified.response,
          entries: reset,
          rateLimit: null,
        };
      }

      const nextEntries = new Map(state.entries);
      if (classified.status === 'answered') {
        const rawData = classified.response.outcome === 'empty' ? (classified.data ?? event.empty) : classified.data;
        if (rawData === null || rawData === undefined) {
          nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: classified.response }, readId: null });
        } else {
          try {
            const decoded = event.decode(rawData, entry.params);
            nextEntries.set(event.key, { ...entry, part: { status: 'ready', data: decoded, response: classified.response }, readId: null });
          } catch (error) {
            nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: errorEnvelope(error) }, readId: null });
          }
        }
      } else {
        nextEntries.set(event.key, { ...entry, part: { status: 'failed', response }, readId: null });
      }
      let nextRateLimit = state.rateLimit;
      if (nextRateLimit?.mode === 'probing') {
        nextRateLimit = null;
      } else if (nextRateLimit?.mode === 'paused') {
        nextRateLimit = {
          ...nextRateLimit,
          deadlineAt: canRead ? now + RATE_LIMIT_GIVE_UP_MS : null,
        };
      }
      if (nextRateLimit && !hasPendingWork(nextEntries)) nextRateLimit = null;
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit };
    }

    case 'reject': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const nextEntries = new Map(state.entries);
      nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: errorEnvelope(event.error) }, readId: null });
      const nextRateLimit = state.rateLimit && hasPendingWork(nextEntries) ? state.rateLimit : null;
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit };
    }

    case 'tick': {
      if (state.denial !== null || state.rateLimit === null) return state;
      const deadlineAt = state.rateLimit.deadlineAt ?? (event.now + RATE_LIMIT_GIVE_UP_MS);
      if (event.now >= deadlineAt) {
        return {
          ...state,
          entries: failWaitingEntries(state.entries, state.rateLimit.lastResponse),
          rateLimit: null,
        };
      }
      if (state.rateLimit.mode === 'paused' && event.now >= state.rateLimit.resumeAt) {
        return {
          ...state,
          rateLimit: {
            mode: 'probing',
            deadlineAt,
            lastResponse: state.rateLimit.lastResponse,
          },
        };
      }
      if (deadlineAt !== state.rateLimit.deadlineAt) {
        return {
          ...state,
          rateLimit: { ...state.rateLimit, deadlineAt },
        };
      }
      return state;
    }

    case 'retry': {
      if (state.denial !== null) {
        if (event.key !== undefined) return state;
        const reset = new Map<string, ChunkEntry<P, D, T>>();
        for (const [key, item] of state.entries) {
          reset.set(key, { ...item, part: { status: 'waiting' }, readId: null });
        }
        return {
          ...state,
          epoch: state.epoch + 1,
          denial: null,
          entries: reset,
          rateLimit: null,
        };
      }
      if (event.key !== undefined) {
        const entry = state.entries.get(event.key);
        if (!entry || entry.part.status !== 'failed' || !isRetryableChunkFailure(entry.part.response)) return state;
        const nextEntries = new Map(state.entries);
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null });
        return { ...state, entries: nextEntries };
      }
      let changed = false;
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      for (const [key, entry] of state.entries) {
        if (entry.part.status === 'failed' && isRetryableChunkFailure(entry.part.response)) {
          changed = true;
          nextEntries.set(key, { ...entry, part: { status: 'waiting' }, readId: null });
        } else {
          nextEntries.set(key, entry);
        }
      }
      return changed ? { ...state, entries: nextEntries } : state;
    }

    case 'pauseWait': {
      if (state.rateLimit === null || state.rateLimit.deadlineAt === null) return state;
      return {
        ...state,
        rateLimit: { ...state.rateLimit, deadlineAt: null },
      };
    }

    case 'suspend': {
      let readingCount = 0;
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      for (const [key, entry] of state.entries) {
        if (entry.part.status === 'reading') {
          readingCount += 1;
          nextEntries.set(key, { ...entry, part: { status: 'waiting' }, readId: null });
        } else {
          nextEntries.set(key, entry);
        }
      }
      const nextRateLimit = state.rateLimit && state.rateLimit.deadlineAt !== null
        ? { ...state.rateLimit, deadlineAt: null }
        : state.rateLimit;
      if (readingCount === 0 && nextRateLimit === state.rateLimit) return state;
      return {
        ...state,
        epoch: readingCount > 0 ? state.epoch + 1 : state.epoch,
        entries: readingCount > 0 ? nextEntries : state.entries,
        rateLimit: nextRateLimit,
      };
    }
  }
}

/**
 * Selects up to the current concurrency limit of waiting chunks (ordered by `first`),
 * transitions them to `reading`, and returns the updated state plus the reads to launch.
 */
export function startChunks<P extends ChunkTimeParams, D, T>(
  initial: ChunksMachineState<P, D, T>,
  now: number,
): { state: ChunksMachineState<P, D, T>; started: readonly StartedChunkRead<P>[] } {
  const state = stepChunks(initial, { type: 'tick', now });
  if (state.denial !== null || state.rateLimit?.mode === 'paused') {
    return { state, started: [] };
  }
  const limit = state.rateLimit?.mode === 'probing' ? 1 : MAX_CONCURRENT_CHUNK_READS;
  let inFlight = 0;
  const waiting: ChunkEntry<P, D, T>[] = [];
  for (const entry of state.entries.values()) {
    if (entry.part.status === 'reading') inFlight += 1;
    else if (entry.part.status === 'waiting') waiting.push(entry);
  }
  const available = Math.max(0, limit - inFlight);
  if (available === 0 || waiting.length === 0) {
    return { state, started: [] };
  }
  const f0 = parseTimeMs(state.first[0]);
  const f1 = parseTimeMs(state.first[1]);
  const firstStart = Math.min(f0, f1);
  const firstEnd = Math.max(f0, f1);
  waiting.sort((a, b) => compareWaiting(a, b, firstStart, firstEnd));

  const chosen = waiting.slice(0, available);
  const nextEntries = new Map(state.entries);
  let nextReadId = state.nextReadId;
  const started: StartedChunkRead<P>[] = [];
  for (const entry of chosen) {
    const readId = nextReadId;
    nextReadId += 1;
    nextEntries.set(entry.key, { ...entry, part: { status: 'reading' }, readId });
    started.push({ key: entry.key, params: entry.params, epoch: state.epoch, readId });
  }
  return {
    state: { ...state, nextReadId, entries: nextEntries },
    started,
  };
}
