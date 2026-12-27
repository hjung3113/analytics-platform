import { randomUuidV4, type Result, type SavedViewDraft, type SavedViewEntry, type SavedViewStore } from '@ap/contracts';
import { jsonEqual } from '../json-equal';

const UNAVAILABLE: Result<SavedViewEntry> = { ok: false, reason: 'unavailable' };

type PendingFirstSave = {
  key: string;
  draft: SavedViewDraft;
  normalized: SavedViewDraft;
};

/** Outcome of one first-save attempt; callers read `unknown` and `repeated` instead of inferring them from `result.reason`. */
export type FirstSaveResult = {
  result: Result<SavedViewEntry>;
  /** True when the store returned `unavailable` or threw, leaving the save's stored effect unknown. */
  unknown: boolean;
  /** True when this send reused the idempotency key of an earlier in-flight or unknown send of the same draft. */
  repeated: boolean;
};

export type FirstSave = {
  send(store: Pick<SavedViewStore, 'save'>, draft: SavedViewDraft): Promise<FirstSaveResult>;
};

const normalizeDraft = (draft: SavedViewDraft): SavedViewDraft => ({ ...draft, name: draft.name.trim() });

/**
 * Remembers each first-save draft whose outcome is still unknown, with its UUIDv4 idempotency key and a copy of the exact
 * draft sent. A repeat of the same draft (JSON-equal after trimming `name`) resends that copy under the same key; a
 * different draft gets its own key without forgetting earlier ones. Known outcomes (`ok` or any refusal other than
 * `unavailable`) forget that draft.
 */
export function createFirstSave(): FirstSave {
  const pending: PendingFirstSave[] = [];

  return {
    async send(store, draft) {
      const normalized = normalizeDraft(draft);
      const existing = pending.find(entry => jsonEqual(entry.normalized, normalized));
      const repeated = existing !== undefined;
      let entry = existing;
      if (!entry) {
        const copy = structuredClone(draft);
        entry = { key: randomUuidV4(), draft: copy, normalized: normalizeDraft(copy) };
        pending.push(entry);
      }

      let result: Result<SavedViewEntry>;
      let unknown: boolean;
      try {
        result = await store.save(structuredClone(entry.draft), { idempotencyKey: entry.key });
        unknown = !result.ok && result.reason === 'unavailable';
      } catch {
        result = UNAVAILABLE;
        unknown = true;
      }

      if (!unknown) {
        const index = pending.indexOf(entry);
        if (index !== -1) pending.splice(index, 1);
      }

      return { result, unknown, repeated };
    },
  };
}
