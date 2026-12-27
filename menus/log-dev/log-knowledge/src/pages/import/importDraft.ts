import type { PlatformAdapter, Session } from '@ap/contracts';

/**
 * The catalog import input and staged job id survive a route change inside the app. This store also records the
 * staged job synchronously when staging succeeds. It outlives the screen until a page reload (`beforeunload` warns about that).
 * Each Scope has its own draft, so a visit under another Scope neither shows nor drops it (#4757). The drafts of an adapter belong to
 * one session generation: the first visit or write of the next one drops them all.
 */
export type ImportRows = readonly (readonly string[])[];
export type ImportFile = { name: string; text: string };
export type ImportDraft = { rows: ImportRows; file: ImportFile | null; jobId: string | null };
export type ImportDraftOwner = { adapter: PlatformAdapter; session: Session; revision: number; scopeId: string | null };

type SessionDrafts = Pick<ImportDraftOwner, 'session' | 'revision'> & { byScope: Map<string | null, ImportDraft> };
let kept = new WeakMap<PlatformAdapter, SessionDrafts>();

/** The drafts of the owner's session generation, or undefined when there are none or they are of another one. */
function draftsOf({ adapter, session, revision }: ImportDraftOwner): SessionDrafts | undefined {
  const saved = kept.get(adapter);
  return saved?.session === session && saved.revision === revision ? saved : undefined;
}

export function readDraft(owner: ImportDraftOwner): ImportDraft | null {
  return draftsOf(owner)?.byScope.get(owner.scopeId) ?? null;
}
/** Drops the drafts of an earlier session generation, whatever their Scope. */
export function clearStaleDraft(owner: ImportDraftOwner): void {
  if (!draftsOf(owner)) kept.delete(owner.adapter);
}
export function writeDraft(owner: ImportDraftOwner, draft: ImportDraft): void {
  const drafts = draftsOf(owner);
  if (drafts) drafts.byScope.set(owner.scopeId, draft);
  else kept.set(owner.adapter, { session: owner.session, revision: owner.revision, byScope: new Map([[owner.scopeId, draft]]) });
}
/** Drops the draft of the owner's Scope, or every draft without an owner. */
export function clearDraft(owner?: ImportDraftOwner): void {
  if (owner === undefined) kept = new WeakMap();
  else draftsOf(owner)?.byScope.delete(owner.scopeId);
}
