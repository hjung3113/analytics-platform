import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from 'react';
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
  /** The rendered activation, comparable by reference only. */
  activation: object;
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

/** Identity of one activation. Compared by reference only, so nothing can count, reuse or rebase it. */
type Activation = { readonly demand: number };

/**
 * Internal effect-based read lifecycle for private, non-shared protected reads.
 *
 * Everything shown is derived: an answer, a cancellation and a reconnect each name the activation they
 * belong to, and count only while that activation is the rendered one. No state is adjusted while
 * rendering, so a held transition cannot revive, reuse or overwrite one.
 * Transport starts only inside the passive effect of a committed tree: a reconnect asks React to run that
 * effect again instead of starting a read itself, so a retired or unmounted reader never sends.
 * No TanStack Query cache entry is created.
 */
export function useActivationRead<T>(options: UseActivationReadOptions<T>): ActivationReadState<T> {
  const { identityHash, enabled, refreshEpoch = 0, run, onError } = options;

  const [demand, setDemand] = useState(0);
  const activation = useMemo<Activation>(
    () => ({ demand }),
    // A new activation per identity, gate, epoch or restart change, also when an earlier value returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys are the identity, not inputs of the value
    [identityHash, enabled, refreshEpoch, demand],
  );

  const [settled, setSettled] = useState<{ activation: Activation; answer: T; completedAt: number } | null>(null);
  // Marks are only added: a late cancel of an earlier activation must not take back the current one.
  const [cancels, setCancels] = useState<readonly Activation[]>([]);
  const [reconnect, setReconnect] = useState<{ activation: Activation; count: number } | null>(null);

  const accepted = enabled && settled?.activation === activation ? settled : null;
  const cancelled = enabled && !accepted && cancels.includes(activation);
  const pending = enabled && !accepted && !cancelled;
  const reconnects = reconnect?.activation === activation ? reconnect.count : 0;

  const latestRef = useRef({ run, onError });
  useInsertionEffect(() => {
    latestRef.current = { run, onError };
  });

  useEffect(() => {
    if (!pending) return;
    if (!onlineManager.isOnline()) {
      const wake = () => setReconnect({ activation, count: reconnects + 1 });
      const unsubscribe = onlineManager.subscribe(isOnline => { if (isOnline) wake(); });
      // Subscribing may itself bring the manager online.
      if (onlineManager.isOnline()) wake();
      return unsubscribe;
    }

    const controller = new AbortController();
    const latest = latestRef.current;
    let live = true;
    let done = false;
    const read = async () => {
      let answer: T;
      try {
        // The executor turns a synchronous throw into a rejection, so every outcome settles asynchronously.
        answer = await new Promise<T>(resolve => { resolve(latest.run(controller.signal)); });
      } catch (error) {
        // Only this invocation's own abort means superseded (#183); any other rejection —
        // including an adapter-internal AbortError timeout — converts via `onError`.
        if (!live) return;
        answer = latest.onError(error);
      }
      if (!live) return;
      done = true;
      setSettled({ activation, answer, completedAt: Date.now() });
    };
    void read();
    return () => {
      live = false;
      if (!done) controller.abort();
    };
  }, [activation, pending, reconnects]);

  const restart = useCallback(() => setDemand(count => count + 1), []);
  const cancel = useCallback(() => setCancels(marks => [...marks, activation]), [activation]);

  return {
    activation,
    answer: accepted?.answer ?? null,
    completedAt: accepted?.completedAt ?? null,
    pending,
    cancelled,
    restart,
    cancel: pending ? cancel : undefined,
  };
}
