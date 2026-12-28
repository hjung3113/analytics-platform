import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse, EndpointSpec, MenuQueryResponse } from '@ap/contracts';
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
  type AcceptedRefusal,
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
  /** Time chunks to read. Every `key` must be unique within `chunks` (a duplicate throws in render). Changing the list keeps parts whose key and params are unchanged. */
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
  | { readonly status: 'denied'; readonly response: ApiResponse<T>; readonly refusals: readonly AcceptedRefusal<T>[] }
  | {
    readonly status: 'open';
    readonly parts: ReadonlyMap<string, ChunkPart<D, T>>;
    readonly outdated: boolean;
    readonly refusals: readonly AcceptedRefusal<T>[];
  };

type LatestCallbacks<P extends ChunkTimeParams, T, D> = {
  read: (params: P, signal?: AbortSignal) => Promise<ReadResult<T, MenuQueryResponse<T>>>;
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
    return { status: 'denied', response: state.denial, refusals: state.refusals };
  }
  return {
    status: 'open',
    parts: toPartsMap(state),
    outdated: isChunksOutdated(state),
    refusals: state.refusals,
  };
}

function createChunksStore<P extends ChunkTimeParams, T, D>(initialCallbacks: LatestCallbacks<P, T, D>) {
  let committed: ChunksBinding<P> | null = null;
  let state: ChunksMachineState<P, D, T> | null = null;
  let snapshot: ViewSnapshot<D, T> | null = null;
  const previewCache = new WeakMap<ChunksBinding<P>, ViewSnapshot<D, T>>();
  const listeners = new Set<() => void>();
  const controllers = new Map<number, AbortController>();
  let mounted = false;
  let visible = false;
  let suspendedByLayout = false;
  let rateLimitTimer: ReturnType<typeof setTimeout> | null = null;
  let publishRaf: number | null = null;
  let publishTimeout: ReturnType<typeof setTimeout> | null = null;
  let latest = initialCallbacks;
  // Always ask the live online manager at the read-starting boundary (as `activation-read.ts` does).
  const canRead = () => mounted && visible && latest.gateOpen && onlineManager.isOnline();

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
    if (!canRead() || !state) return;
    const wakeAt = nextRateLimitWakeAt(state);
    if (wakeAt === null) return;
    const delay = Math.max(0, wakeAt - Date.now());
    rateLimitTimer = setTimeout(() => {
      rateLimitTimer = null;
      if (startAvailableReads()) schedulePublish();
    }, delay);
  };

  const startAvailableReads = (): boolean => {
    if (!state) return false;
    if (!canRead()) {
      clearRateLimitTimer();
      const paused = stepChunks(state, { type: 'pauseWait' });
      if (paused !== state) state = paused;
      return false;
    }
    const prev = state;
    const { state: next, started } = startChunks(state, Date.now());
    state = next;
    launchStarted(started);
    syncRateLimitTimer();
    return state !== prev;
  };

  const onAnswer = (epoch: number, key: string, readId: number, response: MenuQueryResponse<T>) => {
    if (!state || !visible) return;
    const prev = state;
    const readable = canRead();
    const answered = stepChunks(state, {
      type: 'answer',
      epoch,
      key,
      readId,
      response,
      now: Date.now(),
      decode: latest.decode,
      empty: latest.empty,
      canRead: readable,
    });
    if (answered === prev) return;
    state = answered;
    if (state.denial !== null) {
      abortAll();
      clearRateLimitTimer();
      notifyNow();
      return;
    }
    startAvailableReads();
    schedulePublish();
  };

  const onReject = (epoch: number, key: string, readId: number, error: unknown) => {
    if (!state || !visible) return;
    const prev = state;
    const rejected = stepChunks(state, { type: 'reject', epoch, key, readId, error });
    if (rejected === prev) return;
    state = rejected;
    startAvailableReads();
    schedulePublish();
  };

  const launchStarted = (started: readonly StartedChunkRead<P>[]) => {
    for (const item of started) {
      const controller = new AbortController();
      controllers.set(item.readId, controller);
      const run = latest.read;
      void (async () => {
        let response: MenuQueryResponse<T>;
        try {
          const result = await new Promise<ReadResult<T, MenuQueryResponse<T>>>(resolve => {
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
    if (!mounted || !visible || !state) return;
    reconcileControllers();
    if (startAvailableReads()) {
      if (immediate) notifyNow();
      else schedulePublish();
    }
  };

  const suspend = () => {
    visible = false;
    suspendedByLayout = true;
    cancelPublish();
    clearRateLimitTimer();
    abortAll();
    if (state) {
      state = stepChunks(state, { type: 'suspend' });
      snapshot = projectSnapshot(state);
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
    /** Called in `useLayoutEffect` setup. Returns true when revealing after a layout-only suspend (Suspense fallback). */
    reveal: (): boolean => {
      visible = true;
      const wasSuspended = suspendedByLayout;
      suspendedByLayout = false;
      return wasSuspended;
    },
    /** Called in `useLayoutEffect` cleanup (Suspense hide, Activity hide, or deletion). */
    suspend,
    mount: () => {
      mounted = true;
      driveReads(true);
    },
    sync: () => {
      driveReads(true);
    },
    unmount: () => {
      mounted = false;
      suspendedByLayout = false;
      if (visible) suspend();
      else {
        cancelPublish();
        clearRateLimitTimer();
        abortAll();
      }
    },
    retry: (key?: string) => {
      if (!state || !latest.gateOpen) return;
      const prev = state;
      const next = stepChunks(state, { type: 'retry', key });
      if (next === prev) return;
      state = next;
      startAvailableReads();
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

  const seenKeys = new Set<string>();
  const normalizedChunks = chunks.map(chunk => {
    if (seenKeys.has(chunk.key)) {
      throw new Error(`useProtectedChunks(${spec.id}): duplicate chunk key "${chunk.key}"`);
    }
    seenKeys.add(chunk.key);
    return {
      key: chunk.key,
      params: chunk.params,
      paramsHash: jsonHash(chunk.params),
    };
  });
  const chunksHash = jsonHash(normalizedChunks.map(chunk => [chunk.key, chunk.paramsHash]));
  const [firstFrom, firstTo] = first;
  const binding = useMemo<ChunksBinding<P>>(
    () => ({ accessKey, readIdentity, gateOpen, chunks: normalizedChunks, first: [firstFrom, firstTo] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `chunksHash` stands for `normalizedChunks`
    [accessKey, readIdentity, gateOpen, chunksHash, firstFrom, firstTo],
  );

  const online = useSyncExternalStore(subscribeOnline, getOnline, getServerOnline);
  const [store] = useState(() => createChunksStore<P, T, D>({ read, decode, empty, gateOpen }));
  const [revealEpoch, setRevealEpoch] = useState(0);
  const getSnapshot = () => store.view(binding);
  const view = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);

  useInsertionEffect(() => {
    store.setLatest({ read, decode, empty, gateOpen });
  });
  useInsertionEffect(() => {
    store.commit(binding);
  }, [store, binding]);

  useLayoutEffect(() => {
    if (store.reveal()) {
      setRevealEpoch(n => n + 1);
    }
    return () => { store.suspend(); };
  }, [store]);

  useEffect(() => {
    store.mount();
    return () => { store.unmount(); };
  }, [store]);

  useEffect(() => {
    store.sync();
  }, [store, binding, gateOpen, online, revealEpoch]);

  // Every newly accepted refusal (denial or 404 chunk failure) reaches the hierarchy bridge once,
  // holding its failed part (or denial) until that acceptance has invalidated the hierarchy owner.
  const [ackedRefusals, setAckedRefusals] = useState<ReadonlySet<object>>(() => new Set());
  if (ackedRefusals.size > 0 && view.refusals.length === 0) {
    setAckedRefusals(new Set());
  }
  const pendingRefusals = view.refusals.filter(r => !ackedRefusals.has(r));
  const headRefusal = pendingRefusals[0] ?? null;
  const refusalPending = useScreenRefusalPending(
    gateOpen && headRefusal ? headRefusal.response : null,
    gateOpen ? headRefusal : null,
    spec.menuId,
  );
  if (gateOpen && headRefusal !== null && !refusalPending) {
    const nextAcked = new Set(ackedRefusals);
    nextAcked.add(headRefusal);
    setAckedRefusals(nextAcked);
  }

  const retry = useCallback((key?: string) => store.retry(key), [store]);

  if (missing !== null) return { status: 'idle', missing, retry };
  if (!ready) return { status: 'loading', retry };
  if (view.status === 'denied') {
    return (refusalPending || pendingRefusals.length > 0)
      ? { status: 'loading', retry }
      : { status: 'denied', response: view.response, retry };
  }
  if (pendingRefusals.length > 0) {
    const heldParts = new Map(view.parts);
    for (const refusal of pendingRefusals) {
      if (refusal.key !== null && heldParts.has(refusal.key)) {
        heldParts.set(refusal.key, { status: 'reading' });
      }
    }
    return { status: 'open', parts: heldParts, outdated: view.outdated, retry };
  }
  return { status: 'open', parts: view.parts, outdated: view.outdated, retry };
}
