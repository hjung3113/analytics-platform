import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { DirtyConfirmation, FORM_SURFACE_MESSAGES } from '@ap/ui';
import { useHostText } from '../../lib/host/host-text';
import type { RoundDetail, RoundWorkspace, ScreenProps } from './contracts';
import type { GateController } from './GatePanel';
import { decisiveReference, defaultAttempt, matchesRoundRequest, type useRoundExecution } from './RoundExecution';
import type { VfTarget } from './VfReview.types';
import type { VfWriteController } from './VfWriteController';

type AddressPatch = Parameters<NonNullable<ScreenProps['setState']>>[0];
/** Runs `proceed`, first asking when the address after `patch` drops text typed in the Round. */
export type LeaveRound = (patch: AddressPatch, proceed: () => void) => void;

type RoundLeaveProps = Pick<ScreenProps, 'state' | 'setState'> & {
  round: RoundDetail;
  workspace: { mode: string | undefined; round: Pick<RoundWorkspace['rounds'][number], 'vfSnapshot'> } | undefined;
  execution: Pick<ReturnType<typeof useRoundExecution>, 'latest' | 'request' | 'requestId'>;
  vf: { target: VfTarget; writes: Pick<VfWriteController, 'unsent' | 'saved'> };
  linkedGate: Pick<GateController, 'unsent' | 'draft'> | undefined;
  leaveRef: RefObject<LeaveRound | null>;
};

/**
 * Asks before a move inside the Round drops the reason of a Gate opened from a result or of a VF decision. Both belong to one
 * request and attempt (README §13.1), which the Round guard of the page does not watch. That guard asks for another Round.
 */
export function RoundLeave({ state, setState, round, workspace, execution, vf, linkedGate, leaveRef }: RoundLeaveProps) {
  const { tx } = useHostText();
  const [leaving, setLeaving] = useState<{ patch: AddressPatch; proceed: () => void } | null>(null);

  function dropsVfText(patch: AddressPatch): boolean {
    if (!vf.writes.unsent) return false;
    let mode = workspace ? workspace.mode : 'review';
    // As the page does for an inferred stage: a view opened from the Gate stage lands in the review stage.
    if (workspace && Object.hasOwn(patch, 'stage')) mode = patch.stage;
    else if (mode === 'gate' && Object.hasOwn(patch, 'view')) mode = 'review';
    // Only the review chooses the decisions' request and attempt; elsewhere they stay as they were.
    if (mode !== 'review') return false;
    const next = { ...state, ...patch };
    const snapshot = workspace?.round.vfSnapshot;
    const reference = decisiveReference(round);
    const requestId = next.request || snapshot?.requestId || reference?.requestId || execution.latest.data?.rows[0]?.id;
    if (requestId !== vf.target.requestId) return true;
    const chosen = next.attempt || (requestId === snapshot?.requestId ? snapshot.attemptId : '');
    if (chosen) return chosen !== vf.target.attemptId;
    const detail = execution.request.data;
    // An unread request has no known default attempt, so ask rather than drop the text.
    return !matchesRoundRequest(detail, round, requestId) || defaultAttempt(detail.attempts, reference)?.id !== vf.target.attemptId;
  }
  function dropsText(patch: AddressPatch): boolean {
    if (!setState || Object.hasOwn(patch, 'round') && patch.round !== state?.round) return false;
    const next = { ...state, ...patch };
    return linkedGate?.unsent === true && (next.request !== state?.request || next.attempt !== state?.attempt) || dropsVfText(patch);
  }

  useLayoutEffect(() => {
    leaveRef.current = (patch, proceed) => {
      if (dropsText(patch)) setLeaving({ patch, proceed });
      else proceed();
    };
    return () => { leaveRef.current = null; };
  });
  const asking = leaving !== null && dropsText(leaving.patch);
  const saved = vf.writes.saved || linkedGate?.draft.result?.outcome === 'ok';
  // A send answered during the question ends it: the saved text lets the move go on, and a refusal stays in sight.
  useEffect(() => {
    if (!leaving || asking) return;
    setLeaving(null);
    if (saved) leaving.proceed();
  }, [leaving, asking, saved]);

  return <DirtyConfirmation open={asking} title={tx(FORM_SURFACE_MESSAGES.title)} message={tx(FORM_SURFACE_MESSAGES.consequence)}
    confirmLabel={tx(FORM_SURFACE_MESSAGES.discard)} cancelLabel={tx(FORM_SURFACE_MESSAGES.keep)}
    onCancel={() => setLeaving(null)} onConfirm={() => { setLeaving(null); leaving?.proceed(); }} />;
}
