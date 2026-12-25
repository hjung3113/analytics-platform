import { createElement, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { Action, LifecycleApi, WriteResult } from './contracts';
import { useHostUnsavedGuard } from '../../lib/host/host-seam';
import { RoundWriteHold } from './roundHold';
import { writeFailure } from './presentation';
import { vfConflictCode } from './VfReviewConflict';
import type { VfBinding, VfChoice, VfDraft, VfFollowup, VfTarget } from './VfReview.types';

/** The HTTP adapter's `unknown` message for a 404 write reply: the target is gone or hidden (API doc §Human actions). */
const WRITE_TARGET_GONE = 'http_404';
/** Follow-up invalid codes that reflect changed server state and require an explicit re-read. */
const FOLLOWUP_REREAD_CODES = new Set([
  'projection_changed', 'no_applicable_decisions', 'followup_already_open',
  'proposal_pending', 'round_closed', 'illegal_transition', 'idempotency_key_reuse',
]);

export type VfSubmitted = { choice: VfChoice; reason: string; expectedVersion: number; binding: VfBinding };
/**
 * The last answered failure of an item's write, or (`outcome: 'unknown'`) the write whose result is not known yet. `refused`
 * is a same-key recheck of that unknown write that the server refused before looking up its receipt: it says nothing about
 * the original write, so the write stays unconfirmed with its recheck handle.
 */
export type VfItemWrite = { result: WriteResult; submitted: VfSubmitted; refused?: WriteResult };

/** After-save next-item scan and receipt state (F3, F5, C3, C5), scoped to one generation. */
export type VfPostSave =
  | { kind: 'scanning'; fromItemId: string; scanId: number; rescanTried: boolean }
  | { kind: 'moved'; itemId: string }
  | { kind: 'settled'; itemId: string; completionValid: boolean; rescanTried: boolean }
  | { kind: 'scan_failed'; itemId: string };

/** The item whose drawer displays the current after-save receipt or scan status. */
export function postSaveItemId(postSave: VfPostSave | null): string | null {
  if (!postSave) return null;
  return postSave.kind === 'scanning' ? postSave.fromItemId : postSave.itemId;
}

export type VfFollowupOperation =
  | { op: 'create'; kind: VfFollowup['kind'] }
  | { op: 'cancel'; followupId: string };

/** Last answered follow-up failure, or (`outcome: 'unknown'`) an unconfirmed follow-up write with its same-key recheck. */
export type VfFollowupWrite = { operation: VfFollowupOperation; result: WriteResult; refused?: WriteResult };

export type VfFollowupCreateInput =
  | { kind: 'apply'; verdictRevision: string; decisionSetDigest: string }
  | { kind: 'remerge'; verdictRevision: string };

type VfActions = { decide: Action; followupCreate: Action; followupCancel: Action };
type State = {
  key: string;
  drafts: ReadonlyMap<string, VfDraft>;
  writes: ReadonlyMap<string, VfItemWrite>;
  postSave: VfPostSave | null;
  /**
   * The latest pending count a list, detail or summary read answered since the last save, also while a scan runs, so a
   * scan's end is judged against answers that already arrived (review-final F1).
   */
  observed: number | null;
  scanSeq: number;
  followup: VfFollowupWrite | null;
  /** A confirmation found its projection changed before any write: the notice outlives the re-read it starts. */
  followupNotice: VfFollowup['kind'] | null;
  reads: number;
};

const fresh = (key: string): State => ({
  key, drafts: new Map(), writes: new Map(), postSave: null, observed: null, scanSeq: 0, followup: null, followupNotice: null, reads: 0,
});

/** A write reply that says the target itself is gone or hidden: the same withdrawal as a refused or `ok/null` read. */
function targetGone(result: WriteResult): boolean {
  return result.outcome === 'not_found' || (result.outcome === 'unknown' && result.message === WRITE_TARGET_GONE);
}

function useForwardingAction(action: Action): Action {
  const latest = useRef(action.run);
  useLayoutEffect(() => { latest.current = action.run; });
  const run = useCallback((...args: Parameters<Action['run']>) => latest.current(...args), []);
  return { pending: action.pending, run };
}

/**
 * The generation's Kernel action slot for all three VF writes (`itemDecide`, `vfFollowupCreate`, `vfFollowupCancel`).
 * Keyed by the generation, so a new generation mounts fresh slots with their own `pending`; unmounting the old one makes
 * the Kernel reject late deliveries from the ended generation (the server write may still finish).
 */
function VfActionSlot({ api, onActions }: { api: LifecycleApi; onActions(actions: VfActions): void }) {
  const decide = useForwardingAction(api.useAction('itemDecide'));
  const followupCreate = useForwardingAction(api.useAction('vfFollowupCreate'));
  const followupCancel = useForwardingAction(api.useAction('vfFollowupCancel'));
  const { pending: decidePending, run: decideRun } = decide;
  const { pending: createPending, run: createRun } = followupCreate;
  const { pending: cancelPending, run: cancelRun } = followupCancel;
  useLayoutEffect(() => {
    onActions({
      decide: { pending: decidePending, run: decideRun },
      followupCreate: { pending: createPending, run: createRun },
      followupCancel: { pending: cancelPending, run: cancelRun },
    });
  }, [decidePending, decideRun, createPending, createRun, cancelPending, cancelRun, onActions]);
  return null;
}

function withEntry<T>(map: ReadonlyMap<string, T>, itemId: string, value: T | null): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value) next.set(itemId, value);
  else next.delete(itemId);
  return next;
}

export type VfWriteControllerOptions = {
  api: LifecycleApi; target: VfTarget; sessionGeneration: string; workspaceId: string; epoch: number; onWithdraw(reason: 'hidden'): void;
  /**
   * What a saved decision leads to. `scan` (default): the Round panel's next-item scan. `settle`: the receipt only, for a host
   * without the scanner (a queue drawer, #3809), so the state never waits for a scan that nothing runs.
   */
  afterSave?: 'scan' | 'settle';
};

/**
 * The one owner of a VF target's drafts, item writes, after-save scan state and follow-up writes (ADR-0181, K6, D1),
 * living in the Round workbench like the Gate write owner. One generation = session, Workspace, Round, request, attempt
 * and access epoch; every read withdrawal bumps the access epoch in the transition that hides VF. A new generation starts
 * empty, and an answer sent in an earlier one is dropped, so it can never recreate a draft, conflict, receipt or write state.
 * Leaving the Round unmounts this owner, which ends its state by construction. Tab switches, the rule drawer and drawer
 * close/reopen keep the generation. A queue drawer (#3809) mounts it with `afterSave: 'settle'` for the held item's
 * generation. Selecting a different item or leaving the page unmounts that owner. A saved decision shows its receipt
 * without the next-item scan.
 */
export function useVfWriteController({ api, target, sessionGeneration, workspaceId, epoch, onWithdraw, afterSave = 'scan' }: VfWriteControllerOptions) {
  const roundWrites = useContext(RoundWriteHold);
  const key = JSON.stringify([sessionGeneration, workspaceId, target.roundId, target.requestId, target.attemptId, epoch]);
  const [slot, setSlot] = useState<{ key: string; actions: VfActions } | null>(null);
  const reportActions = useCallback((reported: VfActions) => setSlot({ key, actions: reported }), [key]);
  const actions = slot?.key === key ? slot.actions : null;
  const pending = actions?.decide.pending ?? false;
  const followupPending = (actions?.followupCreate.pending ?? false) || (actions?.followupCancel.pending ?? false);
  const [stored, setState] = useState<State>(() => fresh(key));
  if (stored.key !== key) setState(fresh(key));
  const state = stored.key === key ? stored : fresh(key);
  const unsent = [...state.drafts.values()].some(draft => draft.reason.trim() !== '');
  useHostUnsavedGuard(unsent);
  const live = useRef({ key, onWithdraw, state, pending });
  useLayoutEffect(() => { live.current = { key, onWithdraw, state, pending }; });
  /** Applies a change only while `forKey` is still the live generation. */
  const update = useCallback((forKey: string, change: (old: State) => State) => setState(old => old.key === forKey ? change(old) : old), []);

  function settle(forKey: string, itemId: string, submitted: VfSubmitted, result: WriteResult, recheckOf?: VfItemWrite) {
    if (live.current.key !== forKey) return;
    if (targetGone(result)) { live.current.onWithdraw('hidden'); return; }
    if (recheckOf && result.outcome === 'forbidden') {
      // The recheck itself was refused; whether the original write landed is still unknown. Keep it and its same-key recheck
      // (no new key may be sent), drop the draft as for any refusal (F1) and re-read the right.
      update(forKey, old => ({ ...old, drafts: withEntry(old.drafts, itemId, null), writes: withEntry(old.writes, itemId, { ...recheckOf, refused: result }), reads: old.reads + 1 }));
      return;
    }
    if (result.outcome === 'unknown') { update(forKey, old => ({ ...old, writes: withEntry(old.writes, itemId, { result, submitted }) })); return; }
    if (result.outcome === 'ok') {
      update(forKey, old => {
        const saved = { ...old, drafts: withEntry(old.drafts, itemId, null), writes: withEntry(old.writes, itemId, null), observed: null, reads: old.reads + 1 };
        if (afterSave === 'settle') return { ...saved, postSave: { kind: 'settled', itemId, completionValid: false, rescanTried: false } };
        const scanId = old.scanSeq + 1;
        return { ...saved, scanSeq: scanId, postSave: { kind: 'scanning', fromItemId: itemId, scanId, rescanTried: false } };
      });
      return;
    }
    const conflict = vfConflictCode(result);
    if (conflict) {
      update(forKey, old => {
        const existing = old.drafts.get(itemId);
        const draft: VfDraft = {
          choice: existing?.choice || submitted.choice,
          reason: existing?.reason ?? submitted.reason,
          baseVersion: existing?.baseVersion ?? submitted.expectedVersion,
          baseBinding: existing?.baseBinding ?? submitted.binding,
          conflict,
        };
        return { ...old, drafts: withEntry(old.drafts, itemId, draft), writes: withEntry(old.writes, itemId, null), reads: old.reads + 1 };
      });
      return;
    }
    const forbidden = result.outcome === 'forbidden';
    const reread = forbidden || (result.outcome === 'invalid' && result.fieldErrors[0]?.code === 'round_closed');
    update(forKey, old => ({
      ...old,
      drafts: forbidden ? withEntry(old.drafts, itemId, null) : old.drafts,
      writes: withEntry(old.writes, itemId, { result, submitted }),
      reads: reread ? old.reads + 1 : old.reads,
    }));
  }

  async function send(forKey: string, itemId: string, submitted: VfSubmitted, start: () => Promise<WriteResult>, recheckOf?: VfItemWrite) {
    if (live.current.key !== forKey || !roundWrites.canDispatch()) return;
    try {
      settle(forKey, itemId, submitted, await start(), recheckOf);
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settle(forKey, itemId, submitted, failure, recheckOf);
    }
  }

  function settleFollowup(forKey: string, operation: VfFollowupOperation, result: WriteResult, recheckOf?: VfFollowupWrite) {
    if (live.current.key !== forKey) return;
    if (targetGone(result)) { live.current.onWithdraw('hidden'); return; }
    if (recheckOf && result.outcome === 'forbidden') {
      update(forKey, old => ({ ...old, followup: { ...recheckOf, refused: result }, reads: old.reads + 1 }));
      return;
    }
    if (result.outcome === 'unknown') {
      update(forKey, old => ({ ...old, followup: { operation, result } }));
      return;
    }
    if (result.outcome === 'ok') {
      update(forKey, old => ({ ...old, followup: null, reads: old.reads + 1 }));
      return;
    }
    const code = result.fieldErrors[0]?.code;
    const reread = result.outcome === 'forbidden'
      || result.outcome === 'conflict'
      || (result.outcome === 'invalid' && code !== undefined && FOLLOWUP_REREAD_CODES.has(code))
      || (result.outcome === 'error' && result.message === 'idempotency_key_reuse');
    update(forKey, old => ({
      ...old,
      followup: { operation, result },
      reads: reread ? old.reads + 1 : old.reads,
    }));
  }

  async function sendFollowup(forKey: string, operation: VfFollowupOperation, start: () => Promise<WriteResult>, recheckOf?: VfFollowupWrite) {
    if (!roundWrites.canDispatch()) return;
    try {
      settleFollowup(forKey, operation, await start(), recheckOf);
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settleFollowup(forKey, operation, failure, recheckOf);
    }
  }

  const unconfirmed = (itemId: string) => state.writes.get(itemId)?.result.outcome === 'unknown';
  const followupUnconfirmed = state.followup?.result.outcome === 'unknown';
  const followupLocked = followupPending || followupUnconfirmed;

  const confirmChanged = useCallback((kind: VfFollowup['kind']) => {
    update(key, old => ({ ...old, followupNotice: kind, reads: old.reads + 1 }));
  }, [key, update]);

  const deleteDraft = useCallback((itemId: string) => {
    update(key, old => old.drafts.has(itemId) ? { ...old, drafts: withEntry(old.drafts, itemId, null) } : old);
  }, [key, update]);

  const observeRead = useCallback((pendingCount: number, inTab: boolean) => {
    update(key, prior => {
      // Every answer is kept, also while a scan runs; a scan's end is judged against it (F1).
      const old = !prior.postSave || prior.observed === pendingCount ? prior : { ...prior, observed: pendingCount };
      if (pendingCount <= 0 || old.postSave?.kind !== 'settled') return old;
      if (inTab && !old.postSave.rescanTried && afterSave === 'scan') {
        const scanId = old.scanSeq + 1;
        return { ...old, scanSeq: scanId, postSave: { kind: 'scanning', fromItemId: old.postSave.itemId, scanId, rescanTried: true } };
      }
      if (!old.postSave.completionValid) return old;
      return { ...old, postSave: { ...old.postSave, completionValid: false } };
    });
  }, [key, update, afterSave]);

  const scanFound = useCallback((scanId: number, nextItemId: string) => {
    update(key, old => old.postSave?.kind === 'scanning' && old.postSave.scanId === scanId
      ? { ...old, postSave: { kind: 'moved', itemId: nextItemId } }
      : old);
  }, [key, update]);

  const scanEmpty = useCallback((scanId: number, pendingCount: number) => {
    update(key, old => {
      if (old.postSave?.kind !== 'scanning' || old.postSave.scanId !== scanId) return old;
      const { fromItemId, rescanTried } = old.postSave;
      // A 0-pending scan answer that contradicts a pending count already answered after the save is not the end: scan once
      // more; if the rescan still finds nothing, keep the receipt with the scan-only retry.
      if (pendingCount === 0 && old.observed !== null && old.observed > 0) {
        if (rescanTried) return { ...old, postSave: { kind: 'scan_failed', itemId: fromItemId } };
        const next = old.scanSeq + 1;
        return { ...old, scanSeq: next, postSave: { kind: 'scanning', fromItemId, scanId: next, rescanTried: true } };
      }
      return { ...old, postSave: { kind: 'settled', itemId: fromItemId, completionValid: pendingCount === 0, rescanTried } };
    });
  }, [key, update]);

  const scanFailed = useCallback((scanId: number) => {
    update(key, old => old.postSave?.kind === 'scanning' && old.postSave.scanId === scanId
      ? { ...old, postSave: { kind: 'scan_failed', itemId: old.postSave.fromItemId } }
      : old);
  }, [key, update]);

  const retryScan = useCallback(() => {
    update(key, old => {
      if (old.postSave?.kind !== 'scan_failed') return old;
      // The pending count that made the scan fail may be stale (another reviewer decided the item): drop it and re-read
      // the list and detail, so this scan is judged against fresh answers (recheck R2).
      const scanId = old.scanSeq + 1;
      return {
        ...old, scanSeq: scanId, observed: null, reads: old.reads + 1,
        postSave: { kind: 'scanning', fromItemId: old.postSave.itemId, scanId, rescanTried: false },
      };
    });
  }, [key, update]);

  return {
    /** This generation's action slots; the owner's host renders it outside any tab or drawer, so both can close freely. */
    slot: createElement(VfActionSlot, { key, api, onActions: reportActions }),
    pending,
    /** An item holds a typed reason that no saved decision took. */
    unsent,
    /** The last sent decision was saved, and no write failed or stayed unconfirmed after it. */
    saved: state.postSave !== null && state.writes.size === 0,
    reads: state.reads,
    postSave: state.postSave,
    followup: state.followup,
    followupPending,
    followupUnconfirmed,
    followupLocked,
    draft: (itemId: string): VfDraft | undefined => state.drafts.get(itemId),
    setDraft(itemId: string, draft: VfDraft) { update(key, old => ({ ...old, drafts: withEntry(old.drafts, itemId, draft) })); },
    deleteDraft,
    write: (itemId: string): VfItemWrite | null => state.writes.get(itemId) ?? null,
    unconfirmed,
    observeRead,
    scanFound,
    scanEmpty,
    scanFailed,
    retryScan,
    /** Sends a new decision unless a write is in flight or this item's last write is unconfirmed. */
    submit(itemId: string, choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) {
      if (!actions || pending || unconfirmed(itemId)) return;
      const submitted: VfSubmitted = { choice, reason, expectedVersion: options.expectedVersion, binding: options.binding };
      update(key, old => ({ ...old, writes: withEntry(old.writes, itemId, null) }));
      const { binding } = options;
      const payload = {
        requestId: target.requestId, itemId,
        verdictRevision: binding.verdictRevision, snapshotDigest: binding.snapshotDigest, claimDigest: binding.claimDigest,
        membershipDigest: binding.membershipDigest, evidenceDigest: binding.evidenceDigest, ruleDigest: binding.ruleDigest,
        expectedVersion: options.expectedVersion, choice, reason: reason.trim(),
      };
      const { run } = actions.decide;
      void send(key, itemId, submitted, () => run(payload));
    },
    /** Re-sends the item's failed or unconfirmed request: same idempotency key, same body. */
    retry(itemId: string, withProof: (dispatch: () => void) => void) {
      const write = state.writes.get(itemId);
      const resend = write?.result.retry;
      if (!write || !resend || live.current.pending || live.current.state.writes.get(itemId) !== write) return;
      withProof(() => {
        void send(key, itemId, write.submitted, resend, write.result.outcome === 'unknown' ? write : undefined);
      });
    },
    /** Creates a follow-up request (`apply` with `decisionSetDigest`, or `remerge` without it). */
    createFollowup(input: VfFollowupCreateInput) {
      if (!actions || followupLocked) return;
      update(key, old => old.followup || old.followupNotice ? { ...old, followup: null, followupNotice: null } : old);
      const payload = input.kind === 'apply'
        ? { requestId: target.requestId, kind: 'apply', verdictRevision: input.verdictRevision, decisionSetDigest: input.decisionSetDigest }
        : { requestId: target.requestId, kind: 'remerge', verdictRevision: input.verdictRevision };
      const { run } = actions.followupCreate;
      void sendFollowup(key, { op: 'create', kind: input.kind }, () => run(payload));
    },
    /** Cancels an open follow-up request with a trimmed one-line reason. */
    cancelFollowup(followupId: string, reason: string) {
      if (!actions || followupLocked) return;
      update(key, old => old.followup || old.followupNotice ? { ...old, followup: null, followupNotice: null } : old);
      const { run } = actions.followupCancel;
      void sendFollowup(key, { op: 'cancel', followupId }, () => run({ followupId, reason: reason.trim() }));
    },
    /** Re-sends the failed or unconfirmed follow-up request: same idempotency key, same body. */
    retryFollowup() {
      const current = state.followup;
      const resend = current?.result.retry;
      if (!current || !resend || followupPending) return;
      void sendFollowup(key, current.operation, resend, current.result.outcome === 'unknown' ? current : undefined);
    },
    /** Clears an answered follow-up notice when starting a fresh confirmation (never drops an unconfirmed write). */
    clearFollowup() {
      update(key, old => {
        const followup = old.followup && old.followup.result.outcome !== 'unknown' ? null : old.followup;
        return followup === old.followup && !old.followupNotice ? old : { ...old, followup, followupNotice: null };
      });
    },
    followupNotice: state.followupNotice,
    /** A confirmation saw another projection before sending: show the change notice and re-read this generation (F2). */
    confirmChanged,
    /** The reviewer opened a row: answered failures end; unconfirmed writes stay; `postSave` stays on the same item (C5). */
    dismiss(nextItemId?: string) {
      update(key, old => {
        const writes = new Map([...old.writes].filter(([, write]) => write.result.outcome === 'unknown'));
        const keepPostSave = nextItemId !== undefined && postSaveItemId(old.postSave) === nextItemId;
        const postSave = keepPostSave ? old.postSave : null;
        return writes.size === old.writes.size && postSave === old.postSave ? old : { ...old, writes, postSave };
      });
    },
  };
}

export type VfWriteController = ReturnType<typeof useVfWriteController>;
