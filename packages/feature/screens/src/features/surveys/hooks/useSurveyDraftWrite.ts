import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';

type WriteOutcome = 'success' | 'failure' | 'key-conflict';

type DraftWrite = {
  key: string;
  finish: (outcome: WriteOutcome) => boolean;
};

export type SurveyDraftWrite = {
  pending: boolean;
  start: (responseId: string, operation: string, body: object) => DraftWrite | undefined;
};

export function useSurveyDraftWrite() {
  type Attempt = { identity: string; key: string; pending: boolean };
  const active = useRef<Attempt | null>(null);
  const revision = useRef(0);
  const [pending, setPending] = useState(false);

  const edit = useCallback(() => { revision.current += 1; }, []);
  const discard = useCallback(() => {
    active.current = null;
    setPending(false);
  }, []);
  useLayoutEffect(() => () => { active.current = null; }, []);

  // The owner survives form unmounts, so both the retry key and the pending lock survive.
  const start = useCallback<SurveyDraftWrite['start']>((responseId, operation, body) => {
    if (active.current?.pending) return;
    const identity = JSON.stringify([responseId, operation, body]);
    const previous = active.current;
    const key = previous?.identity === identity ? previous.key : mintIdempotencyKey();
    const attempt = { identity, key, pending: true };
    const submittedRevision = revision.current;
    active.current = attempt;
    setPending(true);
    return {
      key,
      finish: (outcome) => {
        if (active.current !== attempt) return false;
        active.current = outcome === 'failure' ? { ...attempt, pending: false } : null;
        setPending(false);
        return revision.current === submittedRevision;
      },
    };
  }, []);

  return { pending, start, edit, discard };
}
