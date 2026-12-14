import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { serializeGlobal, type ApiResponse } from '@ap/contracts';
import { jsonHash } from '../json-hash';
import { useHostPlatform, useQueryEngine } from '../platform/platform';
import { errorEnvelope, type PlatformQueryOptions, type QueryState } from './query';
import type { QueryAnswer } from './query-engine';

// Order protected reads by their start, including in-flight reads and reads within the same millisecond.
let lastProtectedRequest = 0;

type ProtectedActivation = {
  baseKey: readonly unknown[];
  baseHash: string;
  ready: boolean;
  refreshEpoch: number;
  seq: number;
  discardThrough: number;
  queued: boolean;
  cancelled: boolean;
};

/**
 * Protected single-read lifecycle (contract §17/§19) on the Kernel's internal query client (ADR-0086).
 *
 * Each activation (mount, gate reopen, input or session-generation change — including returning to earlier inputs —
 * `refreshEpoch` change, or `refetch`) requires a settled answer from a read started after that activation. Prior and
 * cached answers, completion timestamps, and `previousResult` are withheld while fetching, paused offline, or disabled.
 * Refreshes requested while an active read is running coalesce into one follow-up; `cancel` aborts the current
 * activation, clears its queued follow-up, and ignores late callbacks from retired activations.
 *
 * A `run` already in flight keeps the function it started with; a read paused offline before starting uses the latest
 * committed `run` on resume. Calling `refetch` or `cancel` inside a pending React transition replays against the
 * pre-transition activation record until the transition lands (never showing a stale answer or sending a retired read).
 */
export function useProtectedPlatformQuery<T>(
  run: (signal: AbortSignal) => Promise<ApiResponse<T>>,
  options: PlatformQueryOptions = {},
): QueryState<T> {
  const { pageInputs = null, enabled = true, identity = 'context', refreshEpoch = 0 } = options;
  const { global } = useHostPlatform();
  const { client, gen } = useQueryEngine();
  const instance = useId();
  const baseKey = ['platform-protected', gen, instance, identity === 'session' ? null : serializeGlobal(global), pageInputs] as const;
  const baseHash = jsonHash(baseKey);
  const ready = enabled;

  const [activation, setActivation] = useState<ProtectedActivation>(() => ({
    baseKey,
    baseHash,
    ready,
    refreshEpoch,
    seq: 1,
    discardThrough: lastProtectedRequest,
    queued: false,
    cancelled: false,
  }));

  const activationKey = [...activation.baseKey, activation.seq];
  const running = client.getQueryState(activationKey)?.fetchStatus === 'fetching';
  const activeRunning = running && !(ready && activation.cancelled);
  const inputsChanged = activation.baseHash !== baseHash;
  const reopenedGate = ready && !activation.ready;
  const epochBumped = ready && !Object.is(activation.refreshEpoch, refreshEpoch);
  const replace = inputsChanged || reopenedGate || (ready && !activeRunning && (epochBumped || activation.queued));

  let currentActivation = activation;
  if (replace || epochBumped) {
    currentActivation = {
      baseKey,
      baseHash,
      ready,
      refreshEpoch,
      seq: activation.seq + Number(replace),
      discardThrough: lastProtectedRequest,
      queued: !replace,
      cancelled: false,
    };
    setActivation(currentActivation);
  } else if (activation.ready !== ready || !Object.is(activation.refreshEpoch, refreshEpoch)) {
    currentActivation = {
      ...activation,
      ready,
      refreshEpoch,
      queued: ready ? activation.queued : false,
      cancelled: ready ? activation.cancelled : false,
    };
    setActivation(currentActivation);
  }

  const cancelled = ready && currentActivation.cancelled;
  const active = ready && !cancelled;
  const queryKey = [...currentActivation.baseKey, currentActivation.seq] as const;
  const hash = jsonHash(queryKey);

  // Transport guard: Activity reveal reconnects passive subscribe effects before observer.setOptions,
  // which can trigger queryFn with the pre-hide key. Layout effects reconnect first, so comparing the
  // incoming key against the committed active hash blocks retired reads before run() and sweeps the
  // rebuilt pre-hide entry once unobserved. Read only inside queryFn, never during render or callbacks.
  const committedHashRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    committedHashRef.current = active ? hash : null;
    return () => {
      committedHashRef.current = null;
    };
  }, [active, hash]);

  const query = useQuery<QueryAnswer<T>>({
    queryKey,
    queryFn: async ({ queryKey: activeKey, signal }) => {
      const activeHash = jsonHash(activeKey);
      if (activeHash !== committedHashRef.current) {
        queueMicrotask(() => {
          const stale = client.getQueryCache().get(activeHash);
          if (stale && stale.getObserversCount() === 0) client.getQueryCache().remove(stale);
        });
        throw new DOMException('aborted', 'AbortError');
      }
      const request = ++lastProtectedRequest;
      try {
        const response = await run(signal);
        return { response, request };
      } catch (error) {
        // Only the Kernel's own abort means superseded (#183); any other rejection — even an adapter-internal AbortError
        // timeout — is the normal error path, like validateScope since #167.
        if (signal.aborted) throw error;
        return { response: errorEnvelope(error), request };
      }
    },
    enabled: active,
  }, client);

  // The key is private to this observer. Clean up inactive answers after the observer moves,
  // including on unmount, while allowing StrictMode to replay the effect with the same key.
  useEffect(() => {
    const cache = client.getQueryCache();
    const entry = cache.get(hash);
    return () => queueMicrotask(() => {
      if (entry && cache.get(hash) === entry && entry.getObserversCount() === 0) cache.remove(entry);
    });
  }, [client, hash]);

  const refetch = useCallback(() => {
    setActivation(prev => {
      if (!prev.ready) return prev;
      const isFetching = !prev.cancelled && client.getQueryState([...prev.baseKey, prev.seq])?.fetchStatus === 'fetching';
      return {
        ...prev,
        seq: isFetching ? prev.seq : prev.seq + 1,
        discardThrough: lastProtectedRequest,
        queued: isFetching,
        cancelled: false,
      };
    });
  }, [client]);

  const activationSeq = currentActivation.seq;
  const pause = useCallback(() => {
    setActivation(prev => (prev.ready && prev.seq === activationSeq ? { ...prev, cancelled: true, queued: false } : prev));
  }, [activationSeq]);

  const answer = query.data;
  const shown = active && !currentActivation.queued && query.fetchStatus === 'idle' && answer !== undefined && answer.request > currentActivation.discardThrough
    ? answer
    : null;
  const status = cancelled || shown !== null ? 'done' : 'loading';
  const cancel = active && query.fetchStatus !== 'idle' ? pause : undefined;

  return {
    status,
    response: shown?.response ?? null,
    missing: [],
    completedAt: shown ? query.dataUpdatedAt : null,
    refetch,
    cancel,
    cancelled: cancelled || undefined,
    previousResult: undefined,
  };
}
