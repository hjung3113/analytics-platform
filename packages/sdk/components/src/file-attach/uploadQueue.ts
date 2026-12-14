import type { UploadFileResponse } from '@ap/contracts';

// The server defaults to four upload slots per process. Leave room for other uploaders.
const CONCURRENT_UPLOADS = 2;
const BUSY_RETRY_SECONDS = 5;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const MIN_RETRY_SECONDS = 1;
const MAX_TIMER_MS = 2 ** 31 - 1;

export function uploadRetryDelay(capacity: NonNullable<UploadFileResponse['capacity']>): number {
  const seconds = capacity.retryAfterSeconds;
  if (seconds === undefined || !Number.isSafeInteger(seconds) || seconds < 0) {
    return capacity.reason === 'busy' ? BUSY_RETRY_SECONDS : RATE_LIMIT_WINDOW_SECONDS;
  }
  return Math.max(seconds, MIN_RETRY_SECONDS);
}

type Refusal = NonNullable<UploadFileResponse['capacity']>;
export type UploadSettled = 'uploaded' | Refusal | undefined;
export type UploadEntry = { id: string; name?: string; ordinal?: number; send: () => Promise<UploadSettled>; fail: (reason: Refusal['reason']) => void };
type Pause = { reason: Refusal['reason']; until: number };
export type UploadPause = Pause & { seconds: number };
type Options = {
  giveUpAfterMs?: number;
  compare?: (a: string, b: string) => number;
  onPause?: (pause: UploadPause | null) => void;
};
type State = Pick<Options, 'compare'> & {
  giveUpAfterMs: number;
  enabled: boolean;
  waiting: readonly UploadEntry[];
  running: readonly UploadEntry[];
  pause: Pause | null;
  stalledSince: number | null;
  // A shorter refusal from a sibling still in flight cannot reopen a failed episode.
  gaveUp: boolean;
};
type Event =
  | { type: 'add'; entry: UploadEntry }
  | { type: 'addBatch'; entries: readonly UploadEntry[] }
  | { type: 'settled'; entry: UploadEntry; result: UploadSettled }
  | { type: 'remove'; ids: ReadonlySet<string> }
  | { type: 'enabled'; enabled: boolean }
  | { type: 'reset' | 'cancel' | 'wake' };
type Effect =
  | { type: 'send'; entry: UploadEntry }
  | { type: 'fail'; entry: UploadEntry; reason: Refusal['reason'] }
  | { type: 'pause'; pause: Pause | null }
  | { type: 'wake'; at: number };

export function createUploadState({ giveUpAfterMs = Infinity, compare }: Options = {}): State {
  return { giveUpAfterMs, compare, enabled: false, waiting: [], running: [], pause: null, stalledSince: null, gaveUp: false };
}

export function compareUploadNames(
  compare: NonNullable<Options['compare']>,
  left: { name: string; ordinal?: number | undefined },
  right: { name: string; ordinal?: number | undefined },
) {
  return compare(left.name, right.name) || (left.ordinal ?? 0) - (right.ordinal ?? 0);
}

function enqueue({ waiting, compare }: State, entry: UploadEntry) {
  const index = compare ? waiting.findIndex(item => compareEntries(compare, entry, item) < 0) : -1;
  return index < 0 ? [...waiting, entry] : [...waiting.slice(0, index), entry, ...waiting.slice(index)];
}

function compareEntries(compare: NonNullable<Options['compare']>, left: UploadEntry, right: UploadEntry) {
  return compareUploadNames(compare, { name: left.name ?? left.id, ordinal: left.ordinal }, { name: right.name ?? right.id, ordinal: right.ordinal });
}

export function step(state: State, event: Event, now: number): [State, Effect[]] {
  const effects: Effect[] = [];
  switch (event.type) {
    case 'add':
    case 'addBatch': {
      const ids = new Set([...state.waiting, ...state.running].map(item => item.id));
      const waiting = [...state.waiting];
      const entries = event.type === 'add' ? [event.entry] : event.entries;
      for (const entry of entries) {
        if (ids.has(entry.id)) continue;
        ids.add(entry.id);
        waiting.push(entry);
      }
      if (waiting.length === state.waiting.length) return [state, effects];
      const compare = state.compare;
      if (compare) waiting.sort((left, right) => compareEntries(compare, left, right));
      state = { ...state, waiting, stalledSince: null, gaveUp: false };
      break;
    }
    case 'settled': {
      const { entry, result } = event;
      if (!state.running.includes(entry)) return [state, effects];
      state = { ...state, running: state.running.filter(item => item !== entry) };
      if (result === 'uploaded') state.stalledSince = null;
      else if (result) {
        const start = state.stalledSince ?? now;
        const until = now + uploadRetryDelay(result) * 1000;
        if (state.gaveUp || until > start + state.giveUpAfterMs) {
          for (const item of [entry, ...state.waiting]) effects.push({ type: 'fail', entry: item, reason: result.reason });
          effects.push({ type: 'pause', pause: null });
          return [{ ...state, waiting: [], pause: null, gaveUp: true }, effects];
        }
        state.waiting = enqueue(state, entry);
        state.stalledSince = start;
        if (!state.pause || until > state.pause.until) {
          state.pause = { reason: result.reason, until };
          effects.push({ type: 'pause', pause: state.pause });
        }
      }
      break;
    }
    case 'remove': {
      const keep = (entry: UploadEntry) => !event.ids.has(entry.id);
      state = { ...state, waiting: state.waiting.filter(keep), running: state.running.filter(keep) };
      break;
    }
    case 'reset':
    case 'cancel':
      return [{ ...createUploadState(state), enabled: state.enabled, running: event.type === 'cancel' ? state.running : [] }, [{ type: 'pause', pause: null }]];
    case 'enabled':
      state = { ...state, enabled: event.enabled };
      break;
    case 'wake': break;
  }
  if (!state.enabled || !state.waiting.length) return [state, effects];
  if (state.pause && state.pause.until > now) return [state, [...effects, { type: 'wake', at: state.pause.until }]];
  const entries = state.waiting.slice(0, CONCURRENT_UPLOADS - state.running.length);
  if (!entries.length) return [state, effects];
  if (state.pause) effects.push({ type: 'pause', pause: null });
  for (const entry of entries) effects.push({ type: 'send', entry });
  return [{ ...state, waiting: state.waiting.slice(entries.length), running: [...state.running, ...entries], pause: null }, effects];
}

/** One queue per attachment session. A capacity refusal pauses dispatch across the whole queue. */
export function createUploadQueue(options: Options = {}) {
  let state = createUploadState(options);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reserved = new Map<UploadEntry, Effect>();

  async function run(entry: UploadEntry) {
    let result: UploadSettled;
    try {
      result = await entry.send();
    } finally {
      dispatch({ type: 'settled', entry, result });
    }
  }

  function dispatch(event: Event) {
    const now = performance.now();
    if (event.type === 'enabled' && !event.enabled && reserved.size) {
      state = {
        ...state,
        waiting: [...reserved.keys(), ...state.waiting],
        running: state.running.filter(entry => !reserved.has(entry)),
      };
      reserved.clear();
    }
    const [next, effects] = step(state, event, now);
    if (next === state && !effects.length) return;
    state = next;
    clearTimeout(timer);
    for (const entry of reserved.keys()) {
      if (!state.running.includes(entry)) reserved.delete(entry);
    }
    // Register each reservation before callbacks can re-enter dispatch.
    for (const effect of effects) {
      if (effect.type === 'send') reserved.set(effect.entry, effect);
    }
    for (const effect of effects) {
      switch (effect.type) {
        case 'send':
          if (reserved.get(effect.entry) !== effect) break;
          reserved.delete(effect.entry);
          void run(effect.entry);
          break;
        case 'fail': effect.entry.fail(effect.reason); break;
        case 'pause':
          options.onPause?.(effect.pause && { ...effect.pause, seconds: Math.ceil((effect.pause.until - now) / 1000) });
          break;
        case 'wake':
          if (state === next) timer = setTimeout(() => dispatch({ type: 'wake' }), Math.min(effect.at - now, MAX_TIMER_MS));
          break;
      }
    }
  }

  return {
    setEnabled: (enabled: boolean) => dispatch({ type: 'enabled', enabled }),
    add: (id: string, send: UploadEntry['send'], fail: UploadEntry['fail']) => dispatch({ type: 'add', entry: { id, send, fail } }),
    addBatch: (entries: readonly UploadEntry[]) => dispatch({ type: 'addBatch', entries }),
    remove: (ids: readonly string[]) => dispatch({ type: 'remove', ids: new Set(ids) }),
    cancel: () => dispatch({ type: 'cancel' }),
    reset: () => dispatch({ type: 'reset' }),
  };
}
