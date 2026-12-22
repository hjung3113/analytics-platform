/**
 * What the host knows about whose session the cookie holds (#4342). A 401 does not end the session: the host asks the
 * server once, and until it answers nobody knows which account the cookie belongs to.
 */
export type SessionCheck = Readonly<{
  /** `failed`: the last check got no answer and the host retries after a wait. `lost`: the server asked for a login. */
  state: 'confirmed' | 'checking' | 'failed' | 'lost';
  /** Moves when the account, its permissions or its Scope change. A new token for the same session does not move it. */
  revision: number;
  /** How many checks have started. A request that sees it move was in flight during a check. */
  started: number;
  /** Resolves when the running check ends, whatever its result; already resolved when none runs. Never rejects. */
  settled: Promise<void>;
}>;

type SessionGate = Readonly<{
  /** Absent when the host has no such check: requests are then sent at once, as before. */
  sessionCheck?: (() => SessionCheck) | undefined;
  /** The generation the request started under is over. */
  isSuperseded: () => boolean;
  signal?: AbortSignal | undefined;
  /** The error of a request that cannot be answered until the host confirms the session. Callers may retry it. */
  unconfirmed: () => Error;
  /** Present for a write: the error of one held back until its session was over. It was never sent. */
  refuseWrite?: () => Error;
}>;

/** Never settles, so nothing of an ended session reaches a caller. Only the caller's own abort still rejects it. */
const never = (signal: AbortSignal | undefined): Promise<never> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

async function settledOrAborted(settled: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return settled;
  const wait = new AbortController();
  try {
    await Promise.race([
      settled,
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true, signal: wait.signal });
      }),
    ]);
  } finally {
    wait.abort();
  }
}

/**
 * Sends one request under the session it starts in. Both feature transports (the API client and the bridge's
 * space-links reads) go through here, so they follow one rule while the host checks the session:
 *
 * - Nothing is sent until the session is confirmed. When the check fails the request rejects with `unconfirmed()`.
 * - A read that a check overlapped is read again once, because nobody can tell for which account it was answered.
 *   A second overlap rejects with `unconfirmed()`, so repeated checks cannot keep a read going.
 * - A read of an ended session never settles.
 * - A sent write always settles with its own result and is never sent twice: the server may have committed it.
 */
export async function sendUnderSession<T>(gate: SessionGate, send: () => Promise<T>): Promise<T> {
  const { sessionCheck, isSuperseded, signal, refuseWrite } = gate;
  const revision = sessionCheck?.().revision;
  const isEnded = () => {
    const check = sessionCheck?.();
    return isSuperseded() || check?.state === 'lost' || check?.revision !== revision;
  };

  for (let repeated = false; ; repeated = true) {
    if (sessionCheck !== undefined) {
      // No `await` on the confirmed path: the request leaves in the same task as its caller.
      for (let check = sessionCheck(); ; check = sessionCheck()) {
        signal?.throwIfAborted();
        if (isEnded()) {
          if (refuseWrite) throw refuseWrite();
          return never(signal);
        }
        if (check.state === 'confirmed') break;
        if (check.state === 'failed') throw gate.unconfirmed();
        await settledOrAborted(check.settled, signal);
      }
    }
    if (refuseWrite) return send();

    const started = sessionCheck?.().started;
    const outcome = await send().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (sessionCheck !== undefined) signal?.throwIfAborted();
    if (isEnded() && !signal?.aborted) return never(signal);
    if (sessionCheck?.().started === started) {
      if (outcome.ok) return outcome.value;
      throw outcome.error;
    }
    if (repeated) throw gate.unconfirmed();
  }
}
