import { awaitsViewport } from './rows';
import { sameStored, sameStoredIgnoringWaiting } from './sameState';
import { applyWorkspaceCommands, isFitDrop, openScope, owedPreference, type LocalEdit, type ScopeOpening } from './scope';
import {
  browserWorkspaceStorage,
  currentBase,
  currentIndex,
  putScope,
  RECENT_SCOPE_LIMIT,
  serializePreference,
  WORKSPACE_WRITE_DELAY_MS,
  type PanelWorkspaceStorage,
  type RefusedWrites,
  type WorkspaceKeys,
} from './storage';
import type { Command, Ctx, Viewport, WorkspaceSpec, WorkspaceState } from './types';

export type Scope = string | null;

export type Declaration = Readonly<{
  identity: string;
  ids: readonly string[];
  defaultLayoutRevision?: string;
  /** The minimums its rows are drawn with. */
  rowMinimum?: WorkspaceSpec['rowMinimum'];
}>;

export type Opening = Readonly<{
  scope: Scope;
  opened: ScopeOpening;
  /** The scope has a record of its own, readable or not, and does not start from the unscoped one. */
  own?: boolean;
  at: number;
}>;

export type PaneView = Readonly<{
  rev: number;
  opening: Opening;
  state: WorkspaceState;
  edit: LocalEdit | null;
  /** Pre-command state when a reset/preset without an area still waits for observation to tell if anything changed. */
  pendingEdit?: WorkspaceState;
  declaration: Declaration;
  removedSeq: number | null;
}>;

export type PaneEnv = Readonly<{
  spec: WorkspaceSpec;
  viewport: Viewport | null;
  keys: WorkspaceKeys | null;
  writable: boolean;
}>;

export type MintPolicy = 'always' | 'ifTouched';

/** Opaque per-pane identity token retained across handle replacement (Suspense/Activity reconnect, StrictMode replay). */
export type PaneOwner = Readonly<Record<string, never>>;

export function createPaneOwner(): PaneOwner {
  return Object.freeze({});
}

type PendingRawOpening = Readonly<{
  input: unknown;
  at: number;
  openedWithIdentity: string;
}>;

type PaneState = {
  key: string | null;
  view: PaneView | null;
  at: number;
  envIdentity: string | null;
  pendingRaw: PendingRawOpening | null;
  /** The fit height of the last area seen in this opening (`Ctx.lastFit`). */
  seenFit?: { scope: Scope; fit: number };
};

const paneStates = new WeakMap<PaneOwner, PaneState>();
/** Serialized bytes of an already-flushed edit that still had waiting rows without `px`. */
const waitingEdits = new WeakMap<LocalEdit, string>();

/** What commands run with on `viewport`, which the pane remembers for the current opening only. */
function contextOf(pane: PaneState, scope: Scope, spec: WorkspaceSpec, viewport: Viewport | null): Ctx {
  sawArea(pane, scope, viewport);
  const lastFit = pane.seenFit?.scope === scope ? pane.seenFit.fit : undefined;
  return { spec, viewport, ...(lastFit === undefined ? {} : { lastFit }) };
}

function sawArea(pane: PaneState, scope: Scope, viewport: Viewport | null): void {
  if (viewport) pane.seenFit = { scope, fit: viewport.fitBaseline };
}

/** Whether `command` is a completed row drag or key resize. */
export function isRowResize(command: Command): boolean {
  return command.type === 'resizeRow' || (command.type === 'engineEdit' && command.edit.kind === 'resizeRow');
}

function getOrCreatePaneState(owner: PaneOwner | undefined, key: string | null): PaneState {
  if (!owner) {
    return { key, view: null, at: 0, envIdentity: null, pendingRaw: null };
  }
  let pane = paneStates.get(owner);
  if (!pane || pane.key !== key) {
    pane = { key, view: null, at: 0, envIdentity: null, pendingRaw: null };
    paneStates.set(owner, pane);
  }
  return pane;
}

type WorkspaceRecord = Readonly<{
  input: unknown;
  /** The scope has a record of its own, readable or not. */
  own: boolean;
  at: number;
}>;

export interface WorkspaceHandle {
  present(view: PaneView, env: PaneEnv): void;
  dispatch(commands: readonly Command[], measure: () => Viewport | null, mint?: MintPolicy): void;
  /** The newest view of the pane, also before it has rendered. */
  newest(): PaneView | null;
  retarget(storage: PanelWorkspaceStorage | undefined): void;
  release(): void;
}

type Pending = {
  token: LocalEdit;
  state: WorkspaceState;
  sourceState: WorkspaceState;
  declaredIds: readonly string[];
  keys: WorkspaceKeys;
  timer: ReturnType<typeof setTimeout>;
};

type HandleState = {
  scope: Scope | typeof NOT_ENTERED;
  env: PaneEnv | null;
  pane: PaneState;
  onView: (view: PaneView, reopened: boolean) => void;
};

type Entry = RefusedWrites & {
  target: PanelWorkspaceStorage;
  holders: number;
  pending: Map<Scope, Pending>;
  editedAt: Map<Scope, number>;
  readers: Map<Scope, Set<HandleState>>;
  onPagehide: () => void;
};

const NOT_ENTERED = Symbol('not entered');

const registry = new Map<string, Entry>();
let clock = 0;
let nextRev = 0;

function resolveTarget(storage: PanelWorkspaceStorage | undefined): PanelWorkspaceStorage {
  return storage ?? browserWorkspaceStorage;
}

function setTarget(entry: Entry, storage: PanelWorkspaceStorage | undefined): void {
  const next = resolveTarget(storage);
  if (next === entry.target) return;
  entry.target = next;
  delete entry.refusedBase;
  entry.refusedScopes.clear();
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function narrowSpecForDeletes(spec: WorkspaceSpec, commands: readonly Command[]): WorkspaceSpec {
  let deleted: Set<string> | null = null;
  for (const command of commands) {
    if (command.type !== 'delete') continue;
    const ids = command.panelIds ? [command.panelId, ...command.panelIds] : [command.panelId];
    for (const id of ids) {
      if (id === spec.primaryId) continue;
      if (!deleted) deleted = new Set();
      deleted.add(id);
    }
  }
  if (!deleted) return spec;
  const panelIds = spec.panelIds.filter(id => !deleted.has(id));
  return panelIds.length === spec.panelIds.length ? spec : { ...spec, panelIds };
}

function addReader(entry: Entry, scope: Scope, reader: HandleState): void {
  let set = entry.readers.get(scope);
  if (!set) {
    set = new Set();
    entry.readers.set(scope, set);
  }
  set.add(reader);
}

function removeReader(entry: Entry, scope: Scope, reader: HandleState): boolean {
  const set = entry.readers.get(scope);
  if (!set) return false;
  set.delete(reader);
  if (set.size === 0) {
    entry.readers.delete(scope);
    return true;
  }
  return false;
}

function reopenReader(
  scope: Scope,
  reader: HandleState,
  input: unknown,
  stamp: number,
  options?: { declaration?: Declaration; pendingRaw?: PendingRawOpening | null },
): void {
  const prevView = reader.pane.view;
  const env = reader.env;
  if (!prevView || !env) return;
  const opened = openScope({ spec: env.spec, viewport: env.viewport }, input);
  const nextView: PaneView = {
    rev: ++nextRev,
    // A sibling's edit is a record of this scope.
    opening: { scope, opened, own: scope !== null, at: stamp },
    state: opened.state,
    edit: null,
    declaration: options?.declaration ?? prevView.declaration,
    removedSeq: prevView.removedSeq,
  };
  reader.pane.view = nextView;
  reader.pane.at = stamp;
  reader.pane.pendingRaw = options?.pendingRaw ?? null;
  reader.pane.seenFit = env.viewport ? { scope, fit: env.viewport.fitBaseline } : undefined;
  reader.onView(nextView, true);
}

function reopenSiblings(entry: Entry, scope: Scope, author: HandleState, state: WorkspaceState, stamp: number): void {
  const set = entry.readers.get(scope);
  if (!set) return;
  const input = JSON.parse(serializePreference(state)) as unknown;
  for (const reader of [...set]) {
    if (reader !== author) {
      const pendingRaw: PendingRawOpening | null = reader.pane.envIdentity === null
        ? null
        : { input, at: stamp, openedWithIdentity: reader.pane.envIdentity };
      reopenReader(scope, reader, input, stamp, { pendingRaw });
    }
  }
}

function writeRecord(
  entry: Entry,
  scope: Scope,
  state: WorkspaceState,
  keys: WorkspaceKeys,
): void {
  const serialized = serializePreference(state);
  const disk = entry.target;
  if (scope !== null) {
    const key = `${keys.current}:scopes`;
    const index = currentIndex(disk, keys, entry, true);
    const next = putScope(index, scope, serialized);
    if (next === index && entry.refusedScopes.size === 0) return;
    try {
      disk.setItem(key, JSON.stringify([...next]));
      entry.refusedScopes.clear();
    } catch {
      if (next !== index) {
        entry.refusedScopes.delete(scope);
        entry.refusedScopes.set(scope, serialized);
        if (entry.refusedScopes.size > RECENT_SCOPE_LIMIT) {
          const oldest = entry.refusedScopes.keys().next();
          if (!oldest.done) entry.refusedScopes.delete(oldest.value);
        }
      }
    }
  } else {
    if (entry.refusedBase === undefined && currentBase(disk, keys, entry) === serialized) return;
    try {
      disk.setItem(keys.current, serialized);
      delete entry.refusedBase;
    } catch {
      entry.refusedBase = serialized;
    }
  }
}

function flushPending(entry: Entry, scope: Scope, keysOverride?: WorkspaceKeys | null): void {
  const pending = entry.pending.get(scope);
  if (!pending) return;
  entry.pending.delete(scope);
  clearTimeout(pending.timer);
  pending.token.consumed = true;
  if (pending.state.layout.mode === 'stack' && pending.state.layout.rows.some(({ px }) => px === undefined)) {
    waitingEdits.set(pending.token, serializePreference(pending.state));
  } else {
    waitingEdits.delete(pending.token);
  }
  writeRecord(entry, scope, pending.state, keysOverride ?? pending.keys);
}

function schedulePending(
  entry: Entry,
  scope: Scope,
  token: LocalEdit,
  sourceState: WorkspaceState,
  declaredIds: readonly string[],
  keys: WorkspaceKeys,
): Pending {
  const state = owedPreference(sourceState, scope, declaredIds);
  const timer = setTimeout(() => {
    flushPending(entry, scope);
  }, WORKSPACE_WRITE_DELAY_MS);
  const pending: Pending = { token, state, sourceState, declaredIds, keys, timer };
  entry.pending.delete(scope);
  entry.pending.set(scope, pending);
  return pending;
}

function updateAuthorAt(author: HandleState, stamp: number): void {
  author.pane.at = stamp;
}

function announce(
  entry: Entry,
  scope: Scope,
  token: LocalEdit,
  sourceState: WorkspaceState,
  declaredIds: readonly string[],
  keys: WorkspaceKeys,
  author: HandleState,
): void {
  const previous = entry.pending.get(scope);
  if (previous) {
    previous.token.consumed = true;
    clearTimeout(previous.timer);
  }
  const pending = schedulePending(entry, scope, token, sourceState, declaredIds, keys);
  const stamp = ++clock;
  entry.editedAt.set(scope, stamp);
  updateAuthorAt(author, stamp);
  reopenSiblings(entry, scope, author, pending.state, stamp);
}

function oweView(entry: Entry, scope: Scope, author: HandleState): void {
  const view = author.pane.view;
  const env = author.env;
  if (!view || !env || !env.writable || !env.keys || !view.edit) return;
  const declaredIds = env.spec.panelIds;
  if (view.edit.consumed) {
    const written = waitingEdits.get(view.edit);
    if (written === undefined || serializePreference(owedPreference(view.state, scope, declaredIds)) === written) return;
    waitingEdits.delete(view.edit);
    view.edit.consumed = false;
  }
  const existing = entry.pending.get(scope);
  if (existing && existing.token === view.edit) {
    existing.keys = env.keys;
    const sameDeclared = sameIds(existing.declaredIds, declaredIds);
    if (existing.sourceState !== view.state || !sameDeclared) {
      // A row limit that was waiting is no edit: the same bytes are owed, at the same time.
      if (sameDeclared && serializePreference(owedPreference(view.state, scope, declaredIds)) === serializePreference(existing.state)) {
        existing.sourceState = view.state;
        return;
      }
      clearTimeout(existing.timer);
      const pending = schedulePending(entry, scope, view.edit, view.state, declaredIds, env.keys);
      const stamp = ++clock;
      entry.editedAt.set(scope, stamp);
      updateAuthorAt(author, stamp);
      reopenSiblings(entry, scope, author, pending.state, stamp);
    }
    return;
  }
  announce(entry, scope, view.edit, view.state, declaredIds, env.keys, author);
}

/** Pure read of live storage with owed bytes (pending edits and target-matching refused puts) laid over it. */
export function readWorkspaceRecord(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  scope: Scope,
): WorkspaceRecord {
  const at = clock;
  if (!keys) return { input: null, own: false, at };
  const target = resolveTarget(storage);
  const entry = registry.get(keys.current);
  const refused = entry?.target === target ? entry : undefined;
  let own = false;
  try {
    let scopedValue: string | undefined;
    if (scope !== null) {
      let index = currentIndex(target, keys, refused);
      if (entry) {
        for (const [pendingScope, pending] of entry.pending) {
          if (pendingScope !== null) {
            index = putScope(index, pendingScope, serializePreference(pending.state));
          }
        }
      }
      scopedValue = index.get(scope);
      own = scopedValue !== undefined;
    }
    const basePending = entry?.pending.get(null);
    const value = scopedValue
      ?? (basePending ? serializePreference(basePending.state) : currentBase(target, keys, refused));
    return { input: value === null ? null : JSON.parse(value) as unknown, own, at };
  } catch {
    return { input: null, own, at };
  }
}

/**
 * The view once commands made `next` of its state, whether that stores anything else, and the token when it is an edit. Other row limits alone only draw
 * the rows anew, except a completed row drag/key resize which still marks the arrangement as the person's.
 */
function viewAfter(base: PaneView, next: WorkspaceState, mint: MintPolicy, commands: readonly Command[], areaKnown: boolean): { view: PaneView; storesOther: boolean; minted: LocalEdit | null } {
  const storesOther = !sameStored(base.state, next);
  const waitsOnly = storesOther
    && !areaKnown
    && commands.some(command => command.type === 'reset' || command.type === 'preset')
    && next.layout.mode === 'stack'
    && next.layout.rows.some(({ px }) => px === undefined)
    && sameStoredIgnoringWaiting(base.state, next);
  if (waitsOnly) {
    return {
      view: { ...base, rev: ++nextRev, state: next, pendingEdit: base.pendingEdit ?? base.state },
      storesOther: false,
      minted: null,
    };
  }
  const canOwn = mint === 'always' || base.edit !== null || base.opening.opened.hasStoredState;
  const minted = storesOther && canOwn ? { consumed: false } : null;
  const dragged = !storesOther && commands.some(isRowResize) && canOwn;
  const edit = minted ?? base.edit ?? (dragged ? { consumed: true } : null);
  return { view: { ...base, rev: ++nextRev, state: next, edit, pendingEdit: undefined }, storesOther, minted };
}

function resolvePendingEdit(view: PaneView, env: PaneEnv): PaneView {
  if (view.pendingEdit === undefined || env.viewport === null || awaitsViewport(view.state, env.spec)) return view;
  const resolved = !sameStored(view.pendingEdit, view.state);
  return { ...view, edit: resolved && view.edit === null ? { consumed: false } : view.edit, pendingEdit: undefined };
}

export function createMemoryHandle(
  onView?: (view: PaneView, reopened: boolean) => void,
  owner?: PaneOwner,
): WorkspaceHandle {
  const pane = getOrCreatePaneState(owner, null);
  let currentEnv: PaneEnv | null = null;
  return {
    present(view, env) {
      currentEnv = env;
      const prevView = pane.view;
      const scopeChanged = !prevView || view.opening.scope !== prevView.opening.scope;
      if (scopeChanged) pane.seenFit = undefined;
      sawArea(pane, view.opening.scope, env.viewport);
      pane.envIdentity = view.declaration.identity;
      if (scopeChanged || view.rev === prevView.rev) {
        const resolved = resolvePendingEdit(view, env);
        pane.view = resolved;
        if (resolved !== view) onView?.(resolved, false);
      }
    },
    dispatch(commands, measure, mint = 'always') {
      const base = pane.view;
      if (!base || !currentEnv) return;
      const spec = narrowSpecForDeletes(currentEnv.spec, commands);
      if (spec !== currentEnv.spec) {
        currentEnv = { ...currentEnv, spec };
      }
      const viewport = isFitDrop(base.state, commands) ? null : measure();
      const ctx = contextOf(pane, base.opening.scope, spec, viewport);
      const next = applyWorkspaceCommands(base.state, commands, ctx);
      if (next === base.state) return;
      pane.view = viewAfter(base, next, mint, commands, ctx.viewport !== null || ctx.lastFit !== undefined).view;
      onView?.(pane.view, false);
    },
    newest: () => pane.view,
    retarget: () => {},
    release: () => {},
  };
}

export function holdWorkspace(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  onView: (view: PaneView, reopened: boolean) => void,
  owner?: PaneOwner,
): WorkspaceHandle {
  if (!keys) return createMemoryHandle(onView, owner);
  const key = keys.current;
  let entry = registry.get(key);
  if (!entry) {
    const created: Entry = {
      target: resolveTarget(storage),
      holders: 0,
      refusedScopes: new Map(),
      pending: new Map(),
      editedAt: new Map(),
      readers: new Map(),
      onPagehide: () => {
        for (const pendingScope of [...created.pending.keys()]) {
          flushPending(created, pendingScope);
        }
      },
    };
    entry = created;
    registry.set(key, entry);
  } else {
    setTarget(entry, storage);
  }
  const heldEntry = entry;
  heldEntry.holders++;
  if (heldEntry.holders === 1 && typeof window !== 'undefined') {
    window.addEventListener('pagehide', heldEntry.onPagehide);
  }

  const pane = getOrCreatePaneState(owner, key);
  const state: HandleState = {
    scope: NOT_ENTERED,
    env: null,
    pane,
    onView,
  };

  return {
    present(view, env) {
      state.env = env;
      pane.envIdentity = view.declaration.identity;
      const scope = view.opening.scope;
      const prevView = pane.view;
      const samePaneScope = prevView !== null && prevView.opening.scope === scope;
      if (!samePaneScope) pane.seenFit = undefined;
      sawArea(pane, scope, env.viewport);
      const sameScope = state.scope === scope;
      if (!sameScope) {
        if (state.scope !== NOT_ENTERED) {
          if (removeReader(heldEntry, state.scope, state)) {
            flushPending(heldEntry, state.scope, env.keys);
          }
        }
        state.scope = scope;
        addReader(heldEntry, scope, state);
      }
      if (!samePaneScope) {
        pane.at = view.opening.at;
        pane.view = view;
        pane.pendingRaw = null;
      } else if (pane.pendingRaw && view.declaration.identity !== pane.pendingRaw.openedWithIdentity) {
        // Normalize the accepted follower opening against the incoming declaration rather than an outdated spec.
        const pendingRaw = pane.pendingRaw;
        reopenReader(scope, state, pendingRaw.input, pendingRaw.at, {
          declaration: view.declaration,
          pendingRaw: null,
        });
        return;
      } else if (view.rev !== prevView.rev) {
        return;
      } else {
        const resolved = resolvePendingEdit(view, env);
        pane.at = Math.max(pane.at, resolved.opening.at);
        pane.view = resolved;
        if (pane.pendingRaw) pane.pendingRaw = null;
        if (resolved !== view) state.onView(resolved, false);
      }
      const stamp = heldEntry.editedAt.get(scope) ?? 0;
      if (stamp > pane.at) {
        const pending = heldEntry.pending.get(scope);
        const input = pending
          ? (JSON.parse(serializePreference(pending.state)) as unknown)
          : readWorkspaceRecord(env.keys, heldEntry.target, scope).input;
        reopenReader(scope, state, input, stamp);
        return;
      }
      oweView(heldEntry, scope, state);
    },
    dispatch(commands, measure, mint = 'always') {
      const base = pane.view;
      const env = state.env;
      if (!base || !env) return;
      const spec = narrowSpecForDeletes(env.spec, commands);
      if (spec !== env.spec) {
        state.env = { ...env, spec };
      }
      const viewport = isFitDrop(base.state, commands) ? null : measure();
      const ctx = contextOf(pane, base.opening.scope, spec, viewport);
      const next = applyWorkspaceCommands(base.state, commands, ctx);
      if (next === base.state) return;
      const { view, storesOther, minted } = viewAfter(base, next, mint, commands, ctx.viewport !== null || ctx.lastFit !== undefined);
      pane.view = view;
      if (storesOther) pane.pendingRaw = null;
      if (minted && env.writable && env.keys && state.scope !== NOT_ENTERED) {
        announce(heldEntry, state.scope, minted, next, spec.panelIds, env.keys, state);
      }
      state.onView(pane.view, false);
    },
    newest: () => pane.view,
    retarget(nextStorage) {
      setTarget(heldEntry, nextStorage);
    },
    release() {
      if (state.scope !== NOT_ENTERED) {
        const departingScope = state.scope;
        state.scope = NOT_ENTERED;
        if (removeReader(heldEntry, departingScope, state)) {
          flushPending(heldEntry, departingScope);
        }
      }
      heldEntry.holders--;
      if (heldEntry.holders === 0) {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pagehide', heldEntry.onPagehide);
        }
        registry.delete(key);
      }
    },
  };
}
