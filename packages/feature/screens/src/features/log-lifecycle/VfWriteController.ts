import { useLayoutEffect, useRef, useState } from 'react';
import type { LifecycleApi, WriteResult } from './contracts';
import { writeFailure } from './presentation';
import { vfConflictCode } from './VfReviewConflict';
import type { VfBinding, VfChoice, VfDraft, VfTarget } from './VfReview.types';

/** The HTTP adapter's `unknown` message for a 404 write reply: the target is gone or hidden (API doc §Human actions). */
const WRITE_TARGET_GONE = 'http_404';

export type VfSubmitted = { choice: VfChoice; reason: string; expectedVersion: number; binding: VfBinding };
/** The last answered failure of an item's write, or (`outcome: 'unknown'`) the write whose result is not known yet. */
export type VfItemWrite = { result: WriteResult; submitted: VfSubmitted };

type State = { key: string; drafts: ReadonlyMap<string, VfDraft>; writes: ReadonlyMap<string, VfItemWrite>; reads: number };
const fresh = (key: string): State => ({ key, drafts: new Map(), writes: new Map(), reads: 0 });

/** A write reply that says the target itself is gone or hidden: the same withdrawal as a refused or `ok/null` read. */
function targetGone(result: WriteResult): boolean {
  return result.outcome === 'not_found' || (result.outcome === 'unknown' && result.message === WRITE_TARGET_GONE);
}

function withEntry<T>(map: ReadonlyMap<string, T>, itemId: string, value: T | null): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value) next.set(itemId, value);
  else next.delete(itemId);
  return next;
}

/**
 * The one owner of a VF target's drafts and writes (ADR-0181 decision 4, K6), living in the Round workbench like the Gate
 * write owner. One generation = session, Workspace, Round, request, attempt and access epoch; every read withdrawal bumps
 * the access epoch in the transition that hides VF. A new generation starts empty, and an answer sent in an earlier one is
 * dropped, so it can never recreate a draft, a conflict or a write state. Leaving the Round unmounts this owner, which
 * ends its drafts by construction. Tab switches, the rule drawer and drawer close/reopen keep the generation.
 * Reads stay with their per-instance readers; `reads` keys the explicit re-read after an answer.
 */
export function useVfWriteController({ api, target, sessionGeneration, workspaceId, epoch, onWithdraw }: {
  api: LifecycleApi; target: VfTarget; sessionGeneration: string; workspaceId: string; epoch: number; onWithdraw(reason: 'hidden'): void;
}) {
  const action = api.useAction('itemDecide');
  const key = JSON.stringify([sessionGeneration, workspaceId, target.roundId, target.requestId, target.attemptId, epoch]);
  const [stored, setState] = useState<State>(() => fresh(key));
  if (stored.key !== key) setState(fresh(key));
  const state = stored.key === key ? stored : fresh(key);
  const live = useRef({ key, onWithdraw });
  useLayoutEffect(() => { live.current = { key, onWithdraw }; });
  /** Applies a change only while `forKey` is still the live generation. */
  const update = (forKey: string, change: (old: State) => State) => setState(old => old.key === forKey ? change(old) : old);

  function settle(forKey: string, itemId: string, submitted: VfSubmitted, result: WriteResult) {
    if (live.current.key !== forKey) return;
    if (targetGone(result)) { live.current.onWithdraw('hidden'); return; }
    if (result.outcome === 'unknown') { update(forKey, old => ({ ...old, writes: withEntry(old.writes, itemId, { result, submitted }) })); return; }
    if (result.outcome === 'ok') {
      // The saved item stays open; the re-read shows its decided summary. After-save automation belongs to part c.
      update(forKey, old => ({ ...old, drafts: withEntry(old.drafts, itemId, null), writes: withEntry(old.writes, itemId, null), reads: old.reads + 1 }));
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

  async function send(forKey: string, itemId: string, submitted: VfSubmitted, start: () => Promise<WriteResult>) {
    try {
      settle(forKey, itemId, submitted, await start());
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settle(forKey, itemId, submitted, failure);
    }
  }

  const unconfirmed = (itemId: string) => state.writes.get(itemId)?.result.outcome === 'unknown';

  return {
    pending: action.pending,
    reads: state.reads,
    draft: (itemId: string): VfDraft | undefined => state.drafts.get(itemId),
    setDraft(itemId: string, draft: VfDraft) { update(key, old => ({ ...old, drafts: withEntry(old.drafts, itemId, draft) })); },
    deleteDraft(itemId: string) { update(key, old => old.drafts.has(itemId) ? { ...old, drafts: withEntry(old.drafts, itemId, null) } : old); },
    write: (itemId: string): VfItemWrite | null => state.writes.get(itemId) ?? null,
    unconfirmed,
    /** Sends a new decision unless a write is in flight or this item's last write is unconfirmed. */
    submit(itemId: string, choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) {
      if (action.pending || unconfirmed(itemId)) return;
      const submitted: VfSubmitted = { choice, reason, expectedVersion: options.expectedVersion, binding: options.binding };
      update(key, old => ({ ...old, writes: withEntry(old.writes, itemId, null) }));
      const { binding } = options;
      const payload = {
        requestId: target.requestId, itemId,
        verdictRevision: binding.verdictRevision, snapshotDigest: binding.snapshotDigest, claimDigest: binding.claimDigest,
        membershipDigest: binding.membershipDigest, evidenceDigest: binding.evidenceDigest, ruleDigest: binding.ruleDigest,
        expectedVersion: options.expectedVersion, choice, reason: reason.trim(),
      };
      void send(key, itemId, submitted, () => action.run(payload));
    },
    /** Re-sends the item's failed or unconfirmed request: same idempotency key, same body. */
    retry(itemId: string) {
      const write = state.writes.get(itemId);
      const resend = write?.result.retry;
      if (!write || !resend) return;
      void send(key, itemId, write.submitted, resend);
    },
    /** The reviewer opened another item: answered failures end; unconfirmed writes stay until their retry settles. */
    dismiss() {
      update(key, old => {
        const writes = new Map([...old.writes].filter(([, write]) => write.result.outcome === 'unknown'));
        return writes.size === old.writes.size ? old : { ...old, writes };
      });
    },
  };
}

export type VfWriteController = ReturnType<typeof useVfWriteController>;
