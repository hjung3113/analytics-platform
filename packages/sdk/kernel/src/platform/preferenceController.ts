import { sha256Hex, instantEpochMs, PREFERENCE_KEYS_MAX, PREFERENCE_REQUEST_MAX_BYTES, PREFERENCE_VALUE_MAX_BYTES, type ApiResponse, type JsonValue, type PlatformAdapter, type PreferencesSnapshot, type Text } from '@ap/contracts';
import { jsonEqual } from '../json-equal';
import { collectLegacyPreferences, type LegacyCandidates } from './preferenceLegacy';

export type PreferenceStatus = 'loading' | 'ready' | 'failed';
/** The reason of the last failure; `null` while healthy. Safe to show: it carries no server text. */
export type PreferenceFailure = 'read' | 'import' | 'import_too_large' | 'import_unavailable' | 'write' | null;

export type PreferenceState = {
  status: PreferenceStatus; failure: PreferenceFailure; version: number;
  /** This controller acknowledged a reduced import; originals remain in the browser and are not automatically retried. */
  partialImport?: boolean;
  /** How many shown values went back because their save failed (`revertOnFailure`). A value the person had already replaced is not counted. */
  reverted?: number;
};

export type PreferenceWriteOptions = {
  /**
   * When the save fails for any reason, the value is given up: `get` returns the last value the server confirmed and nothing is retried, so a
   * value an older server refuses cannot hold back the other keys. Without it a failed value stays shown and waits for a retry. A value that
   * could not be sent yet (the first read failed, say) still waits.
   */
  revertOnFailure?: boolean;
};

/** Server-held account preferences of ONE session user (ADR-0098). One controller = one generation: a new adapter, user or revision gets a new one. */
export type PreferenceController = {
  readonly state: () => PreferenceState;
  readonly subscribe: (listener: () => void) => () => void;
  /** The effective value (pending > in flight > server); `undefined` when absent or not loaded yet. */
  readonly get: (key: string) => JsonValue | undefined;
  readonly set: (key: string, value: JsonValue, options?: PreferenceWriteOptions) => void;
  readonly remove: (key: string) => void;
  /** Table keys (`columns:h1_<sha256>`) are derived asynchronously; `null` if hashing fails. */
  readonly tableKey: (rawKey: string) => Promise<string | null>;
  readonly setTable: (rawKey: string, value: JsonValue) => void;
  /**
   * Ordered table edit, applied to the confirmed value at dispatch. `apply` must be idempotent since a save whose
   * answer was lost can be replayed. The optional receipt resolves to the key once `get(key)` includes this edit or a
   * later absolute write or removal of the same key (`setTable`, `set`, `remove`) supersedes it. Show the value from `get(key)`.
   */
  readonly updateTable?: (rawKey: string, apply: (current: JsonValue | undefined) => JsonValue) => Promise<string> | void;
  readonly start: () => void;
  readonly stop: () => void;
  /** Retry the failed step (read, import or write). */
  readonly retry: () => void;
};

/** Host-only seam (`useToldPreferenceFailures`): an item owns a failed value while open and hands it over to Kernel toasts on close (#4783). */
export type ToldPreferenceFailures = {
  readonly tell: (key: string, value: JsonValue, name: Text) => void;
  readonly handoff: (key: string) => void;
  readonly clear: (key: string) => void;
};
export type HandedPreferenceFailure = { readonly notice: 'preferencesUnsaved' | 'preferenceReverted'; readonly name: Text };

/** Kernel-internal extension (not exported from the package): an ordered, value-independent edit of one key. Before the account's value is known the edit waits on the account lane (it survives controller replacement and remount of the SAME adapter + user) and is applied in order to the value the server (or the import) delivers. */
export type PreferenceUpdate = { readonly key: string; readonly apply: (current: JsonValue | undefined) => JsonValue };
export type UpdatingPreferenceController = PreferenceController & {
  readonly update: (key: string, apply: PreferenceUpdate['apply']) => void;
  /** Like `update`, but only the PATCH waits: `get` shows the edit at once, a later `hold` of the same key replaces it, and after `delayMs` it goes through `update`. An `update` of the key (or `stop`) moves it on first; a later `set`/`remove` of the key cancels it. */
  readonly hold: (key: string, apply: PreferenceUpdate['apply'], delayMs: number) => void;
  /**
   * Marks the table base old and requests a re-read after eligible ordinary writes. Only a successful read started after
   * the mark, and not overtaken by a write, makes the table base usable again.
   */
  readonly refresh: () => void;
  /** The value the server confirmed last, without what is still waiting or being saved; `undefined` when absent or not loaded yet. */
  readonly confirmed: (key: string) => JsonValue | undefined;
  /** Host-only seam for failures an item tells beside its setting (`useToldPreferenceFailures`). */
  readonly told: ToldPreferenceFailures;
  /** Handed-over failures settled as failed and not in flight; each is returned once. */
  readonly takeHandedFailures: () => readonly HandedPreferenceFailure[];
  /** The failure of now holds back something that is not `told`. */
  readonly untold: () => boolean;
  /** The same for the values given up after the first `count` times. */
  readonly untoldReverts: (count: number) => boolean;
};

export type PreferenceControllerOptions = {
  adapter: PlatformAdapter;
  userId: string;
  /** Test seam: the SHA-256 of UTF-8 bytes as a lowercase hex string; defaults to WebCrypto with a pure-JS fallback. */
  sha256?: (text: string) => Promise<string>;
  storage?: () => Storage | null;
};

const TABLE_PREFIX = 'columns:h1_';

export async function webCryptoSha256(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Hex(new TextEncoder().encode(text));
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function jsonDepthOk(value: unknown, depth = 1): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(v => jsonDepthOk(v, depth + 1));
  if (typeof value === 'object') return Object.values(value as object).every(v => jsonDepthOk(v, depth + 1));
  return false;
}
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Is the complete import request inside the server limits? Used BEFORE sending, including reduced imports. */
export function importFits(serverKeys: readonly string[], values: Record<string, JsonValue>): boolean {
  const keys = Object.keys(values);
  if (new Set([...serverKeys, ...keys]).size > PREFERENCE_KEYS_MAX) return false;
  for (const value of Object.values(values)) {
    if (!jsonDepthOk(value) || bytes(JSON.stringify(value)) > PREFERENCE_VALUE_MAX_BYTES) return false;
  }
  return bytes(JSON.stringify({ values })) <= PREFERENCE_REQUEST_MAX_BYTES;
}

/** `seq` is taken at the moment of the user's intent (before any async hashing), so the newest intent wins across controller generations. */
type Intent = { remove: boolean; value?: JsonValue; seq: number; revert?: boolean };
type Batch = Map<string, Intent>;
/** Values given up together: key and value. */
type Given = [string, JsonValue | undefined][];
type SendResult = { status: 'ok'; snapshot: PreferencesSnapshot; stamp: number } | { status: 'skipped' } | { status: 'failed'; /** What really went out: empty when nothing was sent, without intent that was superseded first. */ sent: Batch };

/**
 * What every controller generation of ONE adapter + account shares: the logical order of intents, the intent that no controller could
 * send, the controller that is running now (it receives late intent and every server answer), the intent being dispatched right now (`flying`: its sender owns it
 * until it settles, so nobody adopts it a second time) and the write queue (patches of this account never overlap). `clock` orders server answers by arrival.
 * At most ONE controller of an adapter + account runs at a time (the host mounts one provider per adapter, and React stops the old controller before it starts
 * the next); two side by side are not supported. `drain` lets the running one apply the relative edits that waited for a save another generation sent.
 */
type TableEdit = { apply: PreferenceUpdate['apply']; seq: number; accept: (key: string) => void };
type TableAttempt = { value: JsonValue; edits: TableEdit[] };
type AbsoluteTable = { value: JsonValue; seq: number };
type RawTableEntry = { absolute?: AbsoluteTable; edits: TableEdit[]; superseded?: TableEdit[]; seq: number };
type LaneWake = 'table edit' | 'settled write';
type Lane = { seq: number; clock: number; tableEpoch: number; dispatches: number; tableEdits: Map<string, TableEdit[]>; tableAttempts: Map<string, TableAttempt>; tableHashes: Map<string, Promise<void>>; applied: Map<string, number>; setApplied: Map<string, number>; parked: Batch; flying: Batch; active: ((batch: Batch) => void) | null; receive: ((values: Record<string, JsonValue>, stamp: number) => void) | null; reverted: ((given: Given) => void) | null; chain: Promise<unknown>; writes: number; rawTable: Map<string, RawTableEntry>; queued: PreferenceUpdate[]; poke: ((wake?: LaneWake) => void) | null; drain: (() => void) | null };
const lanes = new WeakMap<PlatformAdapter, Map<string, Lane>>();
function laneOf(adapter: PlatformAdapter, userId: string): Lane {
  let byUser = lanes.get(adapter);
  if (!byUser) { byUser = new Map(); lanes.set(adapter, byUser); }
  let lane = byUser.get(userId);
  if (!lane) { lane = { seq: 0, clock: 0, tableEpoch: 0, dispatches: 0, tableEdits: new Map(), tableAttempts: new Map(), tableHashes: new Map(), applied: new Map(), setApplied: new Map(), parked: new Map(), flying: new Map(), active: null, receive: null, reverted: null, chain: Promise.resolve(), writes: 0, rawTable: new Map(), queued: [], poke: null, drain: null }; byUser.set(userId, lane); }
  return lane;
}
const newer = (existing: Intent | undefined, incoming: Intent) => existing === undefined || existing.seq < incoming.seq;

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

const validInstant = (v: unknown): boolean => { if (typeof v !== 'string') return false; try { instantEpochMs(v); return true; } catch { return false; } };

/** A response is accepted only with the complete snapshot shape: plain record of valid JSON values inside the server bounds and `importedAt` as null or a contract-valid zoned ISO instant. */
function validSnapshot(data: unknown): data is PreferencesSnapshot {
  if (!isPlainObject(data) || !('values' in data) || !('importedAt' in data)) return false;
  const { values, importedAt } = data;
  if (importedAt !== null && !validInstant(importedAt)) return false;
  if (!isPlainObject(values)) return false;
  const entries = Object.entries(values);
  if (entries.length > PREFERENCE_KEYS_MAX) return false;
  return entries.every(([, v]) => jsonDepthOk(v) && bytes(JSON.stringify(v)) <= PREFERENCE_VALUE_MAX_BYTES);
}
const okSnapshot = (r: ApiResponse<PreferencesSnapshot>): PreferencesSnapshot | null => (r.outcome === 'ok' && validSnapshot(r.data) ? r.data : null);

export function createPreferenceController({ adapter, userId, sha256 = webCryptoSha256, storage = () => { try { return localStorage; } catch { return null; } } }: PreferenceControllerOptions): UpdatingPreferenceController {
  let generation = 0;
  let started = false;
  let status: PreferenceStatus = 'loading';
  let failure: PreferenceFailure = null;
  let version = 0;
  let partialImport = false;
  const reverts: Given[] = [];
  // What the last failed save left waiting; a value chosen after it is not a failure yet.
  const stuck = new Set<Intent>();
  type ToldEntry = { value: JsonValue; name: Text; phase: 'shown' | 'handed' | 'toasted' };
  const toldEntries = new Map<string, ToldEntry>();
  let server: Record<string, JsonValue> = {};
  let importedAt: string | null = null;
  let loaded = false;
  // Arrival order of the newest server answer applied here; an older answer never replaces a newer one.
  let serverStamp = 0;
  // Local intent, newest wins: `pending` was not sent yet, `sending` is in flight.
  let pending = new Map<string, Intent>();
  let sending = new Map<string, Intent>();
  let writing = false;
  let abort: AbortController | null = null;
  const listeners = new Set<() => void>();
  const hashes = new Map<string, Promise<string | null>>();
  let tableChain: Promise<void> = Promise.resolve();
  let snapshotState: PreferenceState = { status, failure, version, partialImport, reverted: 0 };
  // Set by stop(), cleared by start(): the controller is gone (or replaying), so a late write cannot use the queue.
  let released = false;
  const lane = laneOf(adapter, userId);
  let readEpoch = -1;
  let refreshRequested = false;
  const freshTableBase = () => readEpoch === lane.tableEpoch;
  const foldTable = (value: JsonValue | undefined, edits: readonly TableEdit[]) =>
    edits.reduce<JsonValue | undefined>((base, edit) => edit.apply(base), value);
  const retireTableEdits = (key: string, edits: TableEdit[]) => {
    const last = edits.at(-1);
    if (last) lane.applied.set(key, Math.max(lane.applied.get(key) ?? 0, last.seq));
    const remaining = lane.tableEdits.get(key)?.filter(edit => !edits.includes(edit));
    if (remaining?.length) lane.tableEdits.set(key, remaining);
    else lane.tableEdits.delete(key);
    lane.tableAttempts.delete(key);
  };
  const acceptRead = (values: Record<string, JsonValue>, epoch: number) => {
    server = values;
    serverStamp = ++lane.clock;
    readEpoch = epoch;
    if (!freshTableBase()) return;
    const hadTableAttempts = lane.tableAttempts.size > 0;
    for (const [key, { value, edits }] of lane.tableAttempts) {
      if (jsonEqual(values[key], value)) retireTableEdits(key, edits);
    }
    lane.tableAttempts.clear();
    if (hadTableAttempts && failure === 'write' && lane.tableEdits.size === 0 &&
      lane.rawTable.size === 0 && stuck.size === 0) failure = null;
  };
  // Edits whose PATCH waits (see `hold`): one per key, shown by `get` after the queued edits.
  const held = new Map<string, { apply: PreferenceUpdate['apply']; timer: ReturnType<typeof setTimeout> }>();
  // The adapter sends under ITS current session: only the account this controller was made for may be written.
  const sessionMatches = () => { try { return adapter.session().user.id === userId; } catch { return false; } };
  const canSendDetached = () => loaded && importedAt !== null && sessionMatches();
  const toBody = (batch: Batch) => {
    const set: Record<string, JsonValue> = {};
    const remove: string[] = [];
    for (const [key, intent] of batch) { if (intent.remove) remove.push(key); else set[key] = intent.value as JsonValue; }
    return { ...(Object.keys(set).length ? { set } : {}), ...(remove.length ? { remove } : {}) };
  };
  /** One write of this account at a time, whichever generation sends it. Superseded intent is dropped; another account's session never sends. */
  const send = (batch: Batch, withTables = false): Promise<SendResult> => {
    for (const [key, intent] of batch) if (newer(lane.flying.get(key), intent)) lane.flying.set(key, intent);
    lane.writes++;
    const slot = lane.chain.then(async (): Promise<SendResult> => {
      try {
        const live: Batch = new Map();
        for (const [key, intent] of batch) if ((lane.applied.get(key) ?? 0) <= intent.seq) live.set(key, intent);
        const sentEdits = new Map<string, TableAttempt>();
        if (!sessionMatches()) return { status: 'failed', sent: new Map() };
        // Check at dispatch, including when a return happened after this slot was queued.
        if (withTables && freshTableBase()) {
          for (const [key, edits] of lane.tableEdits) {
            const absolute = live.get(key);
            const last = edits.at(-1);
            if (!last || absolute?.revert) continue;
            const base = absolute ? absolute.value : server[key];
            const value = foldTable(base, edits) as JsonValue;
            live.set(key, { remove: false, value, seq: last.seq });
            sentEdits.set(key, { edits, value });
          }
        }
        if (live.size === 0) return { status: 'skipped' };
        const failed = (): SendResult => {
          if (sentEdits.size > 0) lane.tableEpoch++;
          for (const [key, attempt] of sentEdits) {
            // An absolute write may have superseded some or all of this attempt while it was in flight.
            const first = attempt.edits[0];
            if (first && (lane.setApplied.get(key) ?? 0) < first.seq) lane.tableAttempts.set(key, attempt);
          }
          return { status: 'failed', sent: new Map([...batch].filter(([key]) => live.has(key))) };
        };
        try {
          lane.dispatches++;
          const snapshot = okSnapshot(await adapter.patchPreferences(toBody(live)));
          if (!snapshot) return failed();
          for (const [key, { edits }] of sentEdits) retireTableEdits(key, edits);
          // The confirmed answer goes to whichever controller runs now, not only to the one that sent it. A stopped sender keeps it too: a waiting edit may apply on it.
          const stamp = ++lane.clock;
          receive(snapshot.values, stamp);
          lane.receive?.(snapshot.values, stamp);
          return { status: 'ok', snapshot, stamp };
        } catch { return failed(); }
      } finally {
        for (const [key, intent] of batch) if (lane.flying.get(key) === intent) lane.flying.delete(key);
        lane.writes--;
      }
    });
    lane.chain = slot.catch(() => undefined);
    return slot;
  };
  /**
   * What still waits after a failed save. A `revertOnFailure` value is given up here, and the controller that runs now reports it if it was still shown.
   * `again`: such a value was in the refused request, so the rest deserves one save without it.
   */
  const keptAfterFailure = (batch: Batch, sent: Batch): { kept: Batch; again: boolean } => {
    if (sent.size === 0) return { kept: batch, again: false };
    const kept: Batch = new Map();
    const given: Given = [];
    for (const [key, intent] of batch) {
      if (!intent.revert) { kept.set(key, intent); continue; }
      if (lane.parked.get(key) === intent) lane.parked.delete(key);
      if (lane.applied.get(key) === intent.seq) given.push([key, intent.value]);
    }
    if (given.length > 0) lane.reverted?.(given);
    return { kept, again: [...sent.values()].some(intent => intent.revert) };
  };
  /** After a save settled: the relative edits that waited for its `revertOnFailure` values apply now, by the running controller, else by this one for the account. */
  const drainSettled = (batch: Batch) => {
    if (lane.drain) { lane.drain(); return; }
    if (!canSendDetached()) return;
    // Decided once: each applied edit is itself the next intent of its key. A newer or still parked choice of the key keeps its edits for the next controller.
    const eligible = new Set<string>();
    for (const [key, intent] of batch) if (intent.revert && lane.applied.get(key) === intent.seq && (lane.parked.get(key)?.seq ?? 0) < intent.seq) eligible.add(key);
    drainQueued(key => eligible.has(key));
  };
  /** Intent no running controller owns: handed to the active controller of this account, else parked (never silently dropped) and, optionally, sent detached. */
  const releaseIntent = (batch: Batch, detach = true) => {
    if (batch.size === 0) return;
    if (lane.active) { lane.active(batch); return; }
    for (const [key, intent] of batch) if (newer(lane.parked.get(key), intent)) lane.parked.set(key, intent);
    if (!detach || !canSendDetached()) return;
    const sentBatch = new Map(batch);
    void send(sentBatch).then(result => {
      if (result.status === 'failed') {
        const { kept, again } = keptAfterFailure(sentBatch, result.sent);
        const mine = new Map([...kept].filter(([key, intent]) => lane.parked.get(key) === intent));
        // A failed dispatch goes to the running controller once; with none it is sent again only without a value just given up, else it stays parked for the next one.
        if (lane.active) { for (const key of mine.keys()) lane.parked.delete(key); lane.active(mine); }
        else if (again) releaseIntent(mine);
      } else for (const [key, intent] of sentBatch) if (lane.parked.get(key) === intent) lane.parked.delete(key);
      drainSettled(sentBatch);
      if (lane.poke) lane.poke('settled write');
      else if (lane.tableEdits.size > 0) sendDetachedTable();
    });
  };
  /** Late intent for the running controller: the newest intent per key wins, then it is sent as soon as this controller is ready. */
  const adopt = (batch: Batch) => {
    let changed = false;
    for (const [key, intent] of batch) {
      if ((lane.applied.get(key) ?? 0) > intent.seq) continue;
      if (lane.flying.get(key) === intent) continue;
      if (!newer(pending.get(key) ?? sending.get(key), intent)) continue;
      replacePending(key, intent);
      changed = true;
    }
    if (!changed) return;
    emit();
    schedule(generation);
  };

  const emit = () => {
    version++;
    snapshotState = { status, failure, version, partialImport, reverted: reverts.length };
    for (const l of [...listeners]) l();
  };
  const setHealth = (nextStatus: PreferenceStatus, nextFailure: PreferenceFailure) => {
    status = nextStatus;
    failure = nextFailure;
    emit();
  };
  // Every stage after an await asks this: a stale generation OR an adapter whose session already moved to another account must not read, send or apply anything.
  const current = (gen: number) => gen === generation && started && sessionMatches();

  /** A server answer that arrived after the one shown here (a patch confirmed by an earlier generation, say) becomes the server value. */
  const receive = (values: Record<string, JsonValue>, stamp: number) => {
    if (!loaded || stamp <= serverStamp || !sessionMatches()) return;
    server = values;
    serverStamp = stamp;
    emit();
  };

  const countReverted = (given: Given) => {
    reverts.push(given);
    emit();
  };

  /** The newest intent of `key`: after a stop and start, an intent this controller handed to the lane can be newer than the one it is still sending. */
  const intentOf = (key: string) => {
    const own = pending.get(key) ?? sending.get(key);
    const flying = lane.flying.get(key);
    return own && flying && flying.seq > own.seq ? flying : own ?? flying;
  };
  const replacePending = (key: string, intent: Intent) => {
    const earlier = pending.get(key);
    if (earlier) stuck.delete(earlier);
    pending.set(key, intent);
  };
  const effective = (key: string): JsonValue | undefined => {
    const intent = intentOf(key);
    if (intent) return intent.remove ? undefined : intent.value;
    return server[key];
  };

  type Wake = LaneWake | 'ordinary edit' | 'return' | 'overtaken read' | 'retry';
  const request = (gen: number, wake?: Wake) => {
    const edited = wake === 'ordinary edit' || wake === 'table edit';
    const retrying = wake === 'retry' && status !== 'loading';
    if (status === 'failed' && (retrying || (edited && failure !== 'import_too_large'))) {
      drainRaw();
      generation++;
      setHealth('loading', null);
      void run(generation);
      return;
    }
    if (retrying) drainRaw();
    if (edited || retrying) stuck.clear();
    const tablesWaiting = lane.tableEdits.size > 0;
    const tableBaseFresh = freshTableBase();
    // An ordinary-only failure keeps its existing retry and notice behavior.
    const readOnReturn = wake === 'return' && (tablesWaiting || writing || stuck.size === 0);
    if (readOnReturn || wake === 'overtaken read' || (tablesWaiting && !tableBaseFresh && !refreshing &&
      (wake === 'table edit' || retrying || wake === 'settled write'))) {
      refreshRequested = true;
    }
    if (status !== 'ready') return;
    if (edited || wake === 'settled write') drain();
    if (writing) return;

    const batch: Batch = new Map();
    for (const [key, intent] of pending) {
      if (!stuck.has(intent)) batch.set(key, intent);
    }
    const withTables = tablesWaiting && tableBaseFresh && lane.writes === 0;
    if (batch.size > 0 || withTables) {
      void flush(gen, batch, withTables);
    } else if (refreshRequested && lane.writes === 0 && !refreshing) {
      void readRefresh();
    }
  };
  const schedule = (gen: number, wake?: Wake) => {
    if (!current(gen)) return;
    request(gen, wake);
    if (current(gen) && status === 'ready' && !writing && !refreshing && lane.writes === 0 &&
      !refreshRequested && failure !== 'write' &&
      (lane.tableEdits.size > 0 || lane.rawTable.size > 0)) setHealth(status, 'write');
  };

  const flush = async (gen: number, batch: Batch, withTables: boolean) => {
    writing = true;
    for (const key of batch.keys()) pending.delete(key);
    sending = batch;
    const result = await send(batch, withTables);
    writing = false;
    if (sending === batch) sending = new Map();
    if (!current(gen)) {
      // The controller was stopped (or replayed) while the patch was in flight: the patch settled in order, a failure goes on to the account's next owner.
      if (result.status === 'failed') { const { kept, again } = keptAfterFailure(batch, result.sent); releaseIntent(kept, again); }
      drainSettled(batch);
      if (started) schedule(generation, 'settled write');
      else if (lane.poke) lane.poke('settled write');
      else if (lane.tableEdits.size > 0) sendDetachedTable();
      return;
    }
    if (result.status !== 'failed') {
      if (result.status === 'ok') receive(result.snapshot.values, result.stamp);
      if (failure === 'write' && lane.rawTable.size === 0 && stuck.size === 0 &&
        (lane.tableEdits.size === 0 || freshTableBase())) failure = null;
      if (failure === null) {
        for (const [key, entry] of [...toldEntries]) {
          if (entry.phase === 'toasted' || batch.has(key) || jsonEqual(server[key], entry.value)) toldEntries.delete(key);
        }
      }
      emit();
      drainSettled(batch);
      schedule(gen, 'settled write');
    } else {
      // Keep the intent for a retry; anything the user changed since wins over the failed batch.
      const { kept, again } = keptAfterFailure(batch, result.sent);
      const revertible = result.sent.size > 0 && [...pending.values()].some(intent => intent.revert);
      for (const [key, intent] of kept) {
        if (pending.has(key)) continue;
        pending.set(key, intent);
        // A refused batch gets one more attempt when a revertible value was given up.
        if (!again && !revertible) stuck.add(intent);
      }
      if (!again && !revertible) {
        if (lane.tableEdits.size === 0) for (const intent of pending.values()) stuck.add(intent);
        if (batch.size > 0) setHealth('ready', 'write');
      }
      drainSettled(batch);
      // Giving up a revertible value earns the rest of this batch one more attempt.
      schedule(gen, !withTables || again || revertible ? 'settled write' : undefined);
    }
  };

  const convertLegacy = async (): Promise<LegacyCandidates> => {
    const store = storage();
    if (!store) return { values: {}, failed: false };
    return collectLegacyPreferences(store, userId, rawKey => ensureHash(rawKey));
  };

  const ensureHash = (rawKey: string): Promise<string | null> => {
    let hit = hashes.get(rawKey);
    if (!hit) {
      const attempt: Promise<string | null> = sha256(rawKey).then(hex => (/^[0-9a-f]{64}$/.test(hex) ? `${TABLE_PREFIX}${hex}` : null), () => null);
      hit = attempt;
      hashes.set(rawKey, attempt);
      // A failed hash is not remembered: the next ask computes it again.
      void attempt.then(key => { if (key === null && hashes.get(rawKey) === attempt) hashes.delete(rawKey); });
    }
    return hit;
  };

  const run = async (gen: number) => {
    if (!current(gen)) return;
    abort = new AbortController();
    if (!loaded || (!freshTableBase() && (lane.tableEdits.size > 0 || lane.rawTable.size > 0))) {
      // A read is dispatched only after the account's earlier writes settled: its snapshot is then newer than every write that was in flight, and no arrival clock has to guess.
      while (lane.writes > 0) await lane.chain;
      if (!current(gen)) return;
      const epoch = lane.tableEpoch;
      let snapshot: PreferencesSnapshot | null = null;
      try { snapshot = okSnapshot(await adapter.readPreferences(abort.signal)); } catch { snapshot = null; }
      if (!current(gen)) return;
      // A failed first read keeps every local record and assumes nothing about the server.
      if (!snapshot) { setHealth('failed', 'read'); return; }
      acceptRead(snapshot.values, epoch);
      importedAt = snapshot.importedAt;
      loaded = true;
      if (freshTableBase()) refreshRequested = false;
    }
    if (importedAt === null) {
      const legacy = await convertLegacy();
      if (!current(gen)) return;
      // A candidate that could not be converted now (hashing failed) is retried later; no import, no acknowledgement.
      if (legacy.failed) { setHealth('failed', 'import_unavailable'); return; }
      let missing: Record<string, JsonValue> = {};
      for (const [key, value] of Object.entries(legacy.values)) if (!(key in server)) missing[key] = value;
      const reduced = !importFits(Object.keys(server), missing);
      if (reduced) {
        missing = Object.fromEntries(Object.entries(missing).filter(([key]) => ['favorites', 'recents', 'lastScope', 'lang', 'motion', 'theme'].includes(key)));
        if (!importFits(Object.keys(server), missing)) missing = {};
      }
      let snapshot: PreferencesSnapshot | null = null;
      try { snapshot = okSnapshot(await adapter.importPreferences({ values: missing }, abort.signal)); } catch { snapshot = null; }
      if (!current(gen)) return;
      if (!snapshot || snapshot.importedAt === null) { setHealth('failed', 'import'); return; }
      partialImport = reduced;
      server = snapshot.values;
      serverStamp = ++lane.clock;
      importedAt = snapshot.importedAt;
    }
    // Originals stay in the browser: the snapshot ACK cannot say which device committed the import.
    drainQueued();
    setHealth('ready', null);
    drainRaw();
    schedule(gen);
  };

  /** Table intent whose hash failed is kept raw (with its original sequence) on the lane; this derives the key again and hands it on. */
  const drainRaw = () => {
    for (const [rawKey, entry] of [...lane.rawTable]) {
      tableChain = tableChain.then(async () => {
        if (lane.rawTable.get(rawKey) !== entry) return;
        const key = await ensureHash(rawKey);
        if (key === null || lane.rawTable.get(rawKey) !== entry) return;
        lane.rawTable.delete(rawKey);
        if (entry.absolute) writeRawTable(key, entry.absolute);
        if (entry.edits.length) acceptTableEdits(key, entry.edits);
        for (const edit of entry.superseded ?? []) edit.accept(key);
      });
    }
  };

  const write = (key: string, intent: Intent, wake?: 'ordinary edit') => {
    // A delayed older intent (a slow hash) never overrides a newer edit of the same key, in any generation.
    if ((lane.applied.get(key) ?? 0) > intent.seq) return;
    lane.applied.set(key, intent.seq);
    const prevTold = toldEntries.get(key);
    // A toast told the failure before this write; one of this write is news again, the same value too.
    if (prevTold?.phase === 'toasted' || (prevTold?.phase === 'handed' && (intent.remove || !jsonEqual(prevTold.value, intent.value)))) toldEntries.delete(key);
    if (released) { releaseIntent(new Map([[key, intent]])); return; }
    replacePending(key, intent);
    emit();
    schedule(generation, wake);
  };

  /** A relative edit has no base yet while the `revertOnFailure` value under it can still be given up. */
  const undecided = (key: string) => intentOf(key)?.revert === true;
  /** Applies the waiting edits in their original order as ONE step at readiness, before any later edit can write. Edits of an undecided key keep waiting. */
  const drainQueued = (wanted: (key: string) => boolean = () => true) => {
    for (;;) {
      const at = lane.queued.findIndex(edit => !undecided(edit.key) && wanted(edit.key));
      if (at < 0) return;
      const [{ key, apply }] = lane.queued.splice(at, 1) as [PreferenceUpdate];
      write(key, { remove: false, value: apply(effective(key)), seq: ++lane.seq });
    }
  };
  // A visibility refresh in flight holds relative edits: they apply on the value it brings, then drain (`refresh`).
  const drain = () => { if (status === 'ready' && !refreshing && sessionMatches()) drainQueued(); };
  const poke = (wake?: LaneWake | 'ordinary edit') => {
    if (!started || !sessionMatches()) return;
    if (wake === 'table edit') emit();
    schedule(generation, wake);
  };

  /** Moves the held edit of `key` on to `update`, ahead of whatever is queued after it. */
  const takeHeld = (key: string): boolean => {
    const edit = held.get(key);
    if (!edit) return false;
    clearTimeout(edit.timer);
    held.delete(key);
    lane.queued.push({ key, apply: edit.apply });
    return true;
  };
  /** A newer absolute `set`/`remove` supersedes earlier relative edits of this key; draining relative edits never calls this. */
  const dropEdits = (key: string, seq = Infinity) => {
    lane.queued = lane.queued.filter(edit => edit.key !== key);
    lane.tableAttempts.delete(key);
    const later = lane.tableEdits.get(key)?.filter(edit => edit.seq > seq);
    if (later?.length) lane.tableEdits.set(key, later);
    else lane.tableEdits.delete(key);
    const edit = held.get(key);
    if (!edit) return;
    clearTimeout(edit.timer);
    held.delete(key);
  };
  let refreshing: AbortController | null = null;
  const readRefresh = async () => {
    const gen = generation;
    const epoch = lane.tableEpoch;
    const dispatches = lane.dispatches;
    const own = new AbortController();
    refreshing = own;
    refreshRequested = false;
    let snapshot: PreferencesSnapshot | null = null;
    try { snapshot = okSnapshot(await adapter.readPreferences(own.signal)); } catch { snapshot = null; }
    if (refreshing !== own || !current(gen)) return;
    refreshing = null;
    if (epoch !== lane.tableEpoch || dispatches !== lane.dispatches || lane.writes > 0) {
      schedule(gen, 'overtaken read');
      return;
    }
    if (snapshot) {
      acceptRead(snapshot.values, epoch);
      emit();
    }
    drainQueued();
    schedule(gen);
  };

  const refresh = () => {
    if (!started || !sessionMatches()) return;
    lane.tableEpoch++;
    schedule(generation, 'return');
  };

  const writeRawTable = (key: string, entry: AbsoluteTable) => {
    if ((lane.applied.get(key) ?? 0) <= entry.seq) {
      dropEdits(key, entry.seq);
      lane.setApplied.set(key, entry.seq);
    }
    write(key, { remove: false, value: entry.value, seq: entry.seq }, 'ordinary edit');
  };

  const sendDetachedTable = () => {
    if (canSendDetached() && freshTableBase() && lane.writes === 0 && !lane.active) {
      void send(new Map(), true).then(() => lane.poke?.('settled write'));
    }
  };

  const acceptTableEdits = (key: string, edits: TableEdit[]) => {
    const setSeq = lane.setApplied.get(key) ?? 0;
    const eligible = edits.filter(edit => edit.seq > setSeq);
    if (eligible.length) {
      const ordered = [...(lane.tableEdits.get(key) ?? []), ...eligible].sort((a, b) => a.seq - b.seq);
      lane.tableEdits.set(key, ordered);
    }
    for (const edit of edits) edit.accept(key);
    if (started) poke('table edit');
    else if (lane.poke) lane.poke('table edit');
    else sendDetachedTable();
  };

  const notifyQueued = () => {
    if (!started) { if (lane.poke) lane.poke(); return; }
    emit();
    poke('ordinary edit');
  };
  const updateKey = (key: string, apply: PreferenceUpdate['apply']) => {
    takeHeld(key);
    lane.queued.push({ key, apply });
    notifyQueued();
  };

  // The item tells the very value it handed over, so the same key changed elsewhere is not taken for it.
  const isTold = (key: string, value: JsonValue | undefined) => {
    const entry = toldEntries.get(key);
    return entry !== undefined && value !== undefined && jsonEqual(entry.value, value);
  };
  const inFlight = (key: string, value: JsonValue) => {
    const sent = sending.get(key);
    if (sent && !sent.remove && jsonEqual(sent.value, value)) return true;
    const queued = pending.get(key);
    return Boolean(queued && !queued.remove && jsonEqual(queued.value, value) && status !== 'failed' && !stuck.has(queued));
  };
  const told: ToldPreferenceFailures = {
    tell(key, value, name) { toldEntries.set(key, { value, name, phase: 'shown' }); },
    clear(key) { if (toldEntries.get(key)?.phase === 'shown') toldEntries.delete(key); },
    handoff(key) {
      const entry = toldEntries.get(key);
      if (!entry || entry.phase !== 'shown') return;
      if (!started || !sessionMatches()) { toldEntries.delete(key); return; }
      entry.phase = 'handed';
      emit();
    },
  };

  return {
    told,
    takeHandedFailures: () => {
      if (!started || !sessionMatches()) return [];
      const ready: HandedPreferenceFailure[] = [];
      for (const [key, entry] of [...toldEntries]) {
        if (entry.phase !== 'handed' || inFlight(key, entry.value)) continue;
        const queued = pending.get(key);
        if (queued && !queued.remove && jsonEqual(queued.value, entry.value) && (status === 'failed' || stuck.has(queued))) {
          entry.phase = 'toasted';
          ready.push({ notice: 'preferencesUnsaved', name: entry.name });
        } else if (jsonEqual(server[key], entry.value)) {
          toldEntries.delete(key);
        } else {
          entry.phase = 'toasted';
          ready.push({ notice: 'preferenceReverted', name: entry.name });
        }
      }
      return ready;
    },
    untold: () => {
      // `recents` stays silent while an item tells a failure, or a toasted failure still has its own write pending.
      const recentsCovered = [...toldEntries].some(([key, entry]) => entry.phase !== 'toasted' || pending.has(key));
      return lane.rawTable.size > 0 || (lane.tableEdits.size > 0 && failure !== null)
        // A failed read or import holds back every edit, and is news of its own while there is none.
        || (status === 'failed' && (pending.size === 0 || lane.queued.length > 0))
        || [...pending].some(([key, intent]) => (status === 'failed' || stuck.has(intent)) && !(key === 'recents' && recentsCovered) && !isTold(key, intent.value));
    },
    untoldReverts: count => reverts.slice(count).some(given => given.some(([key, value]) => !isTold(key, value))),
    state: () => snapshotState,
    subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    get: key => {
      const queued = lane.queued.reduce<JsonValue | undefined>((value, u) => (u.key === key ? u.apply(value) : value), effective(key));
      const edit = held.get(key);
      const table = foldTable(queued, lane.tableEdits.get(key) ?? []);
      return edit ? edit.apply(table) : table;
    },
    hold(key, apply, delayMs) {
      const earlier = held.get(key);
      if (earlier) clearTimeout(earlier.timer);
      // The later edit replaces the held one: the caller's `apply` is complete by itself (the edits are of the same kind).
      const timer = setTimeout(() => { if (takeHeld(key)) notifyQueued(); }, delayMs);
      held.set(key, { apply, timer });
      emit();
    },
    update: updateKey,
    set: (key, value, options) => { const seq = ++lane.seq; dropEdits(key); lane.setApplied.set(key, seq); write(key, { remove: false, value, seq, ...(options?.revertOnFailure && { revert: true }) }, 'ordinary edit'); },
    remove: key => { const seq = ++lane.seq; dropEdits(key); lane.setApplied.set(key, seq); write(key, { remove: true, seq }, 'ordinary edit'); },
    tableKey: ensureHash,
    setTable(rawKey, value) {
      const seq = ++lane.seq;
      tableChain = tableChain.then(async () => {
        const key = await ensureHash(rawKey);
        const kept = lane.rawTable.get(rawKey);
        if (key === null) {
          if (!kept || kept.seq < seq) lane.rawTable.set(rawKey, {
            absolute: { value, seq }, edits: [], superseded: [...(kept?.superseded ?? []), ...(kept?.edits ?? [])], seq,
          });
          lane.poke?.();
          return;
        }
        if (kept && kept.seq <= seq) lane.rawTable.delete(rawKey);
        writeRawTable(key, { value, seq });
        for (const edit of [...(kept?.superseded ?? []), ...(kept?.edits ?? [])]) {
          if (edit.seq < seq) edit.accept(key);
        }
      });
    },
    updateTable(rawKey, apply) {
      const seq = ++lane.seq;
      return new Promise<string>(accept => {
        const edit = { apply, seq, accept };
        // Across controller generations, a later relative edit cannot pass an earlier unresolved edit of its table.
        const queued = Promise.all([tableChain, lane.tableHashes.get(rawKey)]).then(async () => {
          const key = await ensureHash(rawKey);
          const kept = lane.rawTable.get(rawKey);
          if (key === null) {
            if (!kept || kept.seq < seq) lane.rawTable.set(rawKey, {
              ...kept, edits: [...(kept?.edits ?? []), edit], seq,
            });
            lane.poke?.();
            return;
          }
          if (kept && kept.seq <= seq) {
            lane.rawTable.delete(rawKey);
            if (kept.absolute) writeRawTable(key, kept.absolute);
            acceptTableEdits(key, [...kept.edits, edit]);
            for (const superseded of kept.superseded ?? []) superseded.accept(key);
          } else acceptTableEdits(key, [edit]);
        });
        tableChain = queued;
        lane.tableHashes.set(rawKey, queued);
        void queued.then(() => {
          if (lane.tableHashes.get(rawKey) === queued) lane.tableHashes.delete(rawKey);
        });
      });
    },
    start() {
      if (started) return;
      started = true;
      released = false;
      generation++;
      // Intent left by an earlier generation of this account: the newest local change still wins.
      lane.active = adopt;
      lane.receive = receive;
      lane.reverted = countReverted;
      lane.poke = poke;
      lane.drain = drain;
      for (const [key, intent] of lane.parked) if (lane.flying.get(key) !== intent && newer(pending.get(key), intent) && (lane.applied.get(key) ?? 0) <= intent.seq) pending.set(key, intent);
      for (const [key, intent] of [...lane.parked]) if (lane.flying.get(key) !== intent) lane.parked.delete(key);
      status = 'loading';
      failure = null;
      emit();
      void run(generation);
    },
    stop() {
      started = false;
      generation++;
      abort?.abort();
      abort = null;
      refreshing?.abort();
      refreshing = null;
      released = true;
      toldEntries.clear();
      if (lane.active === adopt) lane.active = null;
      if (lane.receive === receive) lane.receive = null;
      if (lane.reverted === countReverted) lane.reverted = null;
      if (lane.poke === poke) lane.poke = null;
      if (lane.drain === drain) lane.drain = null;
      // Held edits follow queued predecessors and wait for an undecided value of their key. Otherwise a known value still becomes an intent for detached saving.
      for (const [key, edit] of held) {
        clearTimeout(edit.timer);
        if (loaded && !undecided(key) && lane.queued.every(edit => undecided(edit.key))) {
          const seq = ++lane.seq;
          lane.applied.set(key, seq);
          pending.set(key, { remove: false, value: edit.apply(effective(key)), seq });
        } else lane.queued.push({ key, apply: edit.apply });
      }
      held.clear();
      // A batch already sent settles in order and reports to the next owner itself (flush); the unsent queue is handed on now.
      const leftover = pending;
      pending = new Map();
      stuck.clear();
      releaseIntent(leftover);
      if (lane.tableEdits.size > 0) sendDetachedTable();
    },
    retry: () => schedule(generation, 'retry'),
    refresh,
    confirmed: key => server[key],
  };
}
