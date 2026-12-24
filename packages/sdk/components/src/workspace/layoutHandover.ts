import { openScope, owedPreference, type LocalEdit } from './state/scope';
import { currentIndex, serializePreference, type PanelWorkspaceStorage, type WorkspaceKeys } from './state/storage';
import { readWorkspaceRecord, type PaneView, type Scope } from './state/store';
import type { Ctx } from './state/types';

/**
 * The arrangement a confirmed new save hands to the view it made (#4680). It is taken at the confirmation and the workspace uses it once, when it
 * first opens the scope of that view. `useWorkspacePanels` holds it until then; nothing reads the scope before the save again.
 */
export type CapturedLayout =
  /** What the mounted workspace held. */
  | { readonly view: PaneView }
  /** No workspace was mounted: the stored layouts as they were, read once the workspace says which key is its own. */
  | { readonly from: string; readonly stored: PanelWorkspaceStorage };

export interface LayoutHandover {
  /** The mounted workspace gives its newest view, edits that have not rendered included. Returns the release. */
  attach(read: () => PaneView | null): () => void;
  readonly captured?: CapturedLayout | undefined;
  /** The scope is open in a committed render. A render React throws away never gets here, so the value still waits. */
  onTaken(captured: CapturedLayout): void;
}

function copyOfStoredLayouts(): PanelWorkspaceStorage {
  const copy = new Map<string, string>();
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      const value = key?.startsWith('platform:workspace:') ? localStorage.getItem(key) : null;
      if (key !== null && value !== null) copy.set(key, value);
    }
  } catch {
    // Storage that cannot be read holds nothing to hand over.
  }
  return { getItem: key => copy.get(key) ?? null, setItem: () => {} };
}

export function captureLayout(read: (() => PaneView | null) | null, from: string): CapturedLayout {
  const view = read?.() ?? null;
  return view?.opening.scope === from ? { view } : { from, stored: copyOfStoredLayouts() };
}

/** The user arranged this scope: now, or before in its own readable record. A layout it only starts from is not its own. */
const isArranged = ({ edit, opening }: PaneView) => edit !== null || (opening.own === true && opening.opened.hasStoredState);

function preferenceOf(captured: CapturedLayout, keys: WorkspaceKeys | null): unknown {
  if ('view' in captured) {
    const { view } = captured;
    return isArranged(view) ? JSON.parse(serializePreference(owedPreference(view.state, view.opening.scope, view.declaration.ids))) : null;
  }
  const value = keys && currentIndex(captured.stored, keys, undefined).get(captured.from);
  try {
    return value ? JSON.parse(value) as unknown : null;
  } catch {
    return null;
  }
}

/**
 * Opens `scope` for a pane, on mount (`shown` is null) and when the scope changes: the one place that uses a captured arrangement. A record of the
 * scope's own, readable or not, comes before it. An arrangement the user made is owed to the scope as an edit; an untouched one writes nothing.
 * `carried`: the pane keeps what it shows.
 */
export function enterScope(
  { keys, storage, scope, captured }: { keys: WorkspaceKeys | null; storage: PanelWorkspaceStorage | undefined; scope: Scope; captured: CapturedLayout | undefined },
  shown: PaneView | null,
  ctx: Ctx,
  current: Pick<PaneView, 'declaration' | 'removedSeq'>,
): { view: PaneView; carried: boolean } {
  const { input, own, at } = readWorkspaceRecord(keys, storage, scope);
  const given = own ? undefined : captured;
  if (shown && given && 'view' in given) {
    const { view } = given, arranged = isArranged(view);
    return { carried: true, view: {
      ...view, opening: { ...view.opening, scope, own: arranged, at }, edit: arranged ? { consumed: false } : null, removedSeq: current.removedSeq,
    } };
  }
  const handed = given && openScope(ctx, preferenceOf(given, keys));
  const edit: LocalEdit | null = handed?.hasStoredState ? { consumed: false } : null;
  const opened = handed && edit ? handed : openScope(ctx, input);
  return { carried: false, view: { rev: 0, opening: { scope, opened, own: own || edit !== null, at }, state: opened.state, caps: null, edit, ...current } };
}
