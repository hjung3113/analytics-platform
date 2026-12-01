import { useCallback, useSyncExternalStore } from 'react';
import type { WriteResult } from './contracts';
import { VF_CONFLICT_CODES, type VfBinding, type VfConflictCode, type VfDraft, type VfDraftScope, type VfRow } from './VfReview.types';

type DraftEntry = { scope: VfDraftScope; itemId: string; draft: VfDraft };

/** Memory-only draft store keyed by `sessionGeneration:workspaceId:requestId:attemptId:itemId` (K6 plus the attempt); never persisted to storage. */
const drafts = new Map<string, DraftEntry>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function draftKey(scope: VfDraftScope, itemId: string): string {
  return [scope.sessionGeneration, scope.workspaceId, scope.requestId, scope.attemptId, itemId].map(encodeURIComponent).join(':');
}

export function getVfDraft(scope: VfDraftScope, itemId: string): VfDraft | undefined {
  return drafts.get(draftKey(scope, itemId))?.draft;
}

export function setVfDraft(scope: VfDraftScope, itemId: string, draft: VfDraft): void {
  drafts.set(draftKey(scope, itemId), { scope, itemId, draft });
  notify();
}

export function deleteVfDraft(scope: VfDraftScope, itemId: string): void {
  if (drafts.delete(draftKey(scope, itemId))) notify();
}

export function clearVfDraftsForRequest(scope: VfDraftScope): void {
  let removed = false;
  for (const [key, entry] of drafts) {
    if (entry.scope.sessionGeneration === scope.sessionGeneration
      && entry.scope.workspaceId === scope.workspaceId
      && entry.scope.requestId === scope.requestId) {
      drafts.delete(key);
      removed = true;
    }
  }
  if (removed) notify();
}

function sameVfTarget(a: VfDraftScope, b: VfDraftScope): boolean {
  return a.sessionGeneration === b.sessionGeneration && a.workspaceId === b.workspaceId && a.requestId === b.requestId && a.attemptId === b.attemptId;
}

/**
 * The Round owner's target changed to `scope`: every draft of another target (Round, request, attempt, session or
 * Workspace) ends here, so returning to an earlier target never restores it. Tab switches and drawer closes keep `scope`.
 */
export function keepOnlyVfDraftTarget(scope: VfDraftScope): void {
  let removed = false;
  for (const [key, entry] of drafts) {
    if (!sameVfTarget(entry.scope, scope)) {
      drafts.delete(key);
      removed = true;
    }
  }
  if (removed) notify();
}

export function pruneVfDraftsForSession(sessionGeneration: string): void {
  let removed = false;
  for (const [key, entry] of drafts) {
    if (entry.scope.sessionGeneration !== sessionGeneration) {
      drafts.delete(key);
      removed = true;
    }
  }
  if (removed) notify();
}

export function clearAllVfDrafts(): void {
  if (drafts.size === 0) return;
  drafts.clear();
  notify();
}

export function useVfDraft(scope: VfDraftScope, itemId: string): VfDraft | undefined {
  const key = draftKey(scope, itemId);
  const read = useCallback(() => drafts.get(key)?.draft, [key]);
  return useSyncExternalStore(subscribe, read, read);
}

export function sameVfBinding(a: VfBinding | null | undefined, b: VfBinding | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.verdictRevision === b.verdictRevision
    && a.snapshotDigest === b.snapshotDigest
    && a.claimDigest === b.claimDigest
    && a.membershipDigest === b.membershipDigest
    && a.evidenceDigest === b.evidenceDigest
    && a.ruleDigest === b.ruleDigest;
}

const PORT_REUSE_CODE = 'idempotency_key_reuse';

/** Maps the four ADR-0181 conflict codes, including the write port's `error/idempotency_key_reuse` (`decision_id_reused`). */
export function vfConflictCode(result: WriteResult): VfConflictCode | null {
  if (result.outcome === 'error') {
    const reused = result.message === PORT_REUSE_CODE || result.fieldErrors.some(field => field.code === PORT_REUSE_CODE);
    return reused ? 'decision_id_reused' : null;
  }
  if (result.outcome !== 'invalid') return null;
  const code = result.fieldErrors[0]?.code;
  return VF_CONFLICT_CODES.find(value => value === code) ?? null;
}

/**
 * Scans one ascending `itemId` page for the next pending item after `fromItemId`, tracking the wrap-once candidate. The
 * just-decided item stays a wrap candidate: a remerge on the same attempt can make it pending again.
 */
export function nextPendingInPage(rows: readonly VfRow[], fromItemId: string, firstPending: string | null): {
  nextAfter: string | null; firstPending: string | null;
} {
  let wrap = firstPending;
  for (const row of rows) {
    if (!row.pending) continue;
    if (wrap === null) wrap = row.itemId;
    if (row.itemId > fromItemId) return { nextAfter: row.itemId, firstPending: wrap };
  }
  return { nextAfter: null, firstPending: wrap };
}
