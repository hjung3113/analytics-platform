import { useEffect, useInsertionEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
  onAccept?: (answer: T) => void;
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

/** One read and how it stands. `read` names it by reference; a new object means the effect runs again. */
type ReadState<T> =
  | { readonly read: object; readonly phase: 'pending' | 'cancelled' }
  | { readonly read: object; readonly phase: 'answered'; readonly answer: T; readonly completedAt: number };

/** The rendered inputs and the state a reader starts from when they are committed. */
type Activation<T> = { readonly start: ReadState<T> };
type ActivationInputs<T> = Pick<UseActivationReadOptions<T>, 'enabled' | 'run' | 'onError' | 'onAccept'> & {
  key: Activation<T>;
};

/**
 * The single owner of one reader's state, outside React's update queue. Every event is judged and applied
 * when it happens, against the committed activation, so it cannot be held, replayed or applied to a later one.
 */
function createReader<T>(committed: { readonly current: ActivationInputs<T> | null }) {
  let state: ReadState<T> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ReadState<T>) => {
    state = next;
    listeners.forEach(listener => listener());
  };
  const isPending = (read: object) => committed.current?.enabled && state?.phase === 'pending' && state.read === read;

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** An activation that is not committed yet (or no longer) shows its start state, never another one's answer. */
    view: (activation: Activation<T>): ReadState<T> =>
      (committed.current?.key === activation && state !== null ? state : activation.start),
    /** Replaces the previous activation and drops its answer. Nothing to publish: it was rendered from `start`. */
    commit: (activation: Activation<T>) => {
      state = activation.start;
    },
    restart: () => { if (committed.current?.enabled) publish({ read: {}, phase: 'pending' }); },
    wake: (read: object) => { if (isPending(read)) publish({ read, phase: 'pending' }); },
    cancel: (read: object) => { if (isPending(read)) publish({ read, phase: 'cancelled' }); },
    settle: (read: object, answer: T, onAccept?: (answer: T) => void) => {
      if (!isPending(read)) return;
      state = { read, phase: 'answered', answer, completedAt: Date.now() };
      onAccept?.(answer);
      listeners.forEach(listener => listener());
    },
  };
}

/** The reader's last commit is available before layout work and cleared on removal. */
export function useCommittedRead<T>(rendered: T) {
  const committed = useRef<T | null>(null);
  useInsertionEffect(() => {
    committed.current = rendered;
    return () => { committed.current = null; };
  });
  return committed;
}

/**
 * Internal effect-based read lifecycle for private, non-shared protected reads.
 *
 * Transport starts only inside the passive effect of a committed tree: a reconnect asks React to run that
 * effect again instead of starting a read itself, so a retired or unmounted reader never sends.
 * No TanStack Query cache entry is created.
 */
export function useActivationRead<T>(options: UseActivationReadOptions<T>): ActivationReadState<T> {
  const { identityHash, enabled, refreshEpoch = 0, run, onError, onAccept } = options;

  const activation = useMemo<Activation<T>>(
    () => ({ start: { read: {}, phase: 'pending' } }),
    // A new activation per identity, gate or epoch change, also when an earlier value returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys are the identity, not inputs of the value
    [identityHash, enabled, refreshEpoch],
  );
  const committed = useCommittedRead({ key: activation, enabled, run, onError, onAccept });
  const [reader] = useState(() => createReader<T>(committed));
  const view = () => reader.view(activation);
  const state = useSyncExternalStore(reader.subscribe, view, view);
  const pending = enabled && state.phase === 'pending';

  useInsertionEffect(() => { reader.commit(activation); }, [reader, activation]);

  useEffect(() => {
    const dispatched = committed.current;
    if (!pending || !dispatched?.enabled || dispatched.key !== activation) return;
    const { read } = state;
    if (!onlineManager.isOnline()) {
      const wake = () => reader.wake(read);
      const unsubscribe = onlineManager.subscribe(isOnline => { if (isOnline) wake(); });
      // Subscribing may itself bring the manager online.
      if (onlineManager.isOnline()) wake();
      return unsubscribe;
    }

    const controller = new AbortController();
    let live = true;
    let done = false;
    const start = async () => {
      let answer: T;
      try {
        // The executor turns a synchronous throw into a rejection, so every outcome settles asynchronously.
        answer = await new Promise<T>(resolve => { resolve(dispatched.run(controller.signal)); });
      } catch (error) {
        // Only this invocation's own abort means superseded (#183); any other rejection —
        // including an adapter-internal AbortError timeout — converts via `onError`.
        if (!live) return;
        answer = dispatched.onError(error);
      }
      if (!live) return;
      done = true;
      reader.settle(read, answer, dispatched.onAccept);
    };
    void start();
    return () => {
      live = false;
      if (!done) controller.abort();
    };
  }, [reader, state, pending, committed, activation]);

  const { read } = state;
  const cancel = useMemo(() => () => reader.cancel(read), [reader, read]);

  return {
    activation: read,
    answer: enabled && state.phase === 'answered' ? state.answer : null,
    completedAt: enabled && state.phase === 'answered' ? state.completedAt : null,
    pending,
    cancelled: enabled && state.phase === 'cancelled',
    restart: reader.restart,
    cancel: pending ? cancel : undefined,
  };
}
