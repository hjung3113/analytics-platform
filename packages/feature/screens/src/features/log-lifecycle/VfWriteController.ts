import { useLayoutEffect, useRef, useState } from 'react';
import type { LifecycleApi, WriteResult } from './contracts';
import { writeFailure } from './presentation';
import { deleteVfDraft, getVfDraft, setVfDraft, vfConflictCode } from './VfReviewDrafts';
import type { VfBinding, VfChoice, VfDraftScope, VfReview, VfTarget } from './VfReview.types';

/** The HTTP adapter's `unknown` message for a 404 write reply: the target is gone or hidden (API doc §Human actions). */
const WRITE_TARGET_GONE = 'http_404';
/** A newer read contradicting a scan that found nothing pending starts at most this many fresh scans per save. */
const VF_AUTO_RESCANS = 1;

export type VfSubmitted = { choice: VfChoice; reason: string; expectedVersion: number; binding: VfBinding };
/** The last answered failure of an item's write, or (`outcome: 'unknown'`) the write whose result is not known yet. */
export type VfItemWrite = { result: WriteResult; submitted: VfSubmitted };
export type VfScan = { run: number; cursor: string | null; firstPending: string | null; restarted: boolean };
/**
 * What follows a saved decision, until the reviewer moves on: the next-item scan running, failed (scan-only retry),
 * opened the next item, or found none (`scanPending` is that scan's own `counts.pending`).
 */
export type VfPostSave =
  | { phase: 'scanning'; fromItemId: string; scan: VfScan; rescans: number }
  | { phase: 'failed'; fromItemId: string; rescans: number }
  | { phase: 'next'; fromItemId: string; nextItemId: string }
  | { phase: 'exhausted'; fromItemId: string; scanPending: number; scanSeq: number; rescans: number };
/** The latest protected VF response any reader of this target answered. */
export type VfObserved = { attemptId: string; pending: number; canRequestFollowup: boolean };

type State = { key: string; writes: ReadonlyMap<string, VfItemWrite>; postSave: VfPostSave | null; observed: VfObserved | null; reads: number };
const fresh = (key: string): State => ({ key, writes: new Map(), postSave: null, observed: null, reads: 0 });

/** A write reply that says the target itself is gone or hidden: the same withdrawal as a refused or `ok/null` read. */
function targetGone(result: WriteResult): boolean {
  return result.outcome === 'not_found' || (result.outcome === 'unknown' && result.message === WRITE_TARGET_GONE);
}

function withWrite(state: State, itemId: string, write: VfItemWrite | null): State {
  const writes = new Map(state.writes);
  if (write) writes.set(itemId, write);
  else writes.delete(itemId);
  return { ...state, writes };
}

/**
 * The one owner of a VF target's writes (ADR-0181 decision 4), living as long as the Round screen like the Gate write
 * owner. It holds the Kernel `itemDecide` hook, so a write's result and its same-request `retry()` survive tab switches and
 * drawer closes; per-item answered failures and unconfirmed writes; and the post-save receipt and next-item scan state.
 * A new key (session, Workspace, Round, request, attempt or access epoch) releases all of it; an answer of a released
 * key is dropped. Reads stay with their per-instance readers, which report answers through `observe`.
 */
export function useVfWriteController({ api, target, draftScope, epoch, onWithdraw }: {
  api: LifecycleApi; target: VfTarget; draftScope: VfDraftScope; epoch: number; onWithdraw(reason: 'hidden'): void;
}) {
  const action = api.useAction('itemDecide');
  const key = JSON.stringify([draftScope.sessionGeneration, draftScope.workspaceId, target.roundId, target.requestId, target.attemptId, epoch]);
  const [stored, setState] = useState<State>(() => fresh(key));
  if (stored.key !== key) setState(fresh(key));
  const state = stored.key === key ? stored : fresh(key);
  const live = useRef({ key, draftScope, onWithdraw });
  useLayoutEffect(() => { live.current = { key, draftScope, onWithdraw }; });
  const seq = useRef(0);
  const runs = useRef(0);
  const update = (forKey: string, change: (old: State) => State) => setState(old => old.key === forKey ? change(old) : old);
  const scanning = (fromItemId: string, rescans: number): VfPostSave => ({
    phase: 'scanning', fromItemId, rescans, scan: { run: ++runs.current, cursor: null, firstPending: null, restarted: false },
  });

  function settle(forKey: string, scope: VfDraftScope, itemId: string, submitted: VfSubmitted, result: WriteResult) {
    if (live.current.key !== forKey) return;
    if (targetGone(result)) { live.current.onWithdraw('hidden'); return; }
    if (result.outcome === 'unknown') { update(forKey, old => withWrite(old, itemId, { result, submitted })); return; }
    if (result.outcome === 'ok') {
      deleteVfDraft(scope, itemId);
      update(forKey, old => ({ ...withWrite(old, itemId, null), postSave: scanning(itemId, 0) }));
      return;
    }
    const conflict = vfConflictCode(result);
    if (conflict) {
      const existing = getVfDraft(scope, itemId);
      setVfDraft(scope, itemId, {
        choice: existing?.choice || submitted.choice,
        reason: existing?.reason ?? submitted.reason,
        baseVersion: existing?.baseVersion ?? submitted.expectedVersion,
        baseBinding: existing?.baseBinding ?? submitted.binding,
        conflict,
      });
      update(forKey, old => ({ ...withWrite(old, itemId, null), reads: old.reads + 1 }));
      return;
    }
    if (result.outcome === 'forbidden') deleteVfDraft(scope, itemId);
    const reread = result.outcome === 'forbidden' || (result.outcome === 'invalid' && result.fieldErrors[0]?.code === 'round_closed');
    update(forKey, old => ({ ...withWrite(old, itemId, { result, submitted }), reads: reread ? old.reads + 1 : old.reads }));
  }

  async function send(forKey: string, scope: VfDraftScope, itemId: string, submitted: VfSubmitted, start: () => Promise<WriteResult>) {
    try {
      settle(forKey, scope, itemId, submitted, await start());
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settle(forKey, scope, itemId, submitted, failure);
    }
  }

  const unconfirmed = (itemId: string) => state.writes.get(itemId)?.result.outcome === 'unknown';

  return {
    pending: action.pending,
    reads: state.reads,
    postSave: state.postSave,
    observed: state.observed,
    write: (itemId: string): VfItemWrite | null => state.writes.get(itemId) ?? null,
    unconfirmed,
    /** Sends a new decision unless a write is in flight or this item's last write is unconfirmed. */
    submit(itemId: string, choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) {
      if (action.pending || unconfirmed(itemId)) return;
      const submitted: VfSubmitted = { choice, reason, expectedVersion: options.expectedVersion, binding: options.binding };
      update(key, old => ({ ...withWrite(old, itemId, null), postSave: null }));
      const { binding } = options;
      const payload = {
        requestId: target.requestId, itemId,
        verdictRevision: binding.verdictRevision, snapshotDigest: binding.snapshotDigest, claimDigest: binding.claimDigest,
        membershipDigest: binding.membershipDigest, evidenceDigest: binding.evidenceDigest, ruleDigest: binding.ruleDigest,
        expectedVersion: options.expectedVersion, choice, reason: reason.trim(),
      };
      void send(key, draftScope, itemId, submitted, () => action.run(payload));
    },
    /** Re-sends the item's failed or unconfirmed request: same idempotency key, same body. */
    retry(itemId: string) {
      const write = state.writes.get(itemId);
      const resend = write?.result.retry;
      if (!write || !resend) return;
      void send(key, draftScope, itemId, write.submitted, resend);
    },
    /** The reviewer moved on (opened another item): answered failures and the post-save state end; unconfirmed writes stay. */
    dismiss() {
      update(key, old => {
        const writes = new Map([...old.writes].filter(([, write]) => write.result.outcome === 'unknown'));
        return writes.size === old.writes.size && !old.postSave ? old : { ...old, writes, postSave: null };
      });
    },
    /**
     * Every reader reports each protected answer once (its `attemptId` is the reader's own target); the latest one decides
     * completion (`counts.pending`). Readers call it from layout effects, before this owner's render-time key is current
     * in their closures, so it applies to whatever state is live: a released target's readers are already unmounted.
     */
    observe(attemptId: string, data: VfReview) {
      const at = ++seq.current;
      const next: VfObserved = { attemptId, pending: data.counts.pending, canRequestFollowup: data.canRequestFollowup === true };
      setState(old => {
        const post = old.postSave;
        const contradicts = post?.phase === 'exhausted' && post.scanPending === 0 && next.pending > 0 && at > post.scanSeq && post.rescans < VF_AUTO_RESCANS;
        const same = old.observed?.attemptId === next.attemptId && old.observed.pending === next.pending && old.observed.canRequestFollowup === next.canRequestFollowup;
        if (same && !contradicts) return old;
        return { ...old, observed: next, ...(contradicts ? { postSave: scanning(post.fromItemId, post.rescans + 1) } : {}) };
      });
    },
    scanPage(cursor: string, firstPending: string | null) {
      update(key, old => old.postSave?.phase === 'scanning' ? { ...old, postSave: { ...old.postSave, scan: { ...old.postSave.scan, cursor, firstPending } } } : old);
    },
    /** An expired cursor restarts the scan once at page one. */
    scanRestart() {
      update(key, old => old.postSave?.phase === 'scanning' && !old.postSave.scan.restarted
        ? { ...old, postSave: { ...old.postSave, scan: { run: ++runs.current, cursor: null, firstPending: null, restarted: true } } }
        : old);
    },
    scanDone(nextItemId: string | null, scanPending: number) {
      const at = seq.current;
      update(key, old => {
        const post = old.postSave;
        if (post?.phase !== 'scanning') return old;
        const postSave: VfPostSave = nextItemId
          ? { phase: 'next', fromItemId: post.fromItemId, nextItemId }
          : { phase: 'exhausted', fromItemId: post.fromItemId, scanPending, scanSeq: at, rescans: post.rescans };
        return { ...old, postSave, reads: old.reads + 1 };
      });
    },
    scanFailed() {
      update(key, old => old.postSave?.phase === 'scanning'
        ? { ...old, postSave: { phase: 'failed', fromItemId: old.postSave.fromItemId, rescans: old.postSave.rescans }, reads: old.reads + 1 }
        : old);
    },
    /** Scan-only retry after a failed scan; the write is not repeated. */
    retryScan() {
      update(key, old => old.postSave?.phase === 'failed' ? { ...old, postSave: scanning(old.postSave.fromItemId, old.postSave.rescans) } : old);
    },
  };
}

export type VfWriteController = ReturnType<typeof useVfWriteController>;
