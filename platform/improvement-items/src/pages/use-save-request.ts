import { useRef, useState } from 'react';
import type { ActionResult } from '@ap/contracts';
import { isFocusUnclaimed } from '@ap/ui';

export type SaveRequestResult<R> = Pick<ActionResult<unknown>, 'outcome'> & {
  retry?: () => Promise<R>;
};

export type SentRequest<R> = {
  sent: string;
  resend: (() => Promise<R>) | null;
  unconfirmed: boolean;
};

export interface UseSaveRequestOptions<R extends SaveRequestResult<R>> {
  /** Serialized draft that would be sent now. When unlocked, a change drops any previous retry. */
  draftKey: string;
  /** Whether a save request is currently in flight. */
  pending: boolean;
  /** Default: `result.outcome === 'ok'`. */
  isSuccess?: (result: R) => boolean;
  onSuccess: (result: R) => void;
  /** Called when the outcome is unknown, a held resend answered error/forbidden, or the session changed in flight (`result === null`). */
  onUnknown: (result: R | null) => void;
  /** Called when the answer proves nothing was stored (invalid, conflict, not_found, or non-held error/forbidden). `canMoveFocus` is true only when focus stayed where it was at send time (or fell to `body`). */
  onRejected: (result: R, canMoveFocus: boolean) => void;
}

/**
 * Shared save-request lifecycle for `CreateDrawer` and `StatusMove` (#4784, #4889):
 * - A failure that proves nothing was stored keeps its retry only while the draft equals what was sent.
 * - An unknown outcome (or a session change in flight) locks the draft and only resends the same request with the same key;
 *   `error` or `forbidden` to that resend proves nothing, so the lock and key stay until confirmed or proven unsaved.
 */
export function useSaveRequest<R extends SaveRequestResult<R>>({
  draftKey,
  pending,
  isSuccess = result => result.outcome === 'ok',
  onSuccess,
  onUnknown,
  onRejected,
}: UseSaveRequestOptions<R>) {
  const [request, setRequest] = useState<SentRequest<R> | null>(null);
  const focusAtSend = useRef<Element | null>(null);
  const unconfirmed = request?.unconfirmed === true;
  const locked = pending || unconfirmed;

  // A refused request belongs to the draft it sent: once that draft is edited, the primary submit is the only way on.
  if (request && !locked && draftKey !== request.sent) setRequest(null);

  const shouldMoveFocus = () => {
    const active = document.activeElement;
    return isFocusUnclaimed() || active === focusAtSend.current;
  };

  function settle(result: R, sent: string, held: SentRequest<R> | null) {
    if (isSuccess(result)) {
      setRequest(null);
      onSuccess(result);
      return;
    }
    // Only an answer given after the server looked for the first request (invalid, conflict, not_found) proves that nothing was stored.
    // An error can come from anywhere, and permission is judged before that look.
    if (result.outcome === 'unknown' || (held && (result.outcome === 'error' || result.outcome === 'forbidden'))) {
      setRequest({ sent, resend: result.retry ?? held?.resend ?? null, unconfirmed: true });
      onUnknown(result);
      return;
    }
    setRequest(result.outcome !== 'conflict' && result.retry ? { sent, resend: result.retry, unconfirmed: false } : null);
    onRejected(result, shouldMoveFocus());
  }

  /** Rejected delivery: the session changed while the request was on its way. It is not cancelled, so it may be stored, and the Kernel never sends it again. */
  function expire(sent: string) {
    setRequest({ sent, resend: null, unconfirmed: true });
    onUnknown(null);
  }

  function send(run: () => Promise<R>, sent = draftKey) {
    focusAtSend.current = document.activeElement;
    setRequest(null);
    void run().then(result => settle(result, sent, null)).catch(() => expire(sent));
  }

  function retry() {
    if (!request?.resend) return;
    focusAtSend.current = document.activeElement;
    const { sent, resend, unconfirmed: held } = request;
    void resend().then(result => settle(result, sent, held ? request : null)).catch(() => expire(sent));
  }

  return {
    request,
    canRetry: Boolean(request?.resend),
    unconfirmed,
    locked,
    send,
    retry,
    clear: () => setRequest(null),
  };
}
