// Shared draft-send revision tracker for rich-text composers (#4801, C5).
// Ensures a late send success only clears the draft it actually sent and never
// wipes text, files, or status changes made while the send was in flight or
// after a discard.
import { useCallback, useLayoutEffect, useRef } from 'react';

export interface DraftSendRevision {
  /** Call on any edit to the draft (body, attachments, status, or discard). */
  markChanged: () => void;
  /** Call right before starting a send mutation. */
  markSending: () => void;
  /** True only when nothing has changed since the last `markSending()`. */
  isSentCurrent: () => boolean;
}

export function useDraftSendRevision(scopeKey?: string | number): DraftSendRevision {
  const revisionRef = useRef(0);
  const sentRevisionRef = useRef<number | null>(null);
  const lastScopeKeyRef = useRef(scopeKey);

  useLayoutEffect(() => {
    if (lastScopeKeyRef.current !== scopeKey) {
      lastScopeKeyRef.current = scopeKey;
      revisionRef.current += 1;
    }
  }, [scopeKey]);

  const markChanged = useCallback(() => {
    revisionRef.current += 1;
  }, []);

  const markSending = useCallback(() => {
    sentRevisionRef.current = revisionRef.current;
  }, []);

  const isSentCurrent = useCallback(
    () => sentRevisionRef.current !== null && sentRevisionRef.current === revisionRef.current,
    [],
  );

  return { markChanged, markSending, isSentCurrent };
}
