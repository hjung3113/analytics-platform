import type { PlatformAdapter, Session } from '@ap/contracts';

/**
 * Per-viewer draft of the catalog import wizard (#1195 c, FIX1 UX-2): the pasted text, the file name and the staged job id survive a
 * route change inside the app (the SDK has no leave guard). The kernel offers menus no draft store and menu code may not touch web
 * storage, so the draft lives in module memory: it outlives the screen but not a page reload (which `beforeunload` warns about).
 * It is keyed by user id, so another sign-in in the same tab never sees it and never overwrites it.
 */
export type ImportDraft = {
  text: string; sourceName: string | null; jobId: string | null;
  grid?: { rows: readonly (readonly string[])[]; hasErrors: boolean };
};
export type ImportDraftOwner = string | { adapter: PlatformAdapter; session: Session; revision: number; scopeId: string | null };

const kept = new Map<string, ImportDraft>();
let previews = new WeakMap<PlatformAdapter, { owner: Exclude<ImportDraftOwner, string>; draft: ImportDraft }>();

export function readDraft(owner: ImportDraftOwner): ImportDraft | null {
  if (typeof owner === 'string') return kept.get(owner) ?? null;
  const saved = previews.get(owner.adapter);
  return saved?.owner.session === owner.session && saved.owner.revision === owner.revision && saved.owner.scopeId === owner.scopeId
    ? saved.draft : null;
}
export function writeDraft(owner: ImportDraftOwner, draft: ImportDraft): void {
  if (typeof owner === 'string') kept.set(owner, draft);
  else previews.set(owner.adapter, { owner, draft });
}
export function clearDraft(owner?: ImportDraftOwner): void {
  if (owner === undefined) { kept.clear(); previews = new WeakMap(); }
  else if (typeof owner === 'string') kept.delete(owner);
  else if (readDraft(owner)) previews.delete(owner.adapter);
}
