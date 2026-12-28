import type { ApiResponse, MenuQueryResponse } from '@ap/contracts';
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

/**
 * One rate-limit waiting episode that belongs to the read identity:
 * - A 429 on any read: the chunk waits, `resumeAt` = the later of the two, and if it was the probe, `probe` = null. `deadlineAt` does not move.
 * - `now >= resumeAt`, no probe, something waits, fewer than 3 reads in flight: start exactly one read and record its id as the probe. Nothing else starts during an episode. Reads from before the pause do not count as the probe.
 * - A non-429 answer of the probe ends the episode. A non-429 answer of an older read only moves `deadlineAt` to 2 minutes from now.
 * - The deadline: the waiting chunks fail with `response`. If a probe is still out, the episode stays with `expired: true`; its non-429 answer is handled as usual, its 429 makes that chunk fail; either ends the episode. `retry()` of failed chunks ends an expired episode.
 * - A list change, also to an empty list, keeps the episode; with nothing waiting there is no timer and `deadlineAt` is null, and the two minutes start again when something waits and the hook can read.
 * - A change of read identity or `retry()` out of a denial ends it. A closed gate, hide or offline sets `deadlineAt` to null and keeps `resumeAt`, as now; a hidden probe is aborted and is then no longer the probe.
 */
export type RateLimitEpisode<T> = {
  readonly resumeAt: number;
  readonly deadlineAt: number | null;
  readonly probe: number | null;
  readonly expired: boolean;
  readonly response: MenuQueryResponse<T>;
};

export type AcceptedRefusal<T> = {
  /** Chunk key for a missing-resource failure, or `null` for a latched `forbidden` denial. */
  readonly key: string | null;
  readonly response: ApiResponse<T>;
};

export type ChunkEntry<P extends ChunkTimeParams, D, T> = {
  readonly key: string;
  readonly params: P;
  readonly paramsHash: string;
  readonly fromMs: number;
  readonly toMs: number;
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
  readonly firstStart: number;
  readonly firstEnd: number;
  readonly order: readonly string[];
  readonly rateLimit: RateLimitEpisode<T> | null;
  readonly refusals: readonly AcceptedRefusal<T>[];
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
    readonly response: MenuQueryResponse<T>;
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
    return Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    );
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function parseFirstBounds(first: readonly [from: string, to: string]): readonly [start: number, end: number] {
  const f0 = parseTimeMs(first[0]);
  const f1 = parseTimeMs(first[1]);
  return f0 <= f1 ? [f0, f1] : [f1, f0];
}

export function isChunkVersionChanged(response: ApiResponse<unknown>): boolean {
  return response.outcome === 'error' && response.message === CHUNK_VERSION_CHANGED_MESSAGE;
}

export function isRetryableChunkFailure(response: ApiResponse<unknown>): boolean {
  if (response.outcome === 'too_large') return false;
  if (isChunkVersionChanged(response)) return false;
  return true;
}

function isNotFoundRefusal(response: ApiResponse<unknown>): boolean {
  return response.outcome === 'error' && (response.message === 'http_404' || response.message === 'not_found');
}

export function rateLimitDelayMs(response: MenuQueryResponse<unknown>): number {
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

function hasWaiting<P extends ChunkTimeParams, D, T>(entries: ReadonlyMap<string, ChunkEntry<P, D, T>>): boolean {
  for (const entry of entries.values()) {
    if (entry.part.status === 'waiting') return true;
  }
  return false;
}

function hasReadingId<P extends ChunkTimeParams, D, T>(entries: ReadonlyMap<string, ChunkEntry<P, D, T>>, readId: number): boolean {
  for (const entry of entries.values()) {
    if (entry.part.status === 'reading' && entry.readId === readId) return true;
  }
  return false;
}

export function nextRateLimitWakeAt<P extends ChunkTimeParams, D, T>(state: ChunksMachineState<P, D, T>): number | null {
  if (state.denial !== null || state.rateLimit === null || state.rateLimit.expired) return null;
  let waiting = false;
  let inFlight = 0;
  for (const entry of state.entries.values()) {
    if (entry.part.status === 'waiting') waiting = true;
    else if (entry.part.status === 'reading') inFlight += 1;
  }
  if (!waiting) return null;
  if (state.rateLimit.probe === null && inFlight < MAX_CONCURRENT_CHUNK_READS) {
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

function makeWaitingEntry<P extends ChunkTimeParams, D, T>(chunk: ChunkInput<P>): ChunkEntry<P, D, T> {
  return {
    key: chunk.key,
    params: chunk.params,
    paramsHash: chunk.paramsHash,
    fromMs: parseTimeMs(chunk.params.from),
    toMs: parseTimeMs(chunk.params.to),
    part: { status: 'waiting' },
    readId: null,
  };
}

function waitingEntries<P extends ChunkTimeParams, D, T>(
  chunks: readonly ChunkInput<P>[],
): ReadonlyMap<string, ChunkEntry<P, D, T>> {
  const entries = new Map<string, ChunkEntry<P, D, T>>();
  for (const chunk of chunks) {
    entries.set(chunk.key, makeWaitingEntry(chunk));
  }
  return entries;
}

function entryDistance(entry: { readonly fromMs: number; readonly toMs: number }, firstStart: number, firstEnd: number): number {
  const overlaps = firstStart < firstEnd
    ? entry.fromMs < firstEnd && entry.toMs > firstStart
    : entry.fromMs <= firstStart && firstStart <= entry.toMs;
  if (overlaps) return -1;
  return entry.toMs <= firstStart ? firstStart - entry.toMs : entry.fromMs - firstEnd;
}

function computeOrder<P extends ChunkTimeParams, D, T>(
  entries: ReadonlyMap<string, ChunkEntry<P, D, T>>,
  firstStart: number,
  firstEnd: number,
): readonly string[] {
  const list = Array.from(entries.values());
  list.sort((a, b) => {
    const aDist = entryDistance(a, firstStart, firstEnd);
    const bDist = entryDistance(b, firstStart, firstEnd);
    if (aDist !== bDist) return aDist - bDist;
    if (a.fromMs !== b.fromMs) return a.fromMs - b.fromMs;
    if (a.toMs !== b.toMs) return a.toMs - b.toMs;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return list.map(entry => entry.key);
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
  const entries = waitingEntries<P, D, T>(binding.chunks);
  const [firstStart, firstEnd] = parseFirstBounds(binding.first);
  return {
    accessKey: binding.accessKey,
    readIdentity: binding.readIdentity,
    gateOpen: binding.gateOpen ?? true,
    epoch,
    nextReadId,
    denial: null,
    entries,
    first: binding.first,
    firstStart,
    firstEnd,
    order: computeOrder(entries, firstStart, firstEnd),
    rateLimit: null,
    refusals: [],
  };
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
        const entries = waitingEntries<P, D, T>(event.chunks);
        const [firstStart, firstEnd] = parseFirstBounds(event.first);
        return {
          ...state,
          readIdentity: event.readIdentity,
          gateOpen: nextGateOpen,
          epoch: state.epoch + 1,
          entries,
          first: event.first,
          firstStart,
          firstEnd,
          order: computeOrder(entries, firstStart, firstEnd),
          rateLimit: null,
          refusals: state.denial !== null ? state.refusals : [],
        };
      }
      if (state.gateOpen !== nextGateOpen) {
        const entries = waitingEntries<P, D, T>(event.chunks);
        const [firstStart, firstEnd] = parseFirstBounds(event.first);
        // Gate transitions abort any in-flight probe; an expired episode with no probe left ends.
        const nextRateLimit = state.rateLimit === null || state.rateLimit.expired
          ? null
          : { ...state.rateLimit, deadlineAt: null, probe: null };
        return {
          ...state,
          gateOpen: nextGateOpen,
          epoch: state.epoch + 1,
          entries,
          first: event.first,
          firstStart,
          firstEnd,
          order: computeOrder(entries, firstStart, firstEnd),
          rateLimit: nextRateLimit,
          refusals: state.denial !== null ? state.refusals : [],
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
          nextEntries.set(chunk.key, makeWaitingEntry(chunk));
        }
      }
      const firstChanged = event.first[0] !== state.first[0] || event.first[1] !== state.first[1];
      let nextRateLimit = state.rateLimit;
      if (nextRateLimit !== null) {
        const liveProbe = nextRateLimit.probe !== null && hasReadingId(nextEntries, nextRateLimit.probe)
          ? nextRateLimit.probe
          : null;
        if (nextRateLimit.expired && liveProbe === null) {
          nextRateLimit = null;
        } else {
          const nextDeadlineAt = hasWaiting(nextEntries) ? nextRateLimit.deadlineAt : null;
          if (liveProbe !== nextRateLimit.probe || nextDeadlineAt !== nextRateLimit.deadlineAt) {
            nextRateLimit = { ...nextRateLimit, probe: liveProbe, deadlineAt: nextDeadlineAt };
          }
        }
      }
      let nextRefusals = state.refusals;
      if (entriesChanged && state.refusals.length > 0) {
        const filtered = state.refusals.filter(r => {
          if (r.key === null) return state.denial !== null;
          const entry = nextEntries.get(r.key);
          return entry !== undefined && entry.part.status === 'failed' && entry.part.response === r.response;
        });
        if (filtered.length !== state.refusals.length) nextRefusals = filtered;
      }
      if (!entriesChanged && !firstChanged && nextRateLimit === state.rateLimit && nextRefusals === state.refusals) {
        return state;
      }
      const finalEntries = entriesChanged ? nextEntries : state.entries;
      const [firstStart, firstEnd] = firstChanged ? parseFirstBounds(event.first) : [state.firstStart, state.firstEnd];
      return {
        ...state,
        entries: finalEntries,
        first: firstChanged ? event.first : state.first,
        firstStart,
        firstEnd,
        order: entriesChanged || firstChanged ? computeOrder(finalEntries, firstStart, firstEnd) : state.order,
        rateLimit: nextRateLimit,
        refusals: nextRefusals,
      };
    }

    case 'answer': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const { response, now } = event;
      const canRead = event.canRead ?? true;

      if (response.capacity?.reason === 'rate_limit') {
        const existing = state.rateLimit;
        if (existing?.expired) {
          const nextEntries = new Map(state.entries);
          nextEntries.set(event.key, { ...entry, part: { status: 'failed', response }, readId: null });
          return {
            ...state,
            entries: nextEntries,
            rateLimit: event.readId === existing.probe ? null : existing,
          };
        }
        const nextEntries = new Map(state.entries);
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null });
        const deadlineAt = !canRead
          ? null
          : (existing?.deadlineAt ?? now + RATE_LIMIT_GIVE_UP_MS);
        if (deadlineAt !== null && now >= deadlineAt) {
          const remainingProbe = existing !== null && existing.probe !== null && existing.probe !== event.readId
            ? existing
            : null;
          return {
            ...state,
            entries: failWaitingEntries(nextEntries, response),
            rateLimit: remainingProbe !== null
              ? { ...remainingProbe, deadlineAt: null, expired: true, response }
              : null,
          };
        }
        const delay = rateLimitDelayMs(response);
        const resumeAt = existing ? Math.max(existing.resumeAt, now + delay) : now + delay;
        const probe = existing && existing.probe !== event.readId ? existing.probe : null;
        return {
          ...state,
          entries: nextEntries,
          rateLimit: { resumeAt, deadlineAt, probe, expired: false, response },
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
          refusals: [{ key: null, response: classified.response }],
        };
      }

      const nextEntries = new Map(state.entries);
      let addedRefusal: AcceptedRefusal<T> | null = null;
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
        if (isNotFoundRefusal(response)) {
          addedRefusal = { key: event.key, response };
        }
      }

      let nextRateLimit = state.rateLimit;
      if (nextRateLimit !== null) {
        if (event.readId === nextRateLimit.probe) {
          nextRateLimit = null;
        } else if (!nextRateLimit.expired) {
          nextRateLimit = {
            ...nextRateLimit,
            deadlineAt: canRead && hasWaiting(nextEntries) ? now + RATE_LIMIT_GIVE_UP_MS : null,
          };
        }
      }
      const nextRefusals = addedRefusal
        ? [...state.refusals.filter(r => r.key !== event.key), addedRefusal]
        : state.refusals;
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit, refusals: nextRefusals };
    }

    case 'reject': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const nextEntries = new Map(state.entries);
      nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: errorEnvelope(event.error) }, readId: null });
      let nextRateLimit = state.rateLimit;
      if (nextRateLimit !== null) {
        if (event.readId === nextRateLimit.probe) {
          nextRateLimit = null;
        } else if (!nextRateLimit.expired && !hasWaiting(nextEntries) && nextRateLimit.deadlineAt !== null) {
          nextRateLimit = { ...nextRateLimit, deadlineAt: null };
        }
      }
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit };
    }

    case 'tick': {
      if (state.denial !== null || state.rateLimit === null || state.rateLimit.expired) return state;
      if (!hasWaiting(state.entries)) {
        if (state.rateLimit.deadlineAt === null) return state;
        return {
          ...state,
          rateLimit: { ...state.rateLimit, deadlineAt: null },
        };
      }
      const deadlineAt = state.rateLimit.deadlineAt ?? (event.now + RATE_LIMIT_GIVE_UP_MS);
      if (event.now >= deadlineAt) {
        const nextEntries = failWaitingEntries(state.entries, state.rateLimit.response);
        const nextRateLimit = state.rateLimit.probe !== null
          ? { ...state.rateLimit, deadlineAt: null, expired: true }
          : null;
        return {
          ...state,
          entries: nextEntries,
          rateLimit: nextRateLimit,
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
          refusals: [],
        };
      }
      if (event.key !== undefined) {
        const entry = state.entries.get(event.key);
        if (!entry || entry.part.status !== 'failed' || !isRetryableChunkFailure(entry.part.response)) return state;
        const nextEntries = new Map(state.entries);
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null });
        const nextRefusals = state.refusals.some(r => r.key === event.key)
          ? state.refusals.filter(r => r.key !== event.key)
          : state.refusals;
        return {
          ...state,
          entries: nextEntries,
          rateLimit: state.rateLimit?.expired ? null : state.rateLimit,
          refusals: nextRefusals,
        };
      }
      let changed = false;
      const retriedKeys = new Set<string>();
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      for (const [key, entry] of state.entries) {
        if (entry.part.status === 'failed' && isRetryableChunkFailure(entry.part.response)) {
          changed = true;
          retriedKeys.add(key);
          nextEntries.set(key, { ...entry, part: { status: 'waiting' }, readId: null });
        } else {
          nextEntries.set(key, entry);
        }
      }
      if (!changed) return state;
      const nextRefusals = state.refusals.some(r => r.key !== null && retriedKeys.has(r.key))
        ? state.refusals.filter(r => r.key === null || !retriedKeys.has(r.key))
        : state.refusals;
      return {
        ...state,
        entries: nextEntries,
        rateLimit: state.rateLimit?.expired ? null : state.rateLimit,
        refusals: nextRefusals,
      };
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
      let nextRateLimit = state.rateLimit;
      if (nextRateLimit !== null) {
        if (nextRateLimit.expired) {
          nextRateLimit = null;
        } else if (nextRateLimit.deadlineAt !== null || nextRateLimit.probe !== null) {
          nextRateLimit = { ...nextRateLimit, deadlineAt: null, probe: null };
        }
      }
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
 * Selects up to the current concurrency limit of waiting chunks (using the precomputed `order`),
 * transitions them to `reading`, and returns the updated state plus the reads to launch.
 */
export function startChunks<P extends ChunkTimeParams, D, T>(
  initial: ChunksMachineState<P, D, T>,
  now: number,
): { state: ChunksMachineState<P, D, T>; started: readonly StartedChunkRead<P>[] } {
  const state = stepChunks(initial, { type: 'tick', now });
  if (state.denial !== null) {
    return { state, started: [] };
  }
  const episode = state.rateLimit;
  if (episode !== null) {
    if (episode.expired || now < episode.resumeAt || episode.probe !== null) {
      return { state, started: [] };
    }
    let inFlight = 0;
    let firstWaiting: ChunkEntry<P, D, T> | null = null;
    for (const key of state.order) {
      const entry = state.entries.get(key);
      if (!entry) continue;
      if (entry.part.status === 'reading') inFlight += 1;
      else if (entry.part.status === 'waiting' && firstWaiting === null) firstWaiting = entry;
    }
    if (inFlight >= MAX_CONCURRENT_CHUNK_READS || firstWaiting === null) {
      return { state, started: [] };
    }
    const readId = state.nextReadId;
    const nextEntries = new Map(state.entries);
    nextEntries.set(firstWaiting.key, { ...firstWaiting, part: { status: 'reading' }, readId });
    return {
      state: {
        ...state,
        nextReadId: readId + 1,
        entries: nextEntries,
        rateLimit: { ...episode, probe: readId },
      },
      started: [{ key: firstWaiting.key, params: firstWaiting.params, epoch: state.epoch, readId }],
    };
  }

  let inFlight = 0;
  const candidates: ChunkEntry<P, D, T>[] = [];
  for (const key of state.order) {
    const entry = state.entries.get(key);
    if (!entry) continue;
    if (entry.part.status === 'reading') {
      inFlight += 1;
    } else if (entry.part.status === 'waiting' && candidates.length < MAX_CONCURRENT_CHUNK_READS) {
      candidates.push(entry);
    }
  }
  const available = Math.max(0, MAX_CONCURRENT_CHUNK_READS - inFlight);
  if (available === 0 || candidates.length === 0) {
    return { state, started: [] };
  }
  const chosen = candidates.slice(0, available);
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
