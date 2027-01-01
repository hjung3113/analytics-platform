import { isRecord } from '@ap/contracts';
import { migrateV1 } from './migrate';
import { asStored, freshTabLayoutDoc, layoutVersionFor, parseTabLayoutDoc, type TabLayoutDoc } from './model';

const v2Key = (userId: string) => `platform:board:v2:${userId}`;
/** The key the saved tab layouts are stored under, for matching another tab's `storage` event. */
export const layoutStorageKey = v2Key;
const v1Key = (userId: string) => `platform:board:${userId}`;
const v1BackupKey = (userId: string) => `platform:board:v1-backup:${userId}`;
const corruptBackupKey = (userId: string, version: 'v1' | 'v2') => `platform:board:corrupt-backup:${version}:${userId}`;

/** `newer`: the stored layouts were saved by a newer build, so this session never writes them. `corrupt`: a stored value could not be read and was kept aside. */
export type StorageNotice = 'newer' | 'corrupt' | 'failed';
/** `unavailable`: storage could not be read, so `doc` is the fresh fallback and says nothing about what is stored. */
export type LoadedTabLayoutDoc = { doc: TabLayoutDoc; notice: StorageNotice | null; readOnly: boolean; unavailable?: boolean };

/** The two `Storage` methods the layout store needs. */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;
/** Resolves `localStorage` on each call, inside the callers' try blocks: touching it can throw where storage is blocked. */
export const browserStorage: KeyValueStore = { getItem: key => localStorage.getItem(key), setItem: (key, value) => { localStorage.setItem(key, value); } };

const parseJson = (raw: string): { value: unknown } | null => {
  try { return { value: JSON.parse(raw) as unknown }; } catch { return null; }
};
/** The newest layout document version this build reads (`v:3`, ADR-0089). A build before it read `v>2` as newer, so it opens a `v:3` value read-only instead of quarantining it. */
const NEWEST_VERSION = 3;
const isNewer = (value: unknown) => isRecord(value) && typeof value.v === 'number' && value.v > NEWEST_VERSION;

/** Copies an unreadable value aside, once; the original key is never touched. */
function quarantine(storage: KeyValueStore, key: string, raw: string) {
  try { if (storage.getItem(key) === null) storage.setItem(key, raw); } catch { /* the original stays where it is */ }
}

/**
 * Reads the signed-in user's saved tab layouts: the V2 key, else the legacy V1 board key migrated in memory (nothing is written until the first edit; the V1 key is
 * never written or deleted). A corrupt value is copied to its backup key and reading falls through; a value from a newer build opens a fresh
 * document that this session never writes. `enter` is the first-entry normalization (the stored selection and active tabs are kept; a selection that disagrees with its group's active tab follows the tab); a refresh of a live session passes its own.
 */
export function loadTabLayoutDoc(storage: KeyValueStore, userId: string, prefix: string, enter: (doc: TabLayoutDoc) => TabLayoutDoc = asStored): LoadedTabLayoutDoc {
  let notice: StorageNotice | null = null;
  try {
    const rawV2 = storage.getItem(v2Key(userId));
    if (rawV2 !== null) {
      const json = parseJson(rawV2);
      if (json && isNewer(json.value)) return { doc: freshTabLayoutDoc(prefix), notice: 'newer', readOnly: true };
      const parsed = json && parseTabLayoutDoc(json.value);
      if (parsed) return { doc: enter(parsed), notice, readOnly: false };
      quarantine(storage, corruptBackupKey(userId, 'v2'), rawV2);
      notice = 'corrupt';
    }
    const rawV1 = storage.getItem(v1Key(userId));
    if (rawV1 !== null) {
      const json = parseJson(rawV1);
      const migrated = json && migrateV1(json.value);
      if (migrated) return { doc: enter(migrated), notice, readOnly: false };
      quarantine(storage, corruptBackupKey(userId, 'v1'), rawV1);
      notice = 'corrupt';
    }
  } catch { return { doc: freshTabLayoutDoc(prefix), notice, readOnly: false, unavailable: true }; /* storage unavailable: start fresh */ }
  return { doc: freshTabLayoutDoc(prefix), notice, readOnly: false };
}

/**
 * Writes the layout document under the V2 key, stamped `v:3` while some sheet holds more than four panes and `v:2` otherwise (so closing back to four
 * panes is the rollback path for older builds). `'newer'` — nothing written — while the stored value is from a newer build. The first write over a legacy V1 board copies
 * the untouched V1 value to its backup key once.
 */
export function saveTabLayoutDocOutcome(storage: KeyValueStore, userId: string, doc: TabLayoutDoc): 'saved' | 'newer' | 'failed' {
  try {
    const rawV2 = storage.getItem(v2Key(userId));
    const json = rawV2 === null ? null : parseJson(rawV2);
    if (json && isNewer(json.value)) return 'newer';
    const rawV1 = storage.getItem(v1Key(userId));
    if (rawV1 !== null && storage.getItem(v1BackupKey(userId)) === null && (rawV2 === null || !parseTabLayoutDoc(json?.value))) storage.setItem(v1BackupKey(userId), rawV1);
    storage.setItem(v2Key(userId), JSON.stringify({ ...doc, v: layoutVersionFor(doc.sheets) }));
  } catch { return 'failed'; }
  return 'saved';
}
