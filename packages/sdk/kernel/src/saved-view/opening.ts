import { useCallback, useSyncExternalStore } from 'react';
import type { TableViewState } from '@ap/contracts';
import { jsonEqual } from '../json-equal';

/**
 * The one opening a place has for its open view's column groups (#4826): immutable snapshots, derived at render instead of pushed.
 * Every write goes through `createOpenings` and notifies only subscribers of that place.
 */
export type Opening = {
  readonly viewId: string;
  readonly scopeId: string | null;
  readonly revision: number | string;
  /** The version of the stored copy `source` came from. */
  readonly sourceVersion: number;
  /** The `tables` of the stored copy the screen stands on. Immutable, replaced as a whole. */
  readonly source: Readonly<Record<string, TableViewState>>;
  /** Per preferenceKey, the person's own groups since the opening (`{}` = declared groups). */
  readonly edits: Readonly<Record<string, TableViewState>>;
  /** Per preferenceKey, a copy of the personal groups taken once when there is no fitting `source` entry. */
  readonly seeds: Readonly<Record<string, TableViewState>>;
  /** Marked on delete (O9): still shows its `source`, but never reused on re-entry. */
  readonly ended: boolean;
};

export type OpenInput = {
  readonly tab?: string;
  readonly viewId: string;
  readonly scopeId: string | null;
  readonly revision: number | string;
  readonly sourceVersion?: number;
  readonly source?: Readonly<Record<string, TableViewState>> | undefined;
};

export type OpeningMatch = {
  readonly scopeId: string | null;
  readonly revision: number | string;
  /** When the caller knows the accepted view ID, require it to match. */
  readonly viewId?: string | null;
};

export type CarryOverInput = OpenInput & {
  /** The opening captured when save-as-new started, or `null` when saving from P (no opening). */
  readonly from: Opening | null;
  /** The table states sent with the save-as-new request. */
  readonly sent: Readonly<Record<string, TableViewState>>;
};

export type TableGroupsInput = {
  readonly basis?: string | undefined;
  readonly project?: ((entry: TableViewState) => TableViewState) | undefined;
  readonly personal: TableViewState;
  readonly personalReady: boolean;
};

export type DerivedTableGroups = {
  readonly shown: TableViewState;
  readonly saveable: boolean;
  readonly modified: boolean;
  readonly needsSeed: boolean;
};

type Entry = { readonly tab: string; readonly token: object; readonly opening: Opening };

const DECLARED_GROUPS: TableViewState = Object.freeze({});
const EMPTY_TABLES: Readonly<Record<string, TableViewState>> = Object.freeze({});
const noop = () => () => {};

function cloneTables(tables: Readonly<Record<string, TableViewState>> | undefined): Readonly<Record<string, TableViewState>> {
  if (!tables || Object.keys(tables).length === 0) return EMPTY_TABLES;
  return structuredClone(tables);
}

function cloneTable(value: TableViewState): TableViewState {
  return structuredClone(value);
}

function dropSentEdits(
  edits: Readonly<Record<string, TableViewState>>,
  sent: Readonly<Record<string, TableViewState>>,
): Readonly<Record<string, TableViewState>> {
  const entries = Object.entries(edits).filter(([key, value]) => !(Object.hasOwn(sent, key) && jsonEqual(value, sent[key])));
  return entries.length === 0 ? EMPTY_TABLES : Object.fromEntries(entries);
}

const tokens = new WeakMap<Opening, object>();
const tokenIds = new WeakMap<object, number>();
let nextTokenId = 1;
function stamp(opening: Opening, token: object): Opening {
  tokens.set(opening, token);
  return opening;
}

/** Stable identity for an opening across its own edits, seeds and source updates; changes when replaced, ended or dropped. */
export function openingKey(opening: Opening | null): number {
  if (opening === null) return 0;
  const token = tokens.get(opening);
  if (!token) return 0;
  let id = tokenIds.get(token);
  if (id === undefined) { id = nextTokenId++; tokenIds.set(token, id); }
  return id;
}

/**
 * The one ownership check (#4826 C1): returns `opening` if it belongs to this screen's Scope and session revision
 * (and `viewId` when specified), otherwise `null` (state P).
 * An `ended` opening (O9) still matches its own screen; a held pick keeps the old opening (O1).
 */
export function matchOpening(opening: Opening | null, match: OpeningMatch): Opening | null {
  if (opening === null) return null;
  if (opening.scopeId !== match.scopeId || opening.revision !== match.revision) return null;
  if (match.viewId !== undefined && opening.viewId !== match.viewId) return null;
  return opening;
}

export type Openings = ReturnType<typeof createOpenings>;

/**
 * Per-place opening store kept beside `OpenRecords` (#4826).
 * `before`: openings of a replaced store for the same person (O4); values are immutable so the old writer cannot reach the copy.
 */
export function createOpenings(before?: { readonly snapshot: () => ReadonlyMap<string, Entry> }) {
  const byPlace = new Map<string, Entry>(before ? before.snapshot() : undefined);
  const listeners = new Map<string, Set<() => void>>();

  const notify = (place: string) => {
    const subs = listeners.get(place);
    if (!subs) return;
    for (const listener of [...subs]) listener();
  };

  /** Single writer for every change to `byPlace`. */
  function commit(place: string, next: Entry): Opening;
  function commit(place: string, next: null): null;
  function commit(place: string, next: Entry | null): Opening | null {
    const previous = byPlace.get(place);
    if (next === null) {
      if (!previous) return null;
      byPlace.delete(place);
      notify(place);
      return null;
    }
    if (previous && previous.opening === next.opening && previous.tab === next.tab && previous.token === next.token) {
      return previous.opening;
    }
    byPlace.set(place, next);
    notify(place);
    return next.opening;
  }

  const makeNew = (input: OpenInput, edits: Readonly<Record<string, TableViewState>> = EMPTY_TABLES): Entry => {
    const token = {};
    const opening = stamp({
      viewId: input.viewId,
      scopeId: input.scopeId,
      revision: input.revision,
      sourceVersion: input.sourceVersion ?? 0,
      source: cloneTables(input.source),
      edits,
      seeds: EMPTY_TABLES,
      ended: false,
    }, token);
    return { tab: input.tab ?? '', token, opening };
  };

  return {
    /** Internal snapshot for O4 store replacement. */
    snapshot: (): ReadonlyMap<string, Entry> => new Map(byPlace),
    at: (place: string): Opening | null => byPlace.get(place)?.opening ?? null,
    /** The one ownership check (#4826 C1): returns the opening of `place` if it belongs to `match`, else `null` (state P). */
    forScreen: (place: string, match: OpeningMatch): Opening | null => matchOpening(byPlace.get(place)?.opening ?? null, match),
    subscribe(place: string, listener: () => void): () => void {
      let subs = listeners.get(place);
      if (!subs) { subs = new Set(); listeners.set(place, subs); }
      subs.add(listener);
      return () => {
        subs.delete(listener);
        if (subs.size === 0) listeners.delete(place);
      };
    },
    /** O1: selection accepted — always opens a fresh opening with `source` from the view that was taken. */
    open(place: string, input: OpenInput): Opening {
      return commit(place, makeNew(input));
    },
    /** O2/O3: re-entry keeps the existing opening when place, view, Scope and revision match and it was not ended (O9); otherwise opens a new one. */
    reenter(place: string, input: OpenInput): Opening {
      const existing = byPlace.get(place);
      if (
        existing
        && !existing.opening.ended
        && existing.opening.viewId === input.viewId
        && existing.opening.scopeId === input.scopeId
        && existing.opening.revision === input.revision
      ) {
        return existing.opening;
      }
      return commit(place, makeNew(input));
    },
    /** O5/O6: replace `source` on the captured opening (`expected`) when its token matches and `version` is not older than `sourceVersion`. */
    updateSource(
      place: string,
      expected: Opening,
      source: Readonly<Record<string, TableViewState>> | undefined,
      options?: { readonly version?: number; readonly sent?: Readonly<Record<string, TableViewState>> },
    ): Opening | null {
      const existing = byPlace.get(place);
      if (!existing || existing.opening.ended || existing.token !== tokens.get(expected)) return existing?.opening ?? null;
      if (options?.version !== undefined && options.version < existing.opening.sourceVersion) return existing.opening;
      const nextEdits = options?.sent ? dropSentEdits(existing.opening.edits, options.sent) : existing.opening.edits;
      const nextVersion = options?.version !== undefined ? options.version : existing.opening.sourceVersion;
      const opening = stamp({ ...existing.opening, sourceVersion: nextVersion, source: cloneTables(source), edits: nextEdits }, existing.token);
      return commit(place, { ...existing, opening });
    },
    /** O7: save as new — `source` from the returned view; carries over edits that differ from `sent` only when the captured opening still stands, none from P. */
    carryOver(place: string, input: CarryOverInput): Opening {
      const existing = byPlace.get(place);
      const carried = input.from !== null && existing && !existing.opening.ended && existing.token === tokens.get(input.from)
        ? dropSentEdits(existing.opening.edits, input.sent)
        : EMPTY_TABLES;
      return commit(place, makeNew(input, carried));
    },
    /** Drop an opening at `place` when the place's selected view ID is no longer that opening's view. */
    dropOtherView(place: string, viewId: string | null): void {
      const existing = byPlace.get(place);
      if (existing && existing.opening.viewId !== viewId) commit(place, null);
    },
    /** O9: delete succeeded — every opening of `viewId` (including hidden tabs) clears `edits` and `seeds`, keeps `source`, and is marked `ended`. */
    endView(viewId: string): void {
      for (const [place, entry] of [...byPlace]) {
        if (entry.opening.viewId !== viewId) continue;
        const token = {};
        const opening = stamp({ ...entry.opening, edits: EMPTY_TABLES, seeds: EMPTY_TABLES, ended: true }, token);
        commit(place, { ...entry, token, opening });
      }
    },
    /** O10: drop the opening at `place` (returns to P). */
    drop(place: string): void {
      commit(place, null);
    },
    /** O10: drop each opening whose tab record ended. */
    dropTabs(ends: (tab: string) => boolean): void {
      for (const [place, entry] of [...byPlace]) {
        if (ends(entry.tab)) commit(place, null);
      }
    },
    /** Record a table group edit on the opening it began under; ignored if the opening was replaced, ended or dropped. */
    edit(
      place: string,
      expected: Opening,
      key: string,
      value: TableViewState | ((current: Opening) => TableViewState | null),
    ): Opening | null {
      const existing = byPlace.get(place);
      if (!existing || existing.opening.ended || existing.token !== tokens.get(expected)) return existing?.opening ?? null;
      const next = typeof value === 'function' ? value(existing.opening) : value;
      if (next === null) return existing.opening;
      const opening = stamp({ ...existing.opening, edits: { ...existing.opening.edits, [key]: cloneTable(next) } }, existing.token);
      return commit(place, { ...existing, opening });
    },
    /** Record the personal groups seed once for `key` on the opening it began under. */
    seed(place: string, expected: Opening, key: string, value: TableViewState): Opening | null {
      const existing = byPlace.get(place);
      if (!existing || existing.opening.ended || existing.token !== tokens.get(expected)) return existing?.opening ?? null;
      if (Object.hasOwn(existing.opening.seeds, key)) return existing.opening;
      const opening = stamp({ ...existing.opening, seeds: { ...existing.opening.seeds, [key]: cloneTable(value) } }, existing.token);
      return commit(place, { ...existing, opening });
    },
  };
}

/** Subscribes to the opening of one `place` only, gated by the single screen ownership check (`matchOpening`). */
export function useOpening(openings: Openings | null | undefined, place: string, match: OpeningMatch): Opening | null {
  const subscribe = useCallback(
    (listener: () => void) => (openings ? openings.subscribe(place, listener) : noop),
    [openings, place],
  );
  const raw = useSyncExternalStore(subscribe, () => openings?.at(place) ?? null);
  return matchOpening(raw, match);
}

/**
 * Pure derivation «One table shows» (#4826):
 * 1. no opening → personal groups (state P);
 * 2. else `edits[key]`;
 * 3. else `source[key]`, if its `basis` fits the current declaration, projected to known columns (`{}` = declared groups);
 * 4. else `seeds[key]`; while preferences are still read: declared groups and no value for a save.
 */
export function deriveTableGroups(opening: Opening | null, key: string, table: TableGroupsInput): DerivedTableGroups {
  if (opening === null) {
    return { shown: table.personal, saveable: table.personalReady, modified: false, needsSeed: false };
  }
  const rawSource = Object.hasOwn(opening.source, key) ? opening.source[key] : undefined;
  const sourceFits = rawSource !== undefined && (rawSource.groups === undefined || table.basis === undefined || rawSource.groups.basis === table.basis);
  const projectedSource = sourceFits ? (table.project ? table.project(rawSource) : rawSource) : undefined;
  const seedEntry = Object.hasOwn(opening.seeds, key) ? opening.seeds[key] : undefined;
  const hasSeed = seedEntry !== undefined;
  const needsSeed = !opening.ended && !sourceFits && !hasSeed && table.personalReady;
  const editEntry = Object.hasOwn(opening.edits, key) ? opening.edits[key] : undefined;

  if (editEntry !== undefined) {
    const modified = projectedSource !== undefined
      ? !jsonEqual(editEntry, projectedSource)
      : seedEntry !== undefined
        ? !jsonEqual(editEntry, seedEntry)
        : table.personalReady
          ? !jsonEqual(editEntry, table.personal)
          : true;
    return { shown: editEntry, saveable: true, modified, needsSeed };
  }
  if (projectedSource !== undefined) {
    return { shown: projectedSource, saveable: true, modified: false, needsSeed: false };
  }
  if (seedEntry !== undefined) {
    return { shown: seedEntry, saveable: true, modified: false, needsSeed: false };
  }
  if (table.personalReady) {
    return { shown: table.personal, saveable: true, modified: false, needsSeed };
  }
  return { shown: DECLARED_GROUPS, saveable: false, modified: false, needsSeed: false };
}
