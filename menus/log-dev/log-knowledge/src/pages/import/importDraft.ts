import type { PlatformAdapter, Session } from '@ap/contracts';

/**
 * Per-viewer draft of the catalog import wizard (#1195 c, FIX1 UX-2): the pasted text, the file name and the staged job id survive a
 * route change inside the app (the SDK has no leave guard). The kernel offers menus no draft store and menu code may not touch web
 * storage, so the draft lives in module memory: it outlives the screen but not a page reload (which `beforeunload` warns about).
 * The draft is owned by the adapter, session generation and Scope that created it.
 */
export type ImportDraft = {
  text: string; sourceName: string | null; jobId: string | null;
  grid?: { rows: readonly (readonly string[])[]; hasErrors: boolean };
};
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
