import { useLayoutEffect, useMemo, useRef } from 'react';
import { assertSubject, type NextStepDecision, type SubjectHandle } from './readAdmission';

/** A captured callback consults the committed proof, and loses its authority when its owner retires. */
export function useSubject<T>(subject: SubjectHandle<T>) {
  assertSubject(subject);
  const { key, isLost } = subject;
  const owner = useMemo(() => ({ key, isLost }), [key, isLost]);
  const committed = useRef<{ owner: typeof owner; subject: SubjectHandle<T> } | null>(null);
  useLayoutEffect(() => {
    committed.current = { owner, subject };
    return () => { committed.current = null; };
  }, [owner, subject]);
  const send = useMemo(() => (dispatch?: (value: T) => void): NextStepDecision => {
    const live = committed.current;
    if (live?.owner !== owner || live.subject.isLost) return 'discard';
    if (live.subject.value === null) return 'wait';
    dispatch?.(live.subject.value);
    return 'send';
  }, [owner]);
  const retry = useMemo(() => () => {
    const live = committed.current;
    if (live?.owner === owner) live.subject.retry();
  }, [owner]);
  const canSend = useMemo(() => () => send() === 'send', [send]);
  return { subject, send, retry, canSend };
}
