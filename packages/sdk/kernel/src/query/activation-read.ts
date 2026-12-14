import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';

export type UseActivationReadOptions<T> = {
  /** Opaque identity hash supplied by the caller (must include session `gen`). Any change starts a new activation. */
  identityHash: string;
  /** Gate: transport runs only while enabled. Reopening starts a new activation; closing hides answers immediately. */
  enabled: boolean;
  /** Optional external demand epoch (default 0). Changing while enabled starts a new activation. */
  refreshEpoch?: number;
  /** Async reader executed at most once per committed active activation (or replayed under StrictMode). */
  run: (signal: AbortSignal) => Promise<T>;
  /** Converts a non-kernel-abort throw/rejection into an answer value. */
  onError: (error: unknown) => T;
};

export type ActivationReadState<T> = {
  /** Monotonic activation id owned by the core. */
  activation: number;
  /** Accepted answer for the current activation, or null while pending, disabled, or cancelled. */
  answer: T | null;
  /** Client timestamp (`Date.now()`) when `answer` was accepted, or null. */
  completedAt: number | null;
  /** True while enabled, not cancelled, and not yet settled (in-flight or waiting for online). */
  pending: boolean;
  /** True while enabled and cancelled. */
  cancelled: boolean;
  /** Stable callback: while enabled, starts a new activation and aborts any prior in-flight request. */
  restart: () => void;
  /** Defined only while pending; cancels only this activation if still enabled and pending. */
  cancel: (() => void) | undefined;
};

type ActivationPhase<T> =
  | { kind: 'pending' }
  | { kind: 'cancelled' }
  | { kind: 'accepted'; answer: T; completedAt: number };

type CoreState<T> = {
  identityHash: string;
  enabled: boolean;
  refreshEpoch: number;
  activation: number;
  phase: ActivationPhase<T>;
};

const PENDING_PHASE: ActivationPhase<never> = { kind: 'pending' };
const CANCELLED_PHASE: ActivationPhase<never> = { kind: 'cancelled' };

/**
 * Internal effect-based read lifecycle for private, non-shared protected reads.
 *
 * One passive effect per `(activation, pending)` owns the `AbortController` and `onlineManager` wait.
 * No TanStack Query cache entry is created. Every demand (identity change, gate reopen, `refreshEpoch`
 * change, or `restart`) advances the activation id, clears prior answers in the same render, and aborts
 * prior transport. Late completions from retired activations are disregarded even if the adapter ignores
 * `signal`.
 */
export function useActivationRead<T>(options: UseActivationReadOptions<T>): ActivationReadState<T> {
  const { identityHash, enabled, refreshEpoch = 0, run, onError } = options;

  const [state, setState] = useState<CoreState<T>>(() => ({
    identityHash,
    enabled,
    refreshEpoch,
    activation: 1,
    phase: PENDING_PHASE,
  }));

  const identityChanged = state.identityHash !== identityHash;
  const reopenedGate = enabled && !state.enabled;
  const epochBumped = enabled && !Object.is(state.refreshEpoch, refreshEpoch);
  const replace = identityChanged || reopenedGate || epochBumped;

  let current = state;
  if (replace) {
    current = {
      identityHash,
      enabled,
      refreshEpoch,
      activation: state.activation + 1,
      phase: PENDING_PHASE,
    };
    setState(current);
  } else if (state.enabled !== enabled || !Object.is(state.refreshEpoch, refreshEpoch)) {
    current = {
      ...state,
      enabled,
      refreshEpoch,
      phase: enabled ? state.phase : PENDING_PHASE,
    };
    setState(current);
  }

  const cancelled = current.enabled && current.phase.kind === 'cancelled';
  const accepted = current.enabled && current.phase.kind === 'accepted' ? current.phase : null;
  const pending = current.enabled && current.phase.kind === 'pending';
  const currentActivation = current.activation;

  // Committed refs updated in layout phase without cleanup nulling so Suspense hiding preserves them
  // and Activity reveal publishes the latest `run` before the passive transport effect reconnects.
  const runRef = useRef(run);
  const onErrorRef = useRef(onError);
  useLayoutEffect(() => {
    runRef.current = run;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    if (!pending) return;

    const controller = new AbortController();
    let live = true;
    let started = false;
    let settled = false;
    let unsubscribeOnline: (() => void) | null = null;

    const clearOnlineSubscription = () => {
      if (!unsubscribeOnline) return;
      const unsub = unsubscribeOnline;
      unsubscribeOnline = null;
      unsub();
    };

    const finish = (answer: T) => {
      if (!live) return;
      const completedAt = Date.now();
      setState(prev => {
        if (!prev.enabled || prev.activation !== currentActivation || prev.phase.kind !== 'pending') {
          return prev;
        }
        return { ...prev, phase: { kind: 'accepted', answer, completedAt } };
      });
    };

    const start = () => {
      if (!live || started) return;
      started = true;
      clearOnlineSubscription();
      const activeRun = runRef.current;
      const activeOnError = onErrorRef.current;

      const execute = async () => {
        try {
          const answer = await activeRun(controller.signal);
          settled = true;
          finish(answer);
        } catch (error) {
          settled = true;
          // Only this invocation's own abort means superseded (#183); any other rejection —
          // including an adapter-internal AbortError timeout — converts via `onError`.
          if (!live || controller.signal.aborted) return;
          finish(activeOnError(error));
        }
      };
      void execute();
    };

    if (onlineManager.isOnline()) {
      start();
    } else {
      unsubscribeOnline = onlineManager.subscribe(isOnline => {
        if (isOnline) start();
      });
      // Re-check synchronously after subscribing so an intervening online transition is never missed.
      if (started) {
        clearOnlineSubscription();
      } else if (onlineManager.isOnline()) {
        start();
      }
    }

    return () => {
      live = false;
      clearOnlineSubscription();
      if (!settled) controller.abort();
    };
  }, [currentActivation, pending]);

  const restart = useCallback(() => {
    setState(prev => {
      if (!prev.enabled) return prev;
      return {
        ...prev,
        activation: prev.activation + 1,
        phase: PENDING_PHASE,
      };
    });
  }, []);

  const pause = useCallback(() => {
    setState(prev => {
      if (!prev.enabled || prev.activation !== currentActivation || prev.phase.kind !== 'pending') {
        return prev;
      }
      return { ...prev, phase: CANCELLED_PHASE };
    });
  }, [currentActivation]);

  return {
    activation: currentActivation,
    answer: accepted?.answer ?? null,
    completedAt: accepted?.completedAt ?? null,
    pending,
    cancelled,
    restart,
    cancel: pending ? pause : undefined,
  };
}
