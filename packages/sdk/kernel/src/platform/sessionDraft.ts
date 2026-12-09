/** Generation-local, memory-only input. Never contains query results. */
export type SessionDraftEntry = { owner: string; value: unknown; retainOnSessionLoss?: boolean };
export type SessionDraftStore = { owner: string; gen: string; entries: Map<string, SessionDraftEntry>; checkpoint: Map<string, SessionDraftEntry> };

export function createSessionDraftStore(owner: string, gen: string, previous?: SessionDraftStore): SessionDraftStore {
  // Copy, never mutate the previous render's map: its screens still have cleanup and async callbacks to run.
  const entries = previous?.owner === owner ? new Map([...previous.checkpoint, ...previous.entries]) : new Map();
  return { owner, gen, entries, checkpoint: new Map() };
}
