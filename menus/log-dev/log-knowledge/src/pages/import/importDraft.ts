import type { PlatformAdapter, Session } from '@ap/contracts';

/**
 * The catalog import input and staged job id survive a route change inside the app. This store also records the
 * staged job synchronously when staging succeeds. It outlives the screen until a page reload (`beforeunload` warns about that).
 * The draft is owned by the adapter, session generation and Scope that created it.
 */
export type ImportRows = readonly (readonly string[])[];
export type ImportFile = { name: string; text: string };
export type ImportDraft = { rows: ImportRows; file: ImportFile | null; jobId: string | null };
export type ImportDraftOwner = { adapter: PlatformAdapter; session: Session; revision: number; scopeId: string | null };

let kept = new WeakMap<PlatformAdapter, { owner: ImportDraftOwner; draft: ImportDraft }>();

export function readDraft(owner: ImportDraftOwner): ImportDraft | null {
  const saved = kept.get(owner.adapter);
  return saved?.owner.session === owner.session && saved.owner.revision === owner.revision && saved.owner.scopeId === owner.scopeId
    ? saved.draft : null;
}
export function clearStaleDraft(owner: ImportDraftOwner): void {
  if (!readDraft(owner)) kept.delete(owner.adapter);
}
export function writeDraft(owner: ImportDraftOwner, draft: ImportDraft): void {
  kept.set(owner.adapter, { owner, draft });
}
export function clearDraft(owner?: ImportDraftOwner): void {
  if (owner === undefined) kept = new WeakMap();
  else if (readDraft(owner)) kept.delete(owner.adapter);
}
