import { useEffect } from 'react';
import type { DraftSendRevision } from '../../../cross-system/progress-notes/useDraftSendRevision';

/**
 * Tells ComposerSection that this surface must stay shown (#4988): a failed file, or a send of the current draft
 * generation that is still open or whose outcome is not known.
 */
export function useComposerHold(
  draftRevision: Pick<DraftSendRevision, 'hasSentInGeneration' | 'hasUnresolvedSend'>,
  sending: boolean,
  failedAttachments: number,
  /** Must be stable (a state setter). */
  onHeldChange: ((held: boolean) => void) | undefined,
): void {
  const held =
    failedAttachments > 0 ||
    (sending && draftRevision.hasSentInGeneration) ||
    draftRevision.hasUnresolvedSend;
  useEffect(() => {
    onHeldChange?.(held);
  }, [held, onHeldChange]);
}
