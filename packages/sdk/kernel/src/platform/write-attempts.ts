import { randomUuidV4, type ActionOutcome, type ActionResponse } from '@ap/contracts';

type WriteRefusal = Exclude<ActionOutcome, 'ok' | 'unknown' | 'error'>;
type RecordIdentity = { gen: string; fingerprint: string };
type AttemptRecord = Readonly<RecordIdentity & (
  | { phase: 'sending'; key: string; prior: WriteRefusal | 'unknown' | null }
  | { phase: 'unknown'; key: string }
  | { phase: 'refused'; outcome: WriteRefusal }
)>;

type WriteAttemptsSnapshot = Readonly<{
  records: ReadonlyMap<string, AttemptRecord>;
  epoch: number;
  done: Readonly<{ id: string; seq: number }> | null;
}>;

type WriteAttemptsEvent =
  | { type: 'run'; id: string; gen: string; key: string; fingerprint: string }
  | { type: 'settle'; id: string; key: string; outcome: ActionOutcome }
  | { type: 'dismiss'; id: string }
  | { type: 'confirm' }
  | { type: 'generation'; gen: string };

export const emptyWriteAttempts: WriteAttemptsSnapshot = Object.freeze({
  records: new Map<string, AttemptRecord>(), epoch: 0, done: null,
});

function replaceRecord(state: WriteAttemptsSnapshot, id: string, record?: AttemptRecord): WriteAttemptsSnapshot {
  const records = new Map(state.records);
  if (record) records.set(id, Object.freeze(record));
  else records.delete(id);
  return Object.freeze({ ...state, records });
}

export function reduceWriteAttempts(state: WriteAttemptsSnapshot, event: WriteAttemptsEvent): WriteAttemptsSnapshot {
  if (event.type === 'confirm') return Object.freeze({ ...state, epoch: state.epoch + 1 });
  if (event.type === 'generation') {
    const records = new Map([...state.records].filter(([, record]) => record.gen === event.gen));
    return records.size === state.records.size ? state : Object.freeze({ ...state, records });
  }

  const { id } = event;
  const record = state.records.get(id);
  switch (event.type) {
    case 'run': {
      if (record?.gen === event.gen && record.phase === 'sending') return state;
      const matching = record?.gen === event.gen && record.fingerprint === event.fingerprint ? record : undefined;
      const key = matching?.phase === 'unknown' ? matching.key : event.key;
      const prior = matching?.phase === 'refused' ? matching.outcome : matching?.phase === 'unknown' ? 'unknown' : null;
      return replaceRecord(state, id, { phase: 'sending', gen: event.gen, fingerprint: event.fingerprint, key, prior });
    }
    case 'dismiss':
      return record && record.phase !== 'sending' ? replaceRecord(state, id) : state;
    case 'settle': {
      if (record?.phase !== 'sending' || record.key !== event.key) return state;
      const { gen, key, fingerprint } = record;
      switch (event.outcome) {
        case 'ok': {
          const records = new Map(state.records);
          records.delete(id);
          const done = Object.freeze({ id, seq: (state.done?.seq ?? 0) + 1 });
          return Object.freeze({ records, epoch: state.epoch + 1, done });
        }
        case 'conflict':
        case 'forbidden':
        case 'not_found':
        case 'invalid':
          return replaceRecord(state, id, { phase: 'refused', gen, fingerprint, outcome: event.outcome });
        case 'unknown':
        case 'error':
          return replaceRecord(state, id, { phase: 'unknown', gen, fingerprint, key });
      }
    }
  }
}

type WriteAttemptRun<T> = {
  gen: string;
  isCurrent: () => boolean;
  fingerprint: string;
  send: (key: string) => Promise<ActionResponse<T>>;
  onOk: (answer: ActionResponse<T>) => void;
};

/** Provider-owned. Host callers use the generation and guard captured by the pressing render. */
export interface WriteAttemptStore {
  subscribe(listener: () => void): () => void;
  snapshot(kind: string): WriteAttemptsSnapshot;
  run<T>(kind: string, id: string, spec: WriteAttemptRun<T>): Promise<void>;
  dismiss(kind: string, id: string): void;
  confirm(kind: string): void;
}

export function createWriteAttempts(): WriteAttemptStore & { retainGeneration(gen: string): void } {
  const kinds = new Map<string, WriteAttemptsSnapshot>();
  const listeners = new Set<() => void>();
  const snapshot = (kind: string) => kinds.get(kind) ?? emptyWriteAttempts;
  const publish = () => { for (const listener of listeners) listener(); };
  function update(kind: string, event: WriteAttemptsEvent): boolean {
    const previous = snapshot(kind);
    const next = reduceWriteAttempts(previous, event);
    if (next === previous) return false;
    kinds.set(kind, next);
    return true;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot,
    async run(kind, id, { gen, isCurrent, fingerprint, send, onOk }) {
      if (!isCurrent()) return;
      const previous = snapshot(kind).records.get(id);
      if (previous?.gen === gen && previous.phase === 'sending') return;
      const key = previous?.gen === gen && previous.phase === 'unknown' && previous.fingerprint === fingerprint
        ? previous.key
        : randomUuidV4();
      if (!update(kind, { type: 'run', id, gen, key, fingerprint })) return;
      publish();

      // Only the send is caught here. A toast callback is not a transport outcome.
      const answer = await (async () => send(key))().catch(() => undefined);
      if (!isCurrent()) return;
      if (!update(kind, { type: 'settle', id, key, outcome: answer?.outcome ?? 'unknown' })) return;
      publish();
      if (answer?.outcome === 'ok') onOk(answer);
    },
    dismiss(kind, id) {
      if (update(kind, { type: 'dismiss', id })) publish();
    },
    confirm(kind) {
      if (update(kind, { type: 'confirm' })) publish();
    },
    retainGeneration(gen) {
      let changed = false;
      for (const kind of kinds.keys()) {
        if (update(kind, { type: 'generation', gen })) changed = true;
      }
      if (changed) publish();
    },
  };
}
