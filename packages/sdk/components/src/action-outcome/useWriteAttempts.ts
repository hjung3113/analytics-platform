import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ActionOutcome, ActionResponse } from '@ap/contracts';
import { useWriteAttemptContext } from '@ap/kernel/host';
import { useActionOutcome, type ActionOutcomeUndo } from './useActionOutcome';

type Refusal = Exclude<ActionOutcome, 'ok' | 'unknown' | 'error'>;

/** The row-facing state. The store keeps transport keys and fingerprints. */
export type WriteAttempt = Readonly<
  | { phase: 'sending'; prior: Refusal | 'unknown' | null }
  | { phase: 'unknown' }
  | { phase: 'refused'; outcome: Refusal }
>;

export interface WriteAttemptSpec<T> {
  fingerprint: string;
  /** Capture values that can outlive a screen, such as the adapter and the pressed row's id and version. */
  send: (idempotencyKey: string) => Promise<ActionResponse<T>>;
  success: string | ((data: T | null) => string);
  undo?: (answer: ActionResponse<T>) => ActionOutcomeUndo | undefined;
}

export interface WriteAttempts {
  /** A failure is visible only when the current row fingerprint is supplied and matches the attempt. */
  of(id: string, fingerprint?: string): WriteAttempt | undefined;
  /** Failure ids for the current generation. Use `of(id, fingerprint)` to check against the current row. */
  failed: readonly string[];
  epoch: number;
  done: Readonly<{ id: string; seq: number }> | null;
  /** Call from the press handler. An already sending id does not send again. */
  run<T>(id: string, spec: WriteAttemptSpec<T>): Promise<void>;
  dismiss(id: string): void;
}

export function useWriteAttempts(kind: string): WriteAttempts {
  const { store, gen, isCurrent, lent } = useWriteAttemptContext();
  const { report } = useActionOutcome();
  const getSnapshot = useCallback(() => store.snapshot(kind), [store, kind]);
  const { records, epoch, done } = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
  const of = useCallback<WriteAttempts['of']>((id, fingerprint) => {
    if (lent) return undefined;
    const record = records.get(id);
    if (!record || record.gen !== gen) return undefined;
    if (record.phase === 'sending') return { phase: record.phase, prior: record.prior };
    if (record.fingerprint !== fingerprint) return undefined;
    return record.phase === 'refused' ? { phase: record.phase, outcome: record.outcome } : { phase: record.phase };
  }, [records, gen, lent]);

  const failed = useMemo(() => {
    const ids: string[] = [];
    if (!lent) {
      for (const [id, record] of records) {
        if (record.gen === gen && record.phase !== 'sending') ids.push(id);
      }
    }
    return ids;
  }, [records, gen, lent]);

  const run = useCallback<WriteAttempts['run']>(async (id, { fingerprint, send, success, undo }) => {
    if (lent) return;
    await store.run(kind, id, {
      gen, isCurrent, fingerprint, send,
      onOk: answer => {
        const action = undo?.(answer);
        const wrappedUndo = action && {
          ...action,
          run: async () => {
            const result = await action.run();
            if (result.ok && isCurrent()) store.confirm(kind);
            return result;
          },
        };
        const feedback = { success, onError: () => {} };
        report({ ok: true, value: answer.data }, wrappedUndo ? { ...feedback, undo: wrappedUndo } : feedback);
      },
    });
  }, [store, gen, isCurrent, lent, kind, report]);

  const dismiss = useCallback((id: string) => {
    if (!lent && isCurrent()) store.dismiss(kind, id);
  }, [store, isCurrent, lent, kind]);

  return { of, failed, epoch, done, run, dismiss };
}
