import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse, EndpointSpec, MenuQueryResponse } from '@ap/contracts';
import { jsonHash } from '../json-hash';
import { screenReadRoute, useScreenRefusalPending } from '../platform/hierarchy-refresh';
import { useHostPlatform, useQueryEngine } from '../platform/platform';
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

type PublicationRefusal<T> = {
  readonly response: ApiResponse<T>;
  readonly requestRoute: string | null;
  readonly covered: ReadonlyMap<string, ApiResponse<T>> | null;
};

type PendingRefusal<T> = {
  readonly response: ApiResponse<T>;
  readonly requestRoute: string | null;
};

type ViewSnapshot<D, T> =
  | { readonly status: 'denied'; readonly response: ApiResponse<T>; readonly refusal: PublicationRefusal<T> | null }
  | { readonly status: 'open'; readonly parts: ReadonlyMap<string, ChunkPart<D, T>>; readonly outdated: boolean; readonly refusal: PublicationRefusal<T> | null };

type LatestCallbacks<P extends ChunkTimeParams, T, D> = {
  read: (params: P, signal?: AbortSignal) => Promise<ReadResult<T, MenuQueryResponse<T>>>;
  decode: (data: T, params: P) => D;
  empty: T;
  gateOpen: boolean;
  requestRoute?: string | null;
};

const HIDDEN_PUBLISH_MS = 16;
const RAF_FALLBACK_MS = 50;
const monotonicNow = () => performance.now();

const subscribeOnline = (listener: () => void) => onlineManager.subscribe(() => listener());
const getOnline = () => onlineManager.isOnline();
const getServerOnline = () => true;

function activeRefusal<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
  refusal: PublicationRefusal<T> | null,
): PublicationRefusal<T> | null {
  if (refusal === null) return null;
  if (state.denial !== null) {
    return refusal.covered === null && state.denial === refusal.response ? refusal : null;
  }
  if (refusal.covered === null) return null;
  for (const [key, response] of refusal.covered) {
    const entry = state.entries.get(key);
    if (entry?.part.status === 'failed' && entry.failure === 'not_found' && entry.part.response === response) {
      return refusal;
    }
  }
  return null;
}

function projectSnapshot<P extends ChunkTimeParams, D, T>(
  state: ChunksMachineState<P, D, T>,
  refusal: PublicationRefusal<T> | null,
): ViewSnapshot<D, T> {
  const liveRefusal = activeRefusal(state, refusal);
  return state.denial !== null
    ? { status: 'denied', response: state.denial, refusal: liveRefusal }
    : { status: 'open', parts: toPartsMap(state), outdated: isChunksOutdated(state), refusal: liveRefusal };
}

export function createChunksStore<P extends ChunkTimeParams, T, D>(initialCallbacks: LatestCallbacks<P, T, D>) {
  let committed: ChunksBinding<P> | null = null;
  let state: ChunksMachineState<P, D, T> | null = null;
  let publishedState: ChunksMachineState<P, D, T> | null = null;
  let snapshot: ViewSnapshot<D, T> | null = null;
  let revision = 0;
  let currentRefusal: PublicationRefusal<T> | null = null;
  let pendingDenial: PendingRefusal<T> | null = null;
  const pendingRefusals = new Map<string, PendingRefusal<T>>();
  const previewCache = new WeakMap<ChunksBinding<P>, { readonly revision: number; readonly snapshot: ViewSnapshot<D, T> }>();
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

  const clearPendingRefusal = () => {
    pendingDenial = null;
    pendingRefusals.clear();
  };

  const resetRefusal = () => {
    currentRefusal = null;
    clearPendingRefusal();
  };

  const setPublished = (next: ChunksMachineState<P, D, T>) => {
    publishedState = next;
    currentRefusal = activeRefusal(next, currentRefusal);
    snapshot = projectSnapshot(next, currentRefusal);
    revision += 1;
  };

  const cancelPublish = () => {
    if (publishRaf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(publishRaf);
    publishRaf = null;
    if (publishTimeout !== null) clearTimeout(publishTimeout);
    publishTimeout = null;
  };

  const clearRateLimitTimer = () => {
    if (rateLimitTimer !== null) {
      clearTimeout(rateLimitTimer);
      rateLimitTimer = null;
    }
  };

  const abortAll = () => {
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
  };

  const reconcileControllers = () => {
    if (!state) return abortAll();
    const liveIds = new Set<number>();
    for (const entry of state.entries.values()) {
      if (entry.part.status === 'reading' && entry.readId !== null) liveIds.add(entry.readId);
    }
    for (const [readId, controller] of controllers) {
      if (!liveIds.has(readId)) {
        controllers.delete(readId);
        controller.abort();
      }
    }
  };

  const publish = () => {
    if (state) {
      const currentRoute = latest.requestRoute ?? null;
      if (state.denial !== null) {
        if (pendingDenial !== null) {
          currentRefusal = pendingDenial.requestRoute === currentRoute
            ? { response: state.denial, requestRoute: pendingDenial.requestRoute, covered: null }
            : null;
          clearPendingRefusal();
        }
      } else if (pendingRefusals.size > 0) {
        let firstResponse: ApiResponse<T> | null = null;
        const covered = new Map<string, ApiResponse<T>>();
        for (const [key, item] of pendingRefusals) {
          if (item.requestRoute !== currentRoute) continue;
          const entry = state.entries.get(key);
          if (entry?.part.status === 'failed' && entry.failure === 'not_found' && entry.part.response === item.response) {
            if (firstResponse === null) firstResponse = item.response;
            covered.set(key, item.response);
          }
        }
        if (firstResponse !== null && covered.size > 0) {
          currentRefusal = { response: firstResponse, requestRoute: currentRoute, covered };
        }
        clearPendingRefusal();
      }
      setPublished(state);
    }
    listeners.forEach(listener => listener());
  };

  const notifyNow = () => {
    cancelPublish();
    publish();
  };

  const schedulePublish = () => {
    if (publishRaf !== null || publishTimeout !== null) return;
    const flush = () => { cancelPublish(); publish(); };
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
    rateLimitTimer = setTimeout(() => {
      rateLimitTimer = null;
      if (startAvailableReads()) schedulePublish();
    }, Math.max(0, wakeAt - monotonicNow()));
  };

  const startAvailableReads = (): boolean => {
    if (!state) return false;
    if (!canRead()) {
      clearRateLimitTimer();
      return false;
    }
    const prev = state;
    const { state: next, started } = startChunks(state, monotonicNow());
    state = next;
    launchStarted(started);
    syncRateLimitTimer();
    return state !== prev;
  };

  const onAnswer = (epoch: number, key: string, readId: number, response: MenuQueryResponse<T>, requestRoute: string | null) => {
    if (!state || !visible) return;
    const prev = state;
    const answered = stepChunks(state, {
      type: 'answer', epoch, key, readId, response, now: monotonicNow(), decode: latest.decode, empty: latest.empty,
    });
    if (answered === prev) return;
    state = answered;
    if (state.denial !== null) {
      pendingDenial = { response: state.denial, requestRoute };
      pendingRefusals.clear();
      abortAll();
      clearRateLimitTimer();
      notifyNow();
      return;
    }
    const entry = state.entries.get(key);
    if (entry?.part.status === 'failed' && entry.failure === 'not_found') {
      pendingRefusals.set(key, { response: entry.part.response, requestRoute });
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
    const requestRoute = latest.requestRoute ?? null;
    for (const item of started) {
      const controller = new AbortController();
      controllers.set(item.readId, controller);
      const run = latest.read;
      void new Promise<ReadResult<T, MenuQueryResponse<T>>>(resolve => {
        resolve(run(item.params, controller.signal));
      }).then(
        result => {
          controllers.delete(item.readId);
          if (!controller.signal.aborted) onAnswer(item.epoch, item.key, item.readId, result.response, requestRoute);
        },
        error => {
          controllers.delete(item.readId);
          if (!controller.signal.aborted) onReject(item.epoch, item.key, item.readId, error);
        },
      );
    }
  };

  const driveReads = (immediate: boolean) => {
    if (!mounted || !visible || !state) return;
    reconcileControllers();
    if (startAvailableReads() || state !== publishedState || pendingRefusals.size > 0 || pendingDenial !== null) {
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
    if (state) state = stepChunks(state, { type: 'suspend' });
    if (publishedState) setPublished(stepChunks(publishedState, { type: 'suspend' }));
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setLatest: (next: LatestCallbacks<P, T, D>) => { latest = next; },
    view: (binding: ChunksBinding<P>): ViewSnapshot<D, T> => {
      if (committed === binding && snapshot !== null) return snapshot;
      const cached = previewCache.get(binding);
      if (cached && cached.revision === revision) return cached.snapshot;
      const base = publishedState;
      const previewState = base ? stepChunks(base, { type: 'bind', ...binding }) : initialChunksState<P, D, T>(binding);
      const preview = projectSnapshot(previewState, base !== null ? currentRefusal : null);
      previewCache.set(binding, { revision, snapshot: preview });
      return preview;
    },
    commit: (binding: ChunksBinding<P>) => {
      committed = binding;
      const prev = state;
      const next = prev ? stepChunks(prev, { type: 'bind', ...binding }) : initialChunksState<P, D, T>(binding);
      const reset = prev !== null && next.denial === null
        && (next.accessKey !== prev.accessKey || next.readIdentity !== prev.readIdentity || next.gateOpen !== prev.gateOpen);
      if (reset) resetRefusal();
      state = next;
      const nextPublished = publishedState === null || reset
        ? next
        : stepChunks(publishedState, { type: 'bind', ...binding });
      setPublished(nextPublished);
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
    mount: () => { mounted = true; driveReads(true); },
    sync: () => { driveReads(true); },
    unmount: () => {
      mounted = false;
      suspendedByLayout = false;
      if (visible) suspend();
      else { cancelPublish(); clearRateLimitTimer(); abortAll(); }
    },
    retry: (key?: string) => {
      if (!state || !latest.gateOpen) return;
      const prev = state;
      const next = stepChunks(state, { type: 'retry', key });
      if (next === prev) return;
      if (prev.denial !== null && next.denial === null) resetRefusal();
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
  const { route } = useHostPlatform();
  const { gen } = useQueryEngine();
  const { ready, missing, read, identity } = useMenuReadIdentity(spec);
  const watchSnapshot = useEndpointWatchSnapshot([spec.id, ...alsoInvalidatedBy]);
  const gateOpen = ready && missing === null;
  const requestRoute = screenReadRoute(route);

  // `identity` is [spec.id, projected, lentInstanceId, scopeValidationIdOrNull].
  // Denial latches across watch and Scope revalidation, clearing only on session, endpoint, Context or lent change.
  const accessKey = jsonHash([gen, identity[0], identity[1], identity[2]]);
  const readIdentity = jsonHash([accessKey, identity[3], watchSnapshot]);

  const seenKeys = new Set<string>();
  const normalizedChunks = chunks.map(chunk => {
    if (seenKeys.has(chunk.key)) throw new Error(`useProtectedChunks(${spec.id}): duplicate chunk key "${chunk.key}"`);
    seenKeys.add(chunk.key);
    return { key: chunk.key, params: chunk.params, paramsHash: jsonHash(chunk.params) };
  });
  const chunksHash = jsonHash(normalizedChunks.map(chunk => [chunk.key, chunk.paramsHash]));
  const [firstFrom, firstTo] = first;
  const binding = useMemo<ChunksBinding<P>>(
    () => ({ accessKey, readIdentity, gateOpen, chunks: normalizedChunks, first: [firstFrom, firstTo] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `chunksHash` stands for `normalizedChunks`
    [accessKey, readIdentity, gateOpen, chunksHash, firstFrom, firstTo],
  );

  const online = useSyncExternalStore(subscribeOnline, getOnline, getServerOnline);
  const [store] = useState(() => createChunksStore<P, T, D>({ read, decode, empty, gateOpen, requestRoute }));
  const [revealEpoch, setRevealEpoch] = useState(0);
  const getSnapshot = () => store.view(binding);
  const view = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);

  useInsertionEffect(() => { store.setLatest({ read, decode, empty, gateOpen, requestRoute }); });
  useInsertionEffect(() => { store.commit(binding); }, [store, binding]);
  useLayoutEffect(() => {
    if (store.reveal()) setRevealEpoch(n => n + 1);
    return () => { store.suspend(); };
  }, [store]);
  useEffect(() => { store.mount(); return () => { store.unmount(); }; }, [store]);
  useEffect(() => { store.sync(); }, [store, binding, gateOpen, online, revealEpoch]);

  const refusal = gateOpen ? view.refusal : null;
  const refusalPending = useScreenRefusalPending(
    refusal ? refusal.response : null,
    refusal,
    spec.menuId,
    refusal ? refusal.requestRoute : undefined,
  );
  const retry = useCallback((key?: string) => store.retry(key), [store]);

  if (missing !== null) return { status: 'idle', missing, retry };
  if (!ready) return { status: 'loading', retry };
  if (view.status === 'denied') {
    return refusalPending ? { status: 'loading', retry } : { status: 'denied', response: view.response, retry };
  }
  if (refusalPending && refusal && refusal.covered !== null) {
    const heldParts = new Map(view.parts);
    for (const [key, response] of refusal.covered) {
      const part = heldParts.get(key);
      if (part?.status === 'failed' && part.response === response) {
        heldParts.set(key, { status: 'reading' });
      }
    }
    return { status: 'open', parts: heldParts, outdated: view.outdated, retry };
  }
  return { status: 'open', parts: view.parts, outdated: view.outdated, retry };
}
