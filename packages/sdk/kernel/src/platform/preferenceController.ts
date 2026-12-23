import { sha256Hex, instantEpochMs, PREFERENCE_KEYS_MAX, PREFERENCE_REQUEST_MAX_BYTES, PREFERENCE_VALUE_MAX_BYTES, type ApiResponse, type JsonValue, type PlatformAdapter, type PreferencesSnapshot } from '@ap/contracts';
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
  readonly start: () => void;
  readonly stop: () => void;
  /** Retry the failed step (read, import or write). */
  readonly retry: () => void;
};

/** Kernel-internal extension (not exported from the package): an ordered, value-independent edit of one key. Before the account's value is known the edit waits on the account lane (it survives controller replacement and remount of the SAME adapter + user) and is applied in order to the value the server (or the import) delivers. */
export type PreferenceUpdate = { readonly key: string; readonly apply: (current: JsonValue | undefined) => JsonValue };
export type UpdatingPreferenceController = PreferenceController & {
  readonly update: (key: string, apply: PreferenceUpdate['apply']) => void;
  /** Like `update`, but only the PATCH waits: `get` shows the edit at once, a later `hold` of the same key replaces it, and after `delayMs` it goes through `update`. An `update` of the key (or `stop`) moves it on first; a later `set`/`remove` of the key cancels it. */
  readonly hold: (key: string, apply: PreferenceUpdate['apply'], delayMs: number) => void;
  /**
   * Re-reads the server values once (another tab of the account may have written since this tab's snapshot, #2033), so the next `update`
   * applies on top of them. Only a ready controller with no edit pending, held, queued or in flight reads; one read at a time. A read that a
   * write answer overtook, or that fails, changes nothing.
   */
  readonly refresh: () => void;
  /** The value the server confirmed last, without what is still waiting or being saved; `undefined` when absent or not loaded yet. */
  readonly confirmed: (key: string) => JsonValue | undefined;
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
type SendResult = { status: 'ok' | 'skipped' } | { status: 'failed'; sent: boolean };

/** What the lane asks of a controller that runs now. */
type Live = { adopt: (batch: Batch) => void; emit: () => void; reverted: () => void; poke: () => void; drain: () => void };
/**
 * What every controller of ONE adapter + account shares, one after another or side by side.
 * - Values: `confirmed` is the newest snapshot the server gave, whichever controller asked; `open` is the newest intent per key until its save is
 *   settled. A value shown is the open one, else the confirmed one, so giving up an open intent is going back to the confirmed value.
 * - `queued` edits are relative. One that follows an open `revertOnFailure` value waits until that is settled, then applies to what is left.
 * - Order: `seq` numbers intents, `applied` holds the newest per key. `clock` numbers answers: a read by its dispatch, a write by its arrival,
 *   so an old read never replaces a newer save.
 * - Sending: patches never overlap (`chain`). `flying` is being dispatched and belongs to its sender until it settles; `parked` is intent no controller could send.
 * - `live` holds the running controllers; the last one receives late intent.
 */
type Lane = { seq: number; clock: number; confirmed: { values: Record<string, JsonValue>; at: number }; open: Batch; applied: Map<string, number>; parked: Batch; flying: Batch; live: Live[]; chain: Promise<unknown>; writes: number; rawTable: Map<string, { value: JsonValue; seq: number }>; queued: PreferenceUpdate[] };
const lanes = new WeakMap<PlatformAdapter, Map<string, Lane>>();
function laneOf(adapter: PlatformAdapter, userId: string): Lane {
  let byUser = lanes.get(adapter);
  if (!byUser) { byUser = new Map(); lanes.set(adapter, byUser); }
  let lane = byUser.get(userId);
  if (!lane) { lane = { seq: 0, clock: 0, confirmed: { values: {}, at: 0 }, open: new Map(), applied: new Map(), parked: new Map(), flying: new Map(), live: [], chain: Promise.resolve(), writes: 0, rawTable: new Map(), queued: [] }; byUser.set(userId, lane); }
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
  let reverted = 0;
  let importedAt: string | null = null;
  let loaded = false;
  // Local intent, newest wins: `pending` was not sent yet, `sending` is in flight.
  let pending = new Map<string, Intent>();
  let sending = new Map<string, Intent>();
  let writing = false;
  let abort: AbortController | null = null;
  const listeners = new Set<() => void>();
  const hashes = new Map<string, Promise<string | null>>();
  let tableChain: Promise<void> = Promise.resolve();
  let snapshotState: PreferenceState = { status, failure, version, partialImport, reverted };
  // Set by stop(), cleared by start(): the controller is gone (or replaying), so a late write cannot use the queue.
  let released = false;
  const lane = laneOf(adapter, userId);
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
  const send = (batch: Batch): Promise<SendResult> => {
    for (const [key, intent] of batch) if (newer(lane.flying.get(key), intent)) lane.flying.set(key, intent);
    lane.writes++;
    const slot = lane.chain.then(async (): Promise<SendResult> => {
      try {
        const live: Batch = new Map();
        for (const [key, intent] of batch) if ((lane.applied.get(key) ?? 0) <= intent.seq) live.set(key, intent);
        if (live.size === 0) return { status: 'skipped' };
        if (!sessionMatches()) return { status: 'failed', sent: false };
        try {
          const snapshot = okSnapshot(await adapter.patchPreferences(toBody(live)));
          if (!snapshot) return { status: 'failed', sent: true };
          for (const [key, intent] of live) if (lane.open.get(key) === intent) lane.open.delete(key);
          confirm(snapshot, ++lane.clock);
          return { status: 'ok' };
        } catch { return { status: 'failed', sent: true }; }
      } finally {
        for (const [key, intent] of batch) if (lane.flying.get(key) === intent) lane.flying.delete(key);
        lane.writes--;
      }
    });
    lane.chain = slot.catch(() => undefined);
    return slot;
  };
  /** An answer of the server for this account; an older one never replaces a newer one. Every running controller shows it. */
  const confirm = ({ values }: PreferencesSnapshot, at: number) => {
    if (at <= lane.confirmed.at || !sessionMatches()) return;
    lane.confirmed = { values, at };
    for (const other of [...lane.live]) other.emit();
  };
  /** What still waits after a failed save. A `revertOnFailure` value is given up here; if it was still shown, its sender reports it, or the controller that runs now. */
  const keptAfterFailure = (batch: Batch, sent: boolean): Batch => {
    if (!sent) return batch;
    const kept: Batch = new Map();
    let shown = false;
    for (const [key, intent] of batch) {
      if (!intent.revert) { kept.set(key, intent); continue; }
      if (lane.parked.get(key) === intent) lane.parked.delete(key);
      if (lane.open.get(key) === intent) { lane.open.delete(key); shown = true; }
    }
    const teller = started ? self : lane.live.at(-1);
    if (shown) for (const other of [...lane.live]) if (other === teller) other.reverted(); else other.emit();
    return kept;
  };
  /** After a save is settled: the relative edits that waited for it apply now, here when no controller runs. */
  const drainSettled = () => {
    const owner = started ? self : lane.live.at(-1);
    if (owner) owner.drain();
    else if (canSendDetached()) drainQueued();
  };
  /** Intent no running controller owns: handed to the one of this account that runs now, else parked (never silently dropped) and, optionally, sent detached. */
  const releaseIntent = (batch: Batch, detach = true) => {
    if (batch.size === 0) return;
    const owner = lane.live.at(-1);
    if (owner) { owner.adopt(batch); return; }
    for (const [key, intent] of batch) if (newer(lane.parked.get(key), intent)) lane.parked.set(key, intent);
    if (!detach || !canSendDetached()) return;
    const sentBatch = new Map(batch);
    void send(sentBatch).then(result => {
      const kept = result.status === 'failed' ? keptAfterFailure(sentBatch, result.sent) : new Map<string, Intent>();
      const mine = new Map([...sentBatch].filter(([key, intent]) => lane.parked.get(key) === intent));
      for (const key of mine.keys()) lane.parked.delete(key);
      for (const key of mine.keys()) if (!kept.has(key)) mine.delete(key);
      // The rest of a refused batch is sent again once, without the value just given up; a batch that failed whole stays parked for the next controller.
      releaseIntent(mine, kept.size < sentBatch.size);
      drainSettled();
    });
  };
  /** Late intent for the running controller: the newest intent per key wins, then it is sent as soon as this controller is ready. */
  const adopt = (batch: Batch) => {
    let changed = false;
    for (const [key, intent] of batch) {
      if ((lane.applied.get(key) ?? 0) > intent.seq) continue;
      if (lane.flying.get(key) === intent) continue;
      if (!newer(pending.get(key) ?? sending.get(key), intent)) continue;
      pending.set(key, intent);
      changed = true;
    }
    if (!changed) return;
    emit();
    void flush(generation);
  };

  const emit = () => {
    version++;
    snapshotState = { status, failure, version, partialImport, reverted };
    for (const l of [...listeners]) l();
  };
  const setHealth = (nextStatus: PreferenceStatus, nextFailure: PreferenceFailure) => {
    status = nextStatus;
    failure = nextFailure;
    emit();
  };
  // Every stage after an await asks this: a stale generation OR an adapter whose session already moved to another account must not read, send or apply anything.
  const current = (gen: number) => gen === generation && started && sessionMatches();

  const effective = (key: string): JsonValue | undefined => {
    const intent = lane.open.get(key);
    return intent ? intent.value : confirmed(key);
  };
  const confirmed = (key: string): JsonValue | undefined => (loaded ? lane.confirmed.values[key] : undefined);

  const flush = async (gen: number) => {
    if (writing || !current(gen) || status !== 'ready' || pending.size === 0) return;
    writing = true;
    const batch = pending;
    pending = new Map();
    sending = batch;
    const result = await send(batch);
    writing = false;
    if (sending === batch) sending = new Map();
    if (!current(gen)) {
      // The controller was stopped (or replayed) while the patch was in flight: the patch settled in order, a failure goes on to the account's next owner.
      if (result.status === 'failed') { const kept = keptAfterFailure(batch, result.sent); releaseIntent(kept, kept.size < batch.size); }
      drainSettled();
      if (started) void flush(generation);
      return;
    }
    if (result.status !== 'failed') {
      if (failure === 'write') failure = null;
      emit();
      drainSettled();
      void flush(gen);
    } else {
      // Keep the intent for a retry; anything the user changed since wins over the failed batch.
      const kept = keptAfterFailure(batch, result.sent);
      const revertible = result.sent && [...pending.values()].some(intent => intent.revert);
      for (const [key, intent] of kept) if (!pending.has(key)) pending.set(key, intent);
      drainSettled();
      // The server refuses a batch as a whole, so the rest gets its own save without the value just given up; a `revertOnFailure` value chosen
      // meanwhile gets its answer too. Every such round saves or gives up at least one of them, so it ends.
      if (kept.size < batch.size || revertible) void flush(gen);
      else setHealth('ready', 'write');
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
    if (!loaded) {
      // A read is dispatched only after the account's earlier writes settled: its snapshot is then newer than every write that was in flight, and no arrival clock has to guess.
      while (lane.writes > 0) await lane.chain;
      if (!current(gen)) return;
      let snapshot: PreferencesSnapshot | null = null;
      const at = ++lane.clock;
      try { snapshot = okSnapshot(await adapter.readPreferences(abort.signal)); } catch { snapshot = null; }
      if (!current(gen)) return;
      // A failed first read keeps every local record and assumes nothing about the server.
      if (!snapshot) { setHealth('failed', 'read'); return; }
      confirm(snapshot, at);
      importedAt = snapshot.importedAt;
      loaded = true;
    }
    if (importedAt === null) {
      const legacy = await convertLegacy();
      if (!current(gen)) return;
      const server = lane.confirmed.values;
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
      const at = ++lane.clock;
      try { snapshot = okSnapshot(await adapter.importPreferences({ values: missing }, abort.signal)); } catch { snapshot = null; }
      if (!current(gen)) return;
      if (!snapshot || snapshot.importedAt === null) { setHealth('failed', 'import'); return; }
      partialImport = reduced;
      confirm(snapshot, at);
      importedAt = snapshot.importedAt;
    }
    // Originals stay in the browser: the snapshot ACK cannot say which device committed the import.
    drainQueued();
    setHealth('ready', null);
    drainRaw();
    void flush(gen);
  };

  /** Table intent whose hash failed is kept raw (with its original sequence) on the lane; this derives the key again and hands it on. */
  const drainRaw = () => {
    for (const [rawKey, entry] of [...lane.rawTable]) {
      tableChain = tableChain.then(async () => {
        if (lane.rawTable.get(rawKey) !== entry) return;
        const key = await ensureHash(rawKey);
        if (key === null || lane.rawTable.get(rawKey) !== entry) return;
        lane.rawTable.delete(rawKey);
        write(key, { remove: false, value: entry.value, seq: entry.seq });
      });
    }
  };

  const write = (key: string, intent: Intent) => {
    // A delayed older intent (a slow hash) never overrides a newer edit of the same key, in any generation.
    if ((lane.applied.get(key) ?? 0) > intent.seq) return;
    lane.applied.set(key, intent.seq);
    lane.open.set(key, intent);
    if (released) { releaseIntent(new Map([[key, intent]])); return; }
    pending.set(key, intent);
    emit();
    // A deliberate edit after a failed read/import tries the failed step again (a permanent too-large import never loops).
    if (started && status === 'failed' && failure !== 'import_too_large') retryNow();
    else void flush(generation);
  };

  /** A relative edit has no base yet while the value under it can still be given up. */
  const undecided = (key: string) => lane.open.get(key)?.revert;
  /** Applies the waiting edits in their original order as ONE step at readiness, before any later edit can write; an undecided key's edits keep waiting. */
  const drainQueued = () => {
    for (const edit of [...lane.queued]) {
      const at = lane.queued.indexOf(edit);
      if (at < 0 || undecided(edit.key)) continue;
      lane.queued.splice(at, 1);
      write(edit.key, { remove: false, value: edit.apply(effective(edit.key)), seq: ++lane.seq });
    }
  };
  const drain = () => { if (status === 'ready' && !refreshing && sessionMatches()) drainQueued(); };
  const poke = () => {
    if (!started || !sessionMatches()) return;
    // A visibility refresh in flight holds relative edits: they apply on the value it brings, then drain (`refresh`).
    if (status === 'ready') drain();
    else if (status === 'failed' && failure !== 'import_too_large') retryNow();
  };

  const retryNow = () => {
    if (!started || status === 'loading' || !sessionMatches()) return;
    drainRaw();
    if (status === 'failed') { generation++; setHealth('loading', null); void run(generation); return; }
    void flush(generation);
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
  const dropEdits = (key: string) => {
    lane.queued = lane.queued.filter(edit => edit.key !== key);
    const edit = held.get(key);
    if (!edit) return;
    clearTimeout(edit.timer);
    held.delete(key);
  };
  let refreshing: AbortController | null = null;
  const idle = () => lane.open.size === 0 && !writing && held.size === 0 && lane.queued.length === 0 && lane.writes === 0 && lane.rawTable.size === 0;
  const refresh = async () => {
    if (refreshing || !started || status !== 'ready' || !loaded || !idle() || !sessionMatches()) return;
    const gen = generation;
    const at = ++lane.clock;
    const own = new AbortController();
    refreshing = own;
    let snapshot: PreferencesSnapshot | null = null;
    try { snapshot = okSnapshot(await adapter.readPreferences(own.signal)); } catch { snapshot = null; } finally { if (refreshing === own) refreshing = null; }
    // A save confirmed meanwhile outranks this read (`confirm`), and so does a write still on its way; a local edit made meanwhile is still shown over it by `effective`.
    // Edits queued while the read was in flight apply on the folded value, or on the last known one when the read failed or was outranked; the health never changes here.
    if (snapshot && !own.signal.aborted && current(gen) && lane.writes === 0) confirm(snapshot, at);
    if (!own.signal.aborted && current(gen) && status === 'ready') drainQueued();
  };

  const notifyQueued = () => {
    if (!started) { lane.live.at(-1)?.poke(); return; }
    emit();
    poke();
  };

  const self: Live = { adopt, emit, reverted: () => { reverted++; emit(); }, poke, drain };

  return {
    state: () => snapshotState,
    subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    get: key => {
      const queued = lane.queued.reduce<JsonValue | undefined>((value, u) => (u.key === key ? u.apply(value) : value), effective(key));
      const edit = held.get(key);
      return edit ? edit.apply(queued) : queued;
    },
    hold(key, apply, delayMs) {
      const earlier = held.get(key);
      if (earlier) clearTimeout(earlier.timer);
      // The later edit replaces the held one: the caller's `apply` is complete by itself (the edits are of the same kind).
      const timer = setTimeout(() => { if (takeHeld(key)) notifyQueued(); }, delayMs);
      held.set(key, { apply, timer });
      emit();
    },
    update(key, apply) {
      takeHeld(key);
      lane.queued.push({ key, apply });
      notifyQueued();
    },
    set: (key, value, options) => { dropEdits(key); write(key, { remove: false, value, seq: ++lane.seq, ...(options?.revertOnFailure && { revert: true }) }); },
    remove: key => { dropEdits(key); write(key, { remove: true, seq: ++lane.seq }); },
    tableKey: ensureHash,
    setTable(rawKey, value) {
      const seq = ++lane.seq;
      tableChain = tableChain.then(async () => {
        const key = await ensureHash(rawKey);
        // A hash that finishes after stop() still reaches write(), which parks or sends it for its own account.
        const kept = lane.rawTable.get(rawKey);
        if (key === null) {
          // Kept raw under its own sequence until hashing works; a newer edit of the same table replaces it.
          if (!kept || kept.seq < seq) lane.rawTable.set(rawKey, { value, seq });
          if (!released) setHealth(status, 'write');
          return;
        }
        if (kept && kept.seq <= seq) lane.rawTable.delete(rawKey);
        write(key, { remove: false, value, seq });
      });
    },
    start() {
      if (started) return;
      started = true;
      released = false;
      generation++;
      // Intent left by an earlier generation of this account: the newest local change still wins.
      lane.live.push(self);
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
      lane.live = lane.live.filter(other => other !== self);
      // Held edits follow queued predecessors and an undecided value. Without them, a known value still becomes an intent for detached saving.
      for (const [key, edit] of held) {
        clearTimeout(edit.timer);
        if (loaded && lane.queued.length === 0 && !undecided(key)) {
          const intent = { remove: false, value: edit.apply(effective(key)), seq: ++lane.seq };
          lane.applied.set(key, intent.seq);
          lane.open.set(key, intent);
          pending.set(key, intent);
        } else lane.queued.push({ key, apply: edit.apply });
      }
      held.clear();
      // A batch already sent settles in order and reports to the next owner itself (flush); the unsent queue is handed on now.
      const leftover = pending;
      pending = new Map();
      releaseIntent(leftover);
    },
    retry: retryNow,
    refresh: () => { void refresh(); },
    confirmed,
  };
}
