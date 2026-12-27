import { useCallback, useEffect, useInsertionEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse, EndpointSpec } from '@ap/contracts';
import { jsonHash } from '../json-hash';
import { useScreenRefusalPending } from '../platform/hierarchy-refresh';
import { useQueryEngine } from '../platform/platform';
import {
  initialChunksState,
  isChunksOutdated,
  nextRateLimitWakeAt,
  startChunks,
  stepChunks,
  toPartsMap,
  type ChunkPart,
  type ChunkTimeParams,
  type ChunksBinding,
  type ChunksMachineState,
  type StartedChunkRead,
} from './chunks-state';
import { useEndpointWatchSnapshot, useMenuReadIdentity } from './query';
import type { QueryMissing } from './query-draft';
import type { ReadResult } from './query-engine';

export type ProtectedChunkDescriptor<P extends ChunkTimeParams> = {
  readonly key: string;
  readonly params: P;
};

export type ProtectedChunkPart<D, T> = ChunkPart<D, T>;

export type ProtectedChunksOptions<P extends ChunkTimeParams, T, D> = {
  /** Time chunks to read. Changing the list keeps parts whose key and params are unchanged. */
  chunks: readonly ProtectedChunkDescriptor<P>[];
  /** Visible time window `[from, to]`; changes only the order of waiting chunks and never aborts reads. */
  first: readonly [from: string, to: string];
  /** Pure decoder invoked once per arriving chunk answer. */
  decode: (data: T, params: P) => D;
  /** What an `empty` answer without data stands for, as in `useProtectedCursorList`. */
  empty: T;
  /** Other endpoints whose invalidation also drops parts and re-reads. `spec.id` is always watched. */
  alsoInvalidatedBy?: readonly string[];
};

export type ProtectedChunks<D, T> = {
  /** Reads failed chunks again (`retry()`) or one failed chunk (`retry(key)`). Also the only way out of `denied` for the same access. */
  retry: (key?: string) => void;
} & (
  | { status: 'idle'; missing: readonly QueryMissing[] }
  | { status: 'loading' }
  | { status: 'denied'; response: ApiResponse<T> }
  | { status: 'open'; parts: ReadonlyMap<string, ProtectedChunkPart<D, T>>; outdated: boolean }
);

type ViewSnapshot<D, T> =
  | { readonly status: 'denied'; readonly response: ApiResponse<T> }
  | { readonly status: 'open'; readonly parts: ReadonlyMap<string, ChunkPart<D, T>>; readonly outdated: boolean };

type LatestCallbacks<P extends ChunkTimeParams, T, D> = {
  read: (params: P, signal?: AbortSignal) => Promise<ReadResult<T>>;
  decode: (data: T, params: P) => D;
  empty: T;
  gateOpen: boolean;
};

const HIDDEN_PUBLISH_MS = 16;
const RAF_FALLBACK_MS = 50;

const subscribeOnline = (listener: () => void) => onlineManager.subscribe(() => listener());
const getOnline = () => onlineManager.isOnline();
const getServerOnline = () => true;

function projectSnapshot<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
): ViewSnapshot<D, T> {
  if (state.denial !== null) {
    return { status: 'denied', response: state.denial };
  }
  return {
    status: 'open',
    parts: toPartsMap(state),
    outdated: isChunksOutdated(state),
  };
}

function createChunksStore<P extends ChunkTimeParams, T, D>(initialCallbacks: LatestCallbacks<P, T, D>) {
  let committed: ChunksBinding<P> | null = null;
  let state: ChunksMachineState<P, D, T> | null = null;
  let snapshot: ViewSnapshot<D, T> | null = null;
  const previewCache = new WeakMap<ChunksBinding<P>, ViewSnapshot<D, T>>();
  const listeners = new Set<() => void>();
  const controllers = new Map<number, AbortController>();
  let active = false;
  let rateLimitTimer: ReturnType<typeof setTimeout> | null = null;
  let publishRaf: number | null = null;
  let publishTimeout: ReturnType<typeof setTimeout> | null = null;
  let latest = initialCallbacks;

  const cancelPublish = () => {
    if (publishRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(publishRaf);
    }
    publishRaf = null;
    if (publishTimeout !== null) {
      clearTimeout(publishTimeout);
    }
    publishTimeout = null;
  };

  const clearRateLimitTimer = () => {
    if (rateLimitTimer !== null) {
      clearTimeout(rateLimitTimer);
      rateLimitTimer = null;
    }
  };

  const abortAll = () => {
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
  };

  const reconcileControllers = () => {
    if (!state) {
      abortAll();
      return;
    }
    const liveIds = new Set<number>();
    for (const entry of state.entries.values()) {
      if (entry.part.status === 'reading' && entry.readId !== null) {
        liveIds.add(entry.readId);
      }
    }
    for (const [readId, controller] of controllers) {
      if (!liveIds.has(readId)) {
        controllers.delete(readId);
        controller.abort();
      }
    }
  };

  const notifyNow = () => {
    cancelPublish();
    if (state) snapshot = projectSnapshot(state);
    listeners.forEach(listener => listener());
  };

  const schedulePublish = () => {
    if (publishRaf !== null || publishTimeout !== null) return;
    const flush = () => {
      cancelPublish();
      if (state) snapshot = projectSnapshot(state);
      listeners.forEach(listener => listener());
    };
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      publishTimeout = setTimeout(flush, HIDDEN_PUBLISH_MS);
    } else if (typeof requestAnimationFrame === 'function') {
      publishRaf = requestAnimationFrame(flush);
      publishTimeout = setTimeout(flush, RAF_FALLBACK_MS);
    } else {
      publishTimeout = setTimeout(flush, HIDDEN_PUBLISH_MS);
    }
  };

  const syncRateLimitTimer = () => {
    clearRateLimitTimer();
    if (!active || !state) return;
    const wakeAt = nextRateLimitWakeAt(state);
    if (wakeAt === null) return;
    const delay = Math.max(0, wakeAt - Date.now());
    rateLimitTimer = setTimeout(() => {
      rateLimitTimer = null;
      if (!active || !state) return;
      const prev = state;
      const { state: next, started } = startChunks(state, Date.now());
      state = next;
      launchStarted(started);
      syncRateLimitTimer();
      if (state !== prev) schedulePublish();
    }, delay);
  };

  const onAnswer = (epoch: number, key: string, readId: number, response: ApiResponse<T>) => {
    if (!state) return;
    const prev = state;
    const answered = stepChunks(state, {
      type: 'answer',
      epoch,
      key,
      readId,
      response,
      now: Date.now(),
      decode: latest.decode,
      empty: latest.empty,
    });
    if (answered === prev) return;
    state = answered;
    if (state.denial !== null) {
      abortAll();
      clearRateLimitTimer();
      notifyNow();
      return;
    }
    if (active) {
      const { state: afterStart, started } = startChunks(state, Date.now());
      state = afterStart;
      launchStarted(started);
      syncRateLimitTimer();
    }
    schedulePublish();
  };

  const onReject = (epoch: number, key: string, readId: number, error: unknown) => {
    if (!state) return;
    const prev = state;
    const rejected = stepChunks(state, { type: 'reject', epoch, key, readId, error });
    if (rejected === prev) return;
    state = rejected;
    if (active) {
      const { state: afterStart, started } = startChunks(state, Date.now());
      state = afterStart;
      launchStarted(started);
      syncRateLimitTimer();
    }
    schedulePublish();
  };

  const launchStarted = (started: readonly StartedChunkRead<P>[]) => {
    for (const item of started) {
      const controller = new AbortController();
      controllers.set(item.readId, controller);
      const run = latest.read;
      void (async () => {
        let response: ApiResponse<T>;
        try {
          const result = await new Promise<ReadResult<T>>(resolve => {
            resolve(run(item.params, controller.signal));
          });
          response = result.response;
        } catch (error) {
          controllers.delete(item.readId);
          if (controller.signal.aborted) return;
          onReject(item.epoch, item.key, item.readId, error);
          return;
        }
        controllers.delete(item.readId);
        if (controller.signal.aborted) return;
        onAnswer(item.epoch, item.key, item.readId, response);
      })();
    }
  };

  const driveReads = (immediate: boolean) => {
    if (!active || !state) return;
    reconcileControllers();
    const prev = state;
    const { state: next, started } = startChunks(state, Date.now());
    state = next;
    launchStarted(started);
    syncRateLimitTimer();
    if (state !== prev) {
      if (immediate) notifyNow();
      else schedulePublish();
    }
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setLatest: (next: LatestCallbacks<P, T, D>) => {
      latest = next;
    },
    view: (binding: ChunksBinding<P>): ViewSnapshot<D, T> => {
      if (committed === binding && snapshot !== null) return snapshot;
      const cached = previewCache.get(binding);
      if (cached) return cached;
      const previewState = state
        ? stepChunks(state, { type: 'bind', ...binding })
        : initialChunksState<P, D, T>(binding);
      const preview = projectSnapshot(previewState);
      previewCache.set(binding, preview);
      return preview;
    },
    commit: (binding: ChunksBinding<P>) => {
      committed = binding;
      const prev = state;
      const next = prev
        ? stepChunks(prev, { type: 'bind', ...binding })
        : initialChunksState<P, D, T>(binding);
      state = next;
      snapshot = projectSnapshot(next);
    },
    activate: () => {
      active = true;
      driveReads(true);
    },
    reconcile: () => {
      driveReads(true);
    },
    deactivate: () => {
      active = false;
      cancelPublish();
      clearRateLimitTimer();
      abortAll();
      if (state) {
        state = stepChunks(state, { type: 'suspend' });
        snapshot = projectSnapshot(state);
      }
    },
    retry: (key?: string) => {
      if (!state || !latest.gateOpen) return;
      const prev = state;
      const next = stepChunks(state, { type: 'retry', key });
      if (next === prev) return;
      state = next;
      if (active) {
        const { state: afterStart, started } = startChunks(state, Date.now());
        state = afterStart;
        launchStarted(started);
        syncRateLimitTimer();
      }
      notifyNow();
    },
  };
}

/**
 * Reads time chunks of one protected `chunk` endpoint through the screen's request gate (contract §5.6, §17).
 * Reuses the screen gate, identity, denial latching and refusal rules of `useProtectedCursorList`.
 */
export function useProtectedChunks<P extends ChunkTimeParams, T, D>(
  spec: EndpointSpec<P, T>,
  options: ProtectedChunksOptions<P, T, D>,
): ProtectedChunks<D, T> {
  const { chunks, first, decode, empty, alsoInvalidatedBy = [] } = options;
  const { gen } = useQueryEngine();
  const { ready, missing, read, identity } = useMenuReadIdentity(spec);
  const watchSnapshot = useEndpointWatchSnapshot([spec.id, ...alsoInvalidatedBy]);
  const gateOpen = ready && missing === null;

  // `identity` is [spec.id, projected, lentInstanceId, scopeValidationIdOrNull].
  // Denial latches across watch and Scope revalidation, clearing only on session, endpoint, Context or lent change.
  const accessKey = jsonHash([gen, identity[0], identity[1], identity[2]]);
  const readIdentity = jsonHash([accessKey, identity[3], watchSnapshot]);

  const normalizedChunks = chunks.map(chunk => ({
    key: chunk.key,
    params: chunk.params,
    paramsHash: jsonHash(chunk.params),
  }));
  const chunksHash = jsonHash(normalizedChunks.map(chunk => [chunk.key, chunk.paramsHash]));
  const [firstFrom, firstTo] = first;
  const binding = useMemo<ChunksBinding<P>>(
    () => ({ accessKey, readIdentity, chunks: normalizedChunks, first: [firstFrom, firstTo] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `chunksHash` stands for `normalizedChunks`
    [accessKey, readIdentity, chunksHash, firstFrom, firstTo],
  );

  const [store] = useState(() => createChunksStore<P, T, D>({ read, decode, empty, gateOpen }));
  const getSnapshot = () => store.view(binding);
  const view = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
  const online = useSyncExternalStore(subscribeOnline, getOnline, getServerOnline);

  useInsertionEffect(() => {
    store.setLatest({ read, decode, empty, gateOpen });
  });
  useInsertionEffect(() => {
    store.commit(binding);
  }, [store, binding]);

  useEffect(() => {
    if (!gateOpen || !online) return;
    store.activate();
    return () => { store.deactivate(); };
  }, [store, gateOpen, online]);

  useEffect(() => {
    if (!gateOpen || !online) return;
    store.reconcile();
  }, [store, binding, gateOpen, online]);

  const denial = view.status === 'denied' ? view.response : null;
  const denialAcceptance = useMemo(() => (denial ? { denial } : null), [denial]);
  const refusalPending = useScreenRefusalPending(
    gateOpen ? denial : null,
    gateOpen ? denialAcceptance : null,
    spec.menuId,
  );

  const retry = useCallback((key?: string) => store.retry(key), [store]);

  if (missing !== null) return { status: 'idle', missing, retry };
  if (!ready) return { status: 'loading', retry };
  if (view.status === 'denied') {
    return refusalPending ? { status: 'loading', retry } : { status: 'denied', response: view.response, retry };
  }
  return { status: 'open', parts: view.parts, outdated: view.outdated, retry };
}
