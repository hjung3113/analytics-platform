import { useLayoutEffect, useRef, useState } from 'react';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { ApiError } from '../../../lib/api/types';
import type { HoldSurveyWritePresentation } from './useSurveyWritePresentation';

export function isSurveyWriteKeyConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'conflict.idempotency_key_reuse';
}

/** Lives inside one mounted editor. The request lock also guards against a second click before React renders. */
export function useSurveyEditorAttempt(holdPresentation?: HoldSurveyWritePresentation) {
  type Attempt = { body: string; key: string; pending: boolean; release?: (() => void) | undefined };
  const active = useRef<Attempt | null>(null);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => () => {
    const attempt = active.current;
    active.current = null;
    attempt?.release?.();
  }, []);

  function discard() {
    const attempt = active.current;
    active.current = null;
    attempt?.release?.();
    setPending(false);
  }

  function start(body: object) {
    if (active.current?.pending) return;
    const identity = JSON.stringify(body);
    const attempt = {
      body: identity,
      key: active.current?.body === identity ? active.current.key : mintIdempotencyKey(),
      pending: true,
      release: holdPresentation?.(),
    };
    active.current = attempt;
    setPending(true);
    return {
      key: attempt.key,
      finish(keepKey: boolean, complete: () => void) {
        if (active.current !== attempt) return;
        active.current = keepKey ? { body: identity, key: attempt.key, pending: false } : null;
        try {
          complete();
        } finally {
          setPending(false);
          attempt.release?.();
        }
      },
    };
  }

  return { pending, start, discard };
}
