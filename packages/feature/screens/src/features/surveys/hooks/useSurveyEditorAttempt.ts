import { useLayoutEffect, useRef, useState } from 'react';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { ApiError } from '../../../lib/api/types';

export function isSurveyWriteKeyConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'conflict.idempotency_key_reuse';
}

/** Lives inside one mounted editor. The request lock also guards against a second click before React renders. */
export function useSurveyEditorAttempt() {
  type Attempt = { body: string; key: string; pending: boolean };
  const active = useRef<Attempt | null>(null);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => () => { active.current = null; }, []);

  function discard() {
    active.current = null;
    setPending(false);
  }

  function start(body: object) {
    if (active.current?.pending) return;
    const identity = JSON.stringify(body);
    const attempt = {
      body: identity,
      key: active.current?.body === identity ? active.current.key : mintIdempotencyKey(),
      pending: true,
    };
    active.current = attempt;
    setPending(true);
    return {
      key: attempt.key,
      finish({ keepKey }: { keepKey: boolean }) {
        if (active.current !== attempt) return false;
        active.current = keepKey ? { ...attempt, pending: false } : null;
        setPending(false);
        return true;
      },
    };
  }

  return { pending, start, discard };
}
