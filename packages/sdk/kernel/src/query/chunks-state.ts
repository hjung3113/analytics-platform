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
/** Consecutive 429 refusals that end waiting and fail waiting chunks. */
export const RATE_LIMIT_MAX_REFUSALS = 3;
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
 * One rate-limit waiting episode belonging to the read identity:
 * - 429 with no episode: chunk waits, `{ resumeAt: now + delay, refused: 1, probe: null, response }`.
 * - 429 of a non-probe read: chunk waits, `resumeAt` = later one, nothing else changes.
 * - 429 of the probe: `refused + 1`, `probe = null`, `resumeAt` = later one; at `RATE_LIMIT_MAX_REFUSALS`
 *   this chunk and every waiting chunk fail with this response, `refused` resets to 0, and `resumeAt` stays.
 * - Any other answer or rejection of the probe ends the episode; of another read, no effect.
 */
export type RateLimitEpisode<T> = {
  readonly resumeAt: number;
  readonly refused: number;
  readonly probe: number | null;
  readonly response: MenuQueryResponse<T>;
};

export type ChunkFailureKind = 'version_changed' | 'too_large' | 'not_found' | 'other';

export type ChunkRefusalNotice<T> = { readonly response: ApiResponse<T> };

export type ChunkEntry<P extends ChunkTimeParams, D, T> = {
  readonly key: string;
  readonly params: P;
  readonly paramsHash: string;
  readonly fromMs: number;
  readonly toMs: number;
  readonly part: ChunkPart<D, T>;
  readonly readId: number | null;
  readonly requestRoute: string | null;
  readonly refusal: ChunkRefusalNotice<T> | null;
  readonly failure: ChunkFailureKind | null;
};

export type ChunksMachineState<P extends ChunkTimeParams, D, T> = {
  readonly route: string | null;
  readonly accessKey: string;
  readonly readIdentity: string;
  readonly gateOpen: boolean;
  readonly epoch: number;
  readonly nextReadId: number;
  readonly denial: ApiResponse<T> | null;
  /** Last accepted notice in this binding. A denial owns it directly; otherwise failed entries carry it. */
  readonly refusal: ChunkRefusalNotice<T> | null;
  readonly entries: ReadonlyMap<string, ChunkEntry<P, D, T>>;
  readonly first: readonly [from: string, to: string];
  readonly firstStart: number;
  readonly firstEnd: number;
  readonly order: readonly string[];
  readonly rateLimit: RateLimitEpisode<T> | null;
};

export type StartedChunkRead<P extends ChunkTimeParams> = {
  readonly key: string;
  readonly params: P;
  readonly epoch: number;
  readonly readId: number;
};

export type ChunksBinding<P extends ChunkTimeParams> = {
  readonly route: string | null;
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
    readonly publishedRefusal?: ChunkRefusalNotice<T> | null;
    readonly now: number;
    readonly decode: (data: T, params: P) => D;
    readonly empty: T;
  }
  | {
    readonly type: 'reject';
    readonly epoch: number;
    readonly key: string;
    readonly readId: number;
    readonly error: unknown;
  }
  | { readonly type: 'retry'; readonly key?: string }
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

function classifyServerFailure(response: ApiResponse<unknown>): ChunkFailureKind {
  if (response.outcome === 'too_large') return 'too_large';
  if (response.outcome === 'error') {
    if (response.message === CHUNK_VERSION_CHANGED_MESSAGE) return 'version_changed';
    if (response.message === 'http_404' || response.message === 'not_found') return 'not_found';
  }
  return 'other';
}

function isRetryableFailure(failure: ChunkFailureKind | null): boolean {
  return failure !== 'too_large' && failure !== 'version_changed';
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
    if (entry.part.status === 'failed' && entry.failure === 'version_changed') return true;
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
  if (state.denial !== null || state.rateLimit === null || state.rateLimit.probe !== null) return null;
  let waiting = false;
  let inFlight = 0;
  for (const entry of state.entries.values()) {
    if (entry.part.status === 'waiting') waiting = true;
    else if (entry.part.status === 'reading') inFlight += 1;
  }
  return waiting && inFlight < MAX_CONCURRENT_CHUNK_READS ? state.rateLimit.resumeAt : null;
}

export function toPartsMap<P extends ChunkTimeParams, D, T>(
  entries: ReadonlyMap<string, ChunkEntry<P, D, T>>,
  heldRefusal?: ChunkRefusalNotice<T>,
): ReadonlyMap<string, ChunkPart<D, T>> {
  const parts = new Map<string, ChunkPart<D, T>>();
  for (const [key, entry] of entries) {
    parts.set(key, entry.refusal === heldRefusal ? { status: 'reading' } : entry.part);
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
    requestRoute: null,
    refusal: null,
    failure: null,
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
      next.set(key, { ...entry, part: { status: 'failed', response }, readId: null, failure: 'other' });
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
    route: binding.route,
    accessKey: binding.accessKey,
    readIdentity: binding.readIdentity,
    gateOpen: binding.gateOpen ?? true,
    epoch,
    nextReadId,
    denial: null,
    refusal: null,
    entries,
    first: binding.first,
    firstStart,
    firstEnd,
    order: computeOrder(entries, firstStart, firstEnd),
    rateLimit: null,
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
      const routed = event.route === state.route ? state : { ...state, route: event.route, refusal: null };
      if (event.readIdentity !== state.readIdentity || state.gateOpen !== nextGateOpen) {
        const entries = waitingEntries<P, D, T>(event.chunks);
        const [firstStart, firstEnd] = parseFirstBounds(event.first);
        const nextRateLimit = event.readIdentity !== state.readIdentity
          ? null
          : (state.rateLimit !== null && state.rateLimit.probe !== null
            ? { ...state.rateLimit, probe: null }
            : state.rateLimit);
        return {
          ...routed,
          refusal: routed.denial !== null ? routed.refusal : null,
          readIdentity: event.readIdentity,
          gateOpen: nextGateOpen,
          epoch: state.epoch + 1,
          entries,
          first: event.first,
          firstStart,
          firstEnd,
          order: computeOrder(entries, firstStart, firstEnd),
          rateLimit: nextRateLimit,
        };
      }
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      let entriesChanged = event.chunks.length !== state.entries.size;
      const canKeepPart = state.denial === null && nextGateOpen;
      for (const chunk of event.chunks) {
        const existing = state.entries.get(chunk.key);
        if (existing && existing.paramsHash === chunk.paramsHash && (canKeepPart || existing.part.status === 'waiting')) {
          nextEntries.set(chunk.key, existing);
        } else {
          entriesChanged = true;
          nextEntries.set(chunk.key, makeWaitingEntry(chunk));
        }
      }
      const firstChanged = event.first[0] !== state.first[0] || event.first[1] !== state.first[1];
      const nextRateLimit = state.rateLimit !== null
        && state.rateLimit.probe !== null
        && !hasReadingId(nextEntries, state.rateLimit.probe)
        ? { ...state.rateLimit, probe: null }
        : state.rateLimit;
      if (!entriesChanged && !firstChanged && nextRateLimit === state.rateLimit) {
        return routed;
      }
      const finalEntries = entriesChanged ? nextEntries : state.entries;
      const [firstStart, firstEnd] = firstChanged ? parseFirstBounds(event.first) : [state.firstStart, state.firstEnd];
      return {
        ...routed,
        entries: finalEntries,
        first: firstChanged ? event.first : state.first,
        firstStart,
        firstEnd,
        order: entriesChanged || firstChanged ? computeOrder(finalEntries, firstStart, firstEnd) : state.order,
        rateLimit: nextRateLimit,
      };
    }

    case 'answer': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const { response, now } = event;

      if (response.capacity?.reason === 'rate_limit') {
        const existing = state.rateLimit;
        const delay = rateLimitDelayMs(response);
        const nextEntries = new Map(state.entries);
        if (existing === null) {
          nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null, failure: null });
          return {
            ...state,
            entries: nextEntries,
            rateLimit: { resumeAt: now + delay, refused: 1, probe: null, response },
          };
        }
        const resumeAt = Math.max(existing.resumeAt, now + delay);
        if (event.readId !== existing.probe) {
          nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null, failure: null });
          return { ...state, entries: nextEntries, rateLimit: { ...existing, resumeAt } };
        }
        const refused = existing.refused + 1;
        if (refused >= RATE_LIMIT_MAX_REFUSALS) {
          nextEntries.set(event.key, { ...entry, part: { status: 'failed', response }, readId: null, failure: 'other' });
          return {
            ...state,
            entries: failWaitingEntries(nextEntries, response),
            rateLimit: { resumeAt, refused: 0, probe: null, response },
          };
        }
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null, failure: null });
        return {
          ...state,
          entries: nextEntries,
          rateLimit: { resumeAt, refused, probe: null, response },
        };
      }

      const classified = classifyProtectedRead({ status: 'done', response }, true);
      const noticeForAnswer = () => {
        if (entry.requestRoute !== state.route) return null;
        // Refusals accepted before the next publication share its notice.
        return state.refusal !== null && state.refusal !== event.publishedRefusal ? state.refusal : { response };
      };
      if (classified.status === 'denied') {
        const reset = new Map<string, ChunkEntry<P, D, T>>();
        for (const [key, item] of state.entries) {
          reset.set(key, { ...item, part: { status: 'waiting' }, readId: null, refusal: null, failure: null });
        }
        return {
          ...state,
          epoch: state.epoch + 1,
          denial: classified.response,
          refusal: noticeForAnswer(),
          entries: reset,
          rateLimit: null,
        };
      }

      const nextEntries = new Map(state.entries);
      let refusal = state.refusal;
      if (classified.status === 'answered') {
        const rawData = classified.response.outcome === 'empty' ? (classified.data ?? event.empty) : classified.data;
        if (rawData === null || rawData === undefined) {
          nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: classified.response }, readId: null, failure: 'other' });
        } else {
          try {
            const decoded = event.decode(rawData, entry.params);
            nextEntries.set(event.key, { ...entry, part: { status: 'ready', data: decoded, response: classified.response }, readId: null, failure: null });
          } catch (error) {
            nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: errorEnvelope(error) }, readId: null, failure: 'other' });
          }
        }
      } else {
        const failure = classifyServerFailure(response);
        const notice = failure === 'not_found' ? noticeForAnswer() : null;
        nextEntries.set(event.key, {
          ...entry, part: { status: 'failed', response }, readId: null, failure, refusal: notice,
        });
        refusal = notice ?? refusal;
      }

      const nextRateLimit = state.rateLimit !== null && event.readId === state.rateLimit.probe
        ? null
        : state.rateLimit;
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit, refusal };
    }

    case 'reject': {
      if (event.epoch !== state.epoch || state.denial !== null) return state;
      const entry = state.entries.get(event.key);
      if (!entry || entry.part.status !== 'reading' || entry.readId !== event.readId) return state;
      const nextEntries = new Map(state.entries);
      nextEntries.set(event.key, { ...entry, part: { status: 'failed', response: errorEnvelope(event.error) }, readId: null, failure: 'other' });
      const nextRateLimit = state.rateLimit !== null && event.readId === state.rateLimit.probe
        ? null
        : state.rateLimit;
      return { ...state, entries: nextEntries, rateLimit: nextRateLimit };
    }

    case 'retry': {
      if (state.denial !== null) {
        if (event.key !== undefined) return state;
        const reset = new Map<string, ChunkEntry<P, D, T>>();
        for (const [key, item] of state.entries) {
          reset.set(key, { ...item, part: { status: 'waiting' }, readId: null, refusal: null, failure: null });
        }
        return { ...state, epoch: state.epoch + 1, denial: null, refusal: null, entries: reset, rateLimit: null };
      }
      if (event.key !== undefined) {
        const entry = state.entries.get(event.key);
        if (!entry || entry.part.status !== 'failed' || !isRetryableFailure(entry.failure)) return state;
        const nextEntries = new Map(state.entries);
        nextEntries.set(event.key, { ...entry, part: { status: 'waiting' }, readId: null, refusal: null, failure: null });
        return { ...state, entries: nextEntries };
      }
      let changed = false;
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      for (const [key, entry] of state.entries) {
        if (entry.part.status === 'failed' && isRetryableFailure(entry.failure)) {
          changed = true;
          nextEntries.set(key, { ...entry, part: { status: 'waiting' }, readId: null, refusal: null, failure: null });
        } else {
          nextEntries.set(key, entry);
        }
      }
      return changed ? { ...state, entries: nextEntries } : state;
    }

    case 'suspend': {
      let readingCount = 0;
      const nextEntries = new Map<string, ChunkEntry<P, D, T>>();
      for (const [key, entry] of state.entries) {
        if (entry.part.status === 'reading') {
          readingCount += 1;
          nextEntries.set(key, { ...entry, part: { status: 'waiting' }, readId: null, failure: null });
        } else {
          nextEntries.set(key, entry);
        }
      }
      const nextRateLimit = state.rateLimit !== null && state.rateLimit.probe !== null
        ? { ...state.rateLimit, probe: null }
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
 * Selects up to the current concurrency limit of waiting chunks (using the precomputed `order`),
 * transitions them to `reading`, and returns the updated state plus the reads to launch.
 */
export function startChunks<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
  now: number,
): { state: ChunksMachineState<P, D, T>; started: readonly StartedChunkRead<P>[] } {
  if (state.denial !== null) return { state, started: [] };
  const episode = state.rateLimit;
  if (episode !== null) {
    if (now < episode.resumeAt || episode.probe !== null) return { state, started: [] };
    let inFlight = 0;
    let firstWaiting: ChunkEntry<P, D, T> | null = null;
    for (const key of state.order) {
      const entry = state.entries.get(key);
      if (!entry) continue;
      if (entry.part.status === 'reading') inFlight += 1;
      else if (entry.part.status === 'waiting' && firstWaiting === null) firstWaiting = entry;
    }
    if (inFlight >= MAX_CONCURRENT_CHUNK_READS || firstWaiting === null) return { state, started: [] };
    const readId = state.nextReadId;
    const nextEntries = new Map(state.entries);
    nextEntries.set(firstWaiting.key, { ...firstWaiting, part: { status: 'reading' }, readId, requestRoute: state.route, failure: null });
    return {
      state: { ...state, nextReadId: readId + 1, entries: nextEntries, rateLimit: { ...episode, probe: readId } },
      started: [{ key: firstWaiting.key, params: firstWaiting.params, epoch: state.epoch, readId }],
    };
  }

  let inFlight = 0;
  const candidates: ChunkEntry<P, D, T>[] = [];
  for (const key of state.order) {
    const entry = state.entries.get(key);
    if (!entry) continue;
    if (entry.part.status === 'reading') inFlight += 1;
    else if (entry.part.status === 'waiting' && candidates.length < MAX_CONCURRENT_CHUNK_READS) candidates.push(entry);
  }
  const available = Math.max(0, MAX_CONCURRENT_CHUNK_READS - inFlight);
  if (available === 0 || candidates.length === 0) return { state, started: [] };
  const chosen = candidates.slice(0, available);
  const nextEntries = new Map(state.entries);
  let nextReadId = state.nextReadId;
  const started: StartedChunkRead<P>[] = [];
  for (const entry of chosen) {
    const readId = nextReadId;
    nextReadId += 1;
    nextEntries.set(entry.key, { ...entry, part: { status: 'reading' }, readId, requestRoute: state.route, failure: null });
    started.push({ key: entry.key, params: entry.params, epoch: state.epoch, readId });
  }
  return { state: { ...state, nextReadId, entries: nextEntries }, started };
}
