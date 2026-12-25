// Extended row-height property (advisor prototype, second pass).
// Session model = what PanelWorkspace does around the pure functions:
//   open (read at the current viewport state) -> [steps] -> first measured stack render settles once -> [steps]
// Laws carry an id; A3548_LAWS=S3,S6 asserts only those (used to shrink HEAD to one finding at a time).
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { automaticRows, layoutForDisplay, type RowCaps } from '../rows';
import { applyWorkspaceCommands, filterScopedPreferredSeen, openScope, reconcileWorkspaceDeclaration, settleOpeningRows, type ScopeOpening } from '../scope';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const only = (process.env.A3548_LAWS ?? '').split(',').filter(Boolean);
const law = (id: string) => only.length === 0 || only.includes(id);

type Node = { type: 'group'; panels: string[]; active: string } | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: Node[] };
const g = (...panels: string[]): Node => ({ type: 'group', panels, active: panels[0]! });
const row = (...children: Node[]): Node => children.length === 1 ? children[0]! : ({ type: 'branch', dir: 'row', sizes: children.map(() => 1), children });
const panelsOf = (node: Node): string[] => node.type === 'group' ? node.panels : node.children.flatMap(panelsOf);
const MIN = 200;
const NEW = 360;
const MEMBER_IDS = ['detail', 'peer', 'third'] as const;
const PREF_IDS = ['detail', 'peer', 'main'] as const;
const UNIVERSE = ['main', 'tab', 'detail', 'peer', 'third', 'extra', 'low', 'x'] as const;

type Decl = {
  peer: boolean; third: boolean; extra: boolean; low: boolean; split: boolean; stackPreset: boolean; returnSlot: boolean;
  prefs: Partial<Record<(typeof PREF_IDS)[number], number>>; minimum: number;
};
const members = (d: Decl) => ['detail', ...(d.peer ? ['peer'] : []), ...(d.third ? ['third'] : [])];
const catalog = (d: Decl) => ['main', 'tab', ...members(d), ...(d.extra ? ['extra'] : []), ...(d.low ? ['low'] : []), ...(d.split ? ['x'] : [])];
const declaredPrefs = (d: Decl) => Object.fromEntries(Object.entries(d.prefs).filter(([id, px]) => px !== undefined && catalog(d).includes(id))) as Record<string, number>;
const preferredFor = (panels: readonly string[], d: Decl) => {
  const asked = panels.flatMap(id => declaredPrefs(d)[id] ?? []);
  return asked.length ? Math.max(...asked) : undefined;
};
const minimumFor = (panels: readonly string[], d: Decl) => panels.includes('detail') ? d.minimum : MIN;
function specOf(d: Decl): WorkspaceSpec {
  const shared = row(...MEMBER_IDS.map(id => g(id)));
  const column = (sizes: number[]) => ({ type: 'branch', dir: 'column', sizes, children: [g('main', 'tab'), shared] });
  return {
    primaryId: 'main', panelIds: catalog(d),
    initialMode: 'stack', initialPreset: d.stackPreset ? 'side' : 'base', ...(d.stackPreset ? { stackPreset: 'base' } : {}),
    presets: [
      { id: 'base', layout: column([1, 1]) }, { id: 'wide', layout: column([60, 40]) },
      { id: 'side', layout: { type: 'branch', dir: 'row', sizes: [1, 1], children: [g('main', 'tab'), shared] } },
    ] as never,
    below: d.low ? ['low'] : [],
    panelSplits: d.split ? { x: { before: 'detail', share: 300_000 } } : {},
    features: { panels: { peer: { popout: true }, extra: { popout: true, autoHide: true, dock: 'left' } }, ...(d.returnSlot ? { returnTo: 'slot' } : {}) },
    rowMinimum: node => minimumFor(panelsOf(node as Node), d),
    sharedRows: [{ id: 'details', panels: members(d) }],
    preferredHeights: new Map(Object.entries(declaredPrefs(d))),
    rowPreferred: node => preferredFor(panelsOf(node as Node), d),
  } as WorkspaceSpec;
}
const measured = (height: number) => ({ visible: height, fitBaseline: height, oneRow: height });
const vp = (height: number | null) => height === null ? null : measured(height);
const ctxOf = (d: Decl, vis: number | null): Ctx => ({ spec: specOf(d), viewport: vp(vis) });

type Row = { panels: string[]; px: number | undefined; shared: boolean; min: number; pref: number | undefined };
/** `justSplit`: a declared split joins its row after the row was sized, so that pass still saw a shared row. */
function rowsOf(state: WorkspaceState, d: Decl, justSplit = false): Row[] {
  if (state.layout.mode !== 'stack') return [];
  const declared = justSplit ? [...members(d), 'x'] : members(d);
  return state.layout.rows.map(({ node, px }) => {
    const n = node as Node;
    const groups = n.type === 'branch' && n.dir === 'row' ? n.children : [n];
    const single = groups.every(child => child.type === 'group' && child.panels.length === 1);
    const panels = panelsOf(n);
    return { panels, px, shared: single && panels.every(id => declared.includes(id)) && panels.some(id => id !== 'x'), min: minimumFor(panels, d), pref: preferredFor(panels, d) };
  });
}
const layoutIds = (state: WorkspaceState): string[] => state.layout.mode === 'stack'
  ? state.layout.rows.flatMap(({ node }) => panelsOf(node as Node)) : panelsOf(state.layout.root as Node);
const mem = (state: WorkspaceState) => state.sharedRows?.details?.height;
const keep = (px: number, min = MIN) => Math.max(min, Math.min(px, 1_000_000));
const fit = (px: number, vis: number, min = MIN) => keep(Math.min(px, vis), min);
const seenOf = (state: WorkspaceState) => state.preferredSeen ?? {};
/** A recording replaces the entry of every catalog panel and keeps the entries of panels outside the catalog. */
const recordedPrefs = (seen: Record<string, number>, d: Decl) => {
  const next = Object.fromEntries(Object.entries(seen).filter(([id]) => !catalog(d).includes(id)));
  return { ...next, ...declaredPrefs(d) };
};
const newPref = (panels: readonly string[], seen: Record<string, number>, d: Decl) =>
  panels.some(id => (declaredPrefs(d)[id] ?? 0) > (seen[id] ?? 0));

// ---- the switch back (#4493), modelled here so that production's own predicate cannot excuse its result ------
type Shape = { panels: string } | { dir: 'row' | 'column'; kids: Shape[] };
/** The arrangement of the `keep` panels without sizes, front tabs and tab order; a column at the top level is several rows. */
function arrangementOf(layout: WorkspaceState['layout'], keep: ReadonlySet<string>): string {
  const shape = (node: Node): Shape[] => {
    if (node.type === 'group') {
      const panels = node.panels.filter(id => keep.has(id)).sort();
      return panels.length ? [{ panels: panels.join('+') }] : [];
    }
    const kids = node.children.flatMap(child => shape(child).flatMap(kid => 'dir' in kid && kid.dir === node.dir ? kid.kids : [kid]));
    return kids.length > 1 ? [{ dir: node.dir, kids }] : kids;
  };
  const roots = layout.mode === 'stack' ? layout.rows.map(({ node }) => node) : [layout.root];
  return JSON.stringify(roots.flatMap(node => shape(node as Node).flatMap(top => 'dir' in top && top.dir === 'column' ? top.kids : [top])));
}
/** A switch restores while the arrangement it entered still stands; an arrival placed by hand since then changes it. */
function restoresKept(state: WorkspaceState, placed: ReadonlySet<string>): boolean {
  const entered = state.otherMode?.entered;
  if (!entered || entered.mode !== state.layout.mode) return false;
  const now = new Set(layoutIds(state));
  const then = new Set(layoutIds({ ...state, layout: entered }));
  return ![...now].some(id => !then.has(id) && placed.has(id)) && arrangementOf(state.layout, then) === arrangementOf(entered, now);
}
/** The panels placed by hand since the last mode switch, after `command` turned `before` into `after`. */
function placedAfter(placed: ReadonlySet<string>, before: WorkspaceState, after: WorkspaceState, command: Command): ReadonlySet<string> {
  if (after === before) return placed;
  if (command.type === 'mode') return before.layout.mode === after.layout.mode ? placed : new Set();
  if (command.type === 'delete') return new Set([...placed].filter(id => !subjectsOf(command).includes(id) && !command.panelIds?.includes(id)));
  const drop = command.type === 'engineEdit' && command.edit.kind === 'drop' ? command.edit : undefined;
  if (!drop && command.type !== 'move' && command.type !== 'split' && command.type !== 'moveBelow') return placed;
  const ids = subjectsOf(command);
  const target = drop?.target ?? (command.type === 'move' || command.type === 'split' ? command.target : undefined);
  // A centre drop onto the group that already holds the panel only activates it.
  if (target && 'panelId' in target && target.position === 'center' && drop?.tabIndex === undefined) {
    const holds = (node: Node): boolean => node.type === 'group' ? [target.panelId, ...ids].every(id => node.panels.includes(id)) : node.children.some(holds);
    const roots = before.layout.mode === 'stack' ? before.layout.rows.map(({ node }) => node) : [before.layout.root];
    if (roots.some(node => holds(node as Node))) return placed;
  }
  return new Set([...placed, ...ids]);
}

// ---- session -------------------------------------------------------------------------------------------------
type Session = { state: WorkspaceState; caps: RowCaps | null; opened: ScopeOpening; settled: boolean };
function settle(s: Session, d: Decl, vis: number | null): Session {
  if (s.settled || s.state.layout.mode !== 'stack' || vis === null) return s;
  const next = settleOpeningRows(s.state, s.opened, { spec: specOf(d), viewport: measured(vis) });
  return { state: next.state, caps: next.caps, opened: next.opened, settled: true };
}
function read(input: unknown, d: Decl, vis: number | null): Session {
  const opened = openScope(ctxOf(d, vis), input === undefined ? null : structuredClone(input));
  return { state: opened.state, caps: null, opened, settled: false };
}
const openSession = (input: unknown, d: Decl, vis: number | null) => settle(read(input, d, vis), d, vis);
/** PanelWorkspace.tsx:366-372: declaration reconciliation. */
function declareSession(s: Session, d: Decl, vis: number | null): Session {
  return { ...s, ...reconcileWorkspaceDeclaration(s, ctxOf(d, vis)) };
}
/** PanelWorkspace.tsx:428-440: dispatch. */
function dispatchSession(s: Session, commands: Command[], d: Decl, vis: number | null): Session {
  const next = applyWorkspaceCommands({ state: s.state, caps: s.caps }, commands, ctxOf(d, vis));
  return { ...s, state: next.state, caps: next.caps };
}

// ---- stored bytes ------------------------------------------------------------------------------------------
type Px = number | 'bad' | undefined;
type Stored = {
  variant: 'absent' | 'broken' | 'empty' | 'none' | 'pair' | 'single' | 'gone' | 'triple' | 'apart'; mode: 'stack' | 'fit';
  primaryPx: Px; secondPx: Px; thirdPx: Px; mem: number | undefined; seen: Partial<Record<'detail' | 'peer', number>>;
};
function storedState(s: Stored): unknown {
  if (s.variant === 'absent') return undefined;
  if (s.variant === 'broken') return { version: 2, preset: 'base', layout: { mode: 'stack', rows: 7 } };
  if (s.variant === 'empty') return { version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: { type: 'group', panels: [], active: '' }, px: 400 }] } };
  const px = (value: Px) => value === undefined ? {} : { px: value === 'bad' ? -5 : value };
  const lower: [Node, Px][] = s.variant === 'pair' ? [[row(g('detail'), g('peer')), s.secondPx]]
    : s.variant === 'single' ? [[g('detail'), s.secondPx]]
    : s.variant === 'gone' ? [[row(g('detail'), g('gone')), s.secondPx]]
    : s.variant === 'triple' ? [[row(g('detail'), g('peer'), g('third')), s.secondPx]]
    : s.variant === 'apart' ? [[g('detail'), s.secondPx], [g('peer'), s.thirdPx]] : [];
  const rows = [{ node: g('main', 'tab'), ...px(s.primaryPx) }, ...lower.map(([node, value]) => ({ node, ...px(value) }))];
  const seen = Object.fromEntries(Object.entries(s.seen).filter(([, value]) => value !== undefined));
  return {
    version: 2, preset: 'base',
    layout: s.mode === 'stack' ? { mode: 'stack', rows }
      : { mode: 'fit', root: rows.length === 1 ? rows[0]!.node : { type: 'branch', dir: 'column', sizes: rows.map(() => 1), children: rows.map(({ node }) => node) } },
    ...(s.mem === undefined ? {} : { sharedRows: { details: { height: s.mem } } }),
    ...(Object.keys(seen).length ? { preferredSeen: seen } : {}),
  };
}

// ---- O2: an opening keeps every value that has a stored source, whatever the viewport or the measurement timing.
function checkOpening(input: unknown, d: Decl, v1: number, v2: number, label: string) {
  const saved = input as undefined | { layout: { mode: string; rows?: { node: Node; px?: number }[] }; sharedRows?: { details?: { height?: number } }; preferredSeen?: Record<string, number> };
  const coldFirst = settle(read(input, d, null), d, v1);
  const splitArrives = (state: WorkspaceState) => layoutIds(state).includes('x') && !JSON.stringify(input ?? null).includes('"x"');
  const baselineRows = rowsOf(coldFirst.state, d, splitArrives(coldFirst.state));
  const storedRows = saved?.layout.mode === 'stack' && Array.isArray(saved.layout.rows) ? saved.layout.rows : [];
  const validPx = storedRows.every(({ px }) => px === undefined || (Number.isFinite(px) && px > 0));
  const remembered = saved?.sharedRows?.details?.height;
  const raise = saved !== undefined && newPref(catalog(d), saved.preferredSeen ?? {}, d);
  const savedIds = storedRows.flatMap(({ node }) => panelsOf(node));
  const openedIds = baselineRows.flatMap(r => r.panels);
  const removed = savedIds.some(id => !openedIds.includes(id));
  const ordinaryArrival = openedIds.some(id => !savedIds.includes(id) && ['tab', 'extra'].includes(id));
  const memberArrival = (panels: readonly string[]) => panels.some(id => !savedIds.includes(id) && members(d).includes(id));
  for (const [opening, visible] of [
    [coldFirst, v1], [openSession(input, d, v1), v1],
    [settle(read(input, d, null), d, v2), v2], [openSession(input, d, v2), v2],
  ] as const) {
    const rows = rowsOf(opening.state, d, splitArrives(opening.state));
    if (law('O2')) expect(rows.map(r => r.panels), `${label} membership`).toEqual(baselineRows.map(r => r.panels));
    if (!raise && storedRows.length && law('O2')) {
      expect(mem(opening.state), `${label} opening must not write memory`).toBe(remembered);
      rows.forEach((r, index) => {
        const overlapping = validPx ? storedRows.filter(({ node, px }) => px !== undefined && panelsOf(node).some(id => r.panels.includes(id))) : [];
        const exact = overlapping.find(({ node }) => {
          const ids = panelsOf(node);
          return ids.length === r.panels.length && ids.every(id => r.panels.includes(id));
        });
        const fromMemory = r.shared && remembered !== undefined;
        const marked = fromMemory && ((removed && !ordinaryArrival) || memberArrival(r.panels));
        if (fromMemory && (!overlapping.length || marked)) {
          expect(r.px, `${label}: shared row ${r.panels.join('+')} recovers its memory`).toBe(keep(remembered, r.min));
        } else if (exact) {
          expect(r.px, `${label}: exact stored row keeps its px`).toBe(keep(exact.px!, r.min));
        } else if (overlapping.length) {
          expect(r.px, `${label}: row ${r.panels.join('+')} depends on the opening viewport`).toBe(baselineRows[index]!.px);
        } else if (r.px !== undefined) {
          expect(r.px, `${label}: new row with no stored source`).toBeLessThanOrEqual(Math.max(r.min, visible));
        }
      });
    }
    if (law('O5')) checkDisplay(opening, d, visible, visible, rows.map(r => opening.opened.hasStoredState && r.px !== undefined && r.px > visible), label);
  }
}

function checkDisplay(s: Session, d: Decl, vis: number | null, capVis: number, capped: readonly (boolean | undefined)[], label: string) {
  const display = layoutForDisplay(s.state, ctxOf(d, vis), s.caps);
  if (display.mode !== 'stack') return;
  rowsOf(s.state, d).forEach(({ px, panels, min }, index) => {
    if (capped[index] === undefined) return;
    expect(s.caps?.capped.has(index) ?? false, `${label}: cap lineage for ${panels.join('+')}`).toBe(capped[index]);
    if (px === undefined || (vis !== null && newPref(panels, seenOf(s.state), d))) return;
    expect(display.rows[index]?.px, `${label}: display for ${panels.join('+')}`).toBe(capped[index] ? fit(px, capVis, min) : px);
  });
}

// ---- steps ----------------------------------------------------------------------------------------------------
type Cmd = Command | { type: 'back'; via: 'show' | 'dock' | 'pinOpen' | 'popin'; pick: number } | { type: 'reorder' } | { type: 'boundary'; row: number; delta: number } | { type: 'engineResize'; row: number; first: number } | { type: 'engineResizeRow'; index: number; px: number };
type Step =
  | { k: 'cmd'; commands: Cmd[] }
  | { k: 'viewport'; vis: number | null }
  | { k: 'declare'; change: Partial<Decl> }
  | { k: 'reopen'; vis: number | null; scoped: boolean; v2: number };
const height = fc.integer({ min: 200, max: 1600 });
const visible = fc.integer({ min: 300, max: 1600 });
const panel = fc.constantFrom(...UNIVERSE);
const position = fc.constantFrom('center', 'top', 'bottom', 'left', 'right');
const box = { x: 8, y: 8, width: 320, height: 200 };
const rowIndex = fc.integer({ min: 0, max: 3 });
const panelCommand = <T extends Command['type']>(type: T) => panel.map(panelId => ({ type, panelId }));
const targetCommand = <T extends 'move' | 'split'>(type: T) =>
  fc.tuple(panel, panel, position).map(([panelId, target, at]) => ({ type, panelId, target: { panelId: target, position: at } }));

const commandGenerators = {
  activate: panelCommand('activate'),
  hide: panelCommand('hide'),
  show: panelCommand('show'),
  delete: panelCommand('delete'),
  moveBelow: panelCommand('moveBelow'),
  dock: panelCommand('dock'),
  pinOpen: panelCommand('pinOpen'),
  maximize: panelCommand('maximize'),
  peek: panelCommand('peek'),
  dismiss: panelCommand('dismiss'),
  popout: panelCommand('popout'),
  popin: panelCommand('popin'),
  dockEdge: panelCommand('dockEdge'),
  collapse: fc.tuple(panel, fc.constantFrom('left' as const, 'top' as const)).map(([panelId, edge]): Cmd => ({ type: 'collapse', panelId, edge })),
  float: panel.map(panelId => ({ type: 'float' as const, panelId, box })),
  moveFloat: panel.map(panelId => ({ type: 'moveFloat' as const, panelId, box })),
  move: targetCommand('move'),
  split: targetCommand('split'),
  engineEdit: fc.oneof(
    { weight: 3, arbitrary: fc.tuple(panel, fc.boolean(), panel, position).map(([panelId, whole, target, at]): Cmd =>
      ({ type: 'engineEdit', edit: { kind: 'drop', panels: [panelId], whole, target: { panelId: target, position: at } } })) },
    panel.map((panelId): Cmd => ({ type: 'engineEdit', edit: { kind: 'float', panel: { panelId, ...box } } })),
    panel.map((panelId): Cmd => ({ type: 'engineEdit', edit: { kind: 'activate', panelId, user: true } })),
    fc.tuple(rowIndex, height).map(([index, px]): Cmd => ({ type: 'engineResizeRow', index, px })),
    fc.tuple(rowIndex, fc.constantFrom(-50_000, 50_000)).map(([row, delta]): Cmd => ({ type: 'boundary', row, delta })),
    fc.constant<Cmd>({ type: 'reorder' }),
    fc.tuple(rowIndex, fc.integer({ min: 30, max: 70 })).map(([row, first]): Cmd => ({ type: 'engineResize', row, first })),
  ),
  resizeRow: fc.tuple(rowIndex, height).map(([index, px]): Cmd => ({ type: 'resizeRow', index, px })),
  mode: fc.constantFrom<Cmd>({ type: 'mode', mode: 'fit' }, { type: 'mode', mode: 'stack' }),
  preset: fc.constantFrom<Cmd>({ type: 'preset', id: 'base' }, { type: 'preset', id: 'wide' }, { type: 'preset', id: 'side' }),
  reset: fc.constant<Cmd>({ type: 'reset' }),
  stage: fc.constant<Cmd>({ type: 'stage' }),
  measure: fc.constant<Cmd>({ type: 'measure' }),
  constraints: fc.constant<Cmd>({ type: 'constraints' }),
  restoreRows: fc.constant<Cmd>({ type: 'restoreRows' }),
  restore: fc.constant<Cmd>({ type: 'restore' }),
  resizeEdge: fc.constant<Cmd>({ type: 'resizeEdge', edge: 'left', px: 280 }),
  align: fc.constant<Cmd>({ type: 'align', edge: 'top', value: 'right' }),
} satisfies Record<Command['type'], fc.Arbitrary<Cmd>>;

const command: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 18, arbitrary: fc.oneof(...Object.values(commandGenerators)) },
  { weight: 9, arbitrary: commandGenerators.engineEdit },
  { weight: 3, arbitrary: commandGenerators.resizeRow },
  { weight: 4, arbitrary: fc.oneof(commandGenerators.move, commandGenerators.split) },
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom('show' as const, 'dock' as const, 'pinOpen' as const, 'popin' as const), fc.nat(3))
    .map(([via, pick]): Cmd => ({ type: 'back', via, pick })) },
);
const change: fc.Arbitrary<Partial<Decl>> = fc.oneof(
  fc.constantFrom<Partial<Decl>>({ peer: true }, { peer: false }, { third: true }, { third: false }, { extra: true }, { extra: false },
    { low: true }, { low: false }, { split: true }, { split: false }, { minimum: 200 }, { minimum: 700 }),
  fc.tuple(fc.constantFrom(...PREF_IDS), fc.constantFrom(undefined, 480, 900)).map(([id, px]): Partial<Decl> => ({ prefs: { [id]: px } })),
);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 8, arbitrary: fc.array(command, { minLength: 1, maxLength: 2 }).map((commands): Step => ({ k: 'cmd', commands })) },
  { weight: 4, arbitrary: change.map((value): Step => ({ k: 'declare', change: value })) },
  { weight: 2, arbitrary: fc.tuple(change, change).map(([first, second]): Step => ({ k: 'declare', change: { ...first, ...second, prefs: { ...first.prefs, ...second.prefs } } })) },
  { weight: 2, arbitrary: fc.option(visible, { nil: null }).map((vis): Step => ({ k: 'viewport', vis })) },
  { weight: 1, arbitrary: fc.tuple(fc.option(visible, { nil: null }), fc.boolean(), visible).map(([vis, scoped, v2]): Step => ({ k: 'reopen', vis, scoped, v2 })) },
);
const px: fc.Arbitrary<Px> = fc.oneof(fc.constant(undefined), fc.constant('bad' as const), height, height, height);
const stored: fc.Arbitrary<Stored> = fc.record({
  variant: fc.constantFrom('absent', 'broken', 'empty', 'none', 'pair', 'pair', 'single', 'single', 'gone', 'triple', 'apart', 'apart'),
  mode: fc.constantFrom('stack', 'stack', 'stack', 'fit'),
  primaryPx: px, secondPx: px, thirdPx: px, mem: fc.option(height, { nil: undefined }),
  seen: fc.record({ detail: fc.constantFrom(undefined, 480, 900), peer: fc.constantFrom(undefined, 480, 900) }),
});
const decl: fc.Arbitrary<Decl> = fc.record({
  peer: fc.boolean(), third: fc.boolean(), extra: fc.boolean(), low: fc.boolean(), split: fc.boolean(), stackPreset: fc.boolean(), returnSlot: fc.boolean(),
  prefs: fc.record({ detail: fc.constantFrom(undefined, 480, 900), peer: fc.constantFrom(undefined, 480, 900), main: fc.constantFrom(undefined, 360) }),
  minimum: fc.constantFrom(200, 200, 700),
});
const applyChange = (d: Decl, value: Partial<Decl>): Decl => ({ ...d, ...value, prefs: { ...d.prefs, ...value.prefs } });

/** Turns a generator command into a production command for the current state. */
function resolve(cmd: Cmd, state: WorkspaceState): Command | null {
  if (cmd.type === 'back') {
    const away = Object.entries(state.panels ?? {}).filter(([, intent]) => cmd.via === 'popin' ? intent.place.at === 'popout' : intent.place.at !== 'free').map(([id]) => id);
    return away.length ? { type: cmd.via, panelId: away[cmd.pick % away.length]! } : null;
  }
  if (cmd.type === 'reorder') {
    if (state.layout.mode !== 'stack' || state.layout.rows.length < 2) return null;
    const nodes = state.layout.rows.map(({ node }) => node).reverse();
    return { type: 'engineEdit', edit: { kind: 'structure', root: { type: 'branch', dir: 'column', sizes: nodes.map(() => 1), children: nodes } } } as Command;
  }
  if (cmd.type === 'boundary') {
    return { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: cmd.row, path: [] }, index: 0, delta: cmd.delta, minimums: [1, 1] } } as Command;
  }
  if (cmd.type === 'engineResize') {
    const { layout } = state;
    const node = layout.mode === 'stack' ? layout.rows[cmd.row]?.node : layout.root;
    if (node?.type !== 'branch' || node.dir !== 'row') return null;
    const px = node.children.map((_, index) => index === 0 ? cmd.first : 100 - cmd.first);
    const limits = px.map(() => ({ minimum: 1, maximum: Infinity }));
    const path = { row: layout.mode === 'stack' ? cmd.row : 0, path: [] };
    return { type: 'engineEdit', edit: { kind: 'resize', path, px, index: 0, limits } };
  }
  if (cmd.type === 'engineResizeRow') {
    const heights = state.layout.mode === 'stack' ? state.layout.rows.map(({ px: value }) => value ?? NEW) : [];
    heights[cmd.index] = cmd.px;
    return { type: 'engineEdit', edit: { kind: 'resizeRow', index: cmd.index, heights } } as Command;
  }
  // The engine reports edits only for panels it shows.
  if (cmd.type === 'engineEdit' && subjectsOf(cmd).some(id => !layoutIds(state).includes(id))) return null;
  return cmd;
}
const REPLACING = new Set(['preset', 'reset', 'mode']);
const UNSIZED = new Set(['activate', 'maximize', 'restore', 'resizeEdge', 'align']);
const resizeIndex = (cmd: Cmd) => cmd.type === 'resizeRow' || cmd.type === 'engineResizeRow' ? cmd.index
  : cmd.type === 'engineEdit' && cmd.edit.kind === 'resizeRow' ? cmd.edit.index : undefined;
const subjectsOf = (cmd: Cmd | Command): string[] => 'panelId' in cmd ? [cmd.panelId]
  : cmd.type === 'engineEdit' && cmd.edit.kind === 'drop' ? cmd.edit.panels
  : cmd.type === 'engineEdit' && cmd.edit.kind === 'float' ? [cmd.edit.panel.panelId] : [];

type Run = { s: Session; d: Decl; vis: number | null; capVis: number; capped: (boolean | undefined)[]; pending: string[][]; placed: ReadonlySet<string> };

/** S11 (F2): the first measured pass sizes every row whose shared membership changed while the viewport was unknown. */
function checkPending(pending: string[][], before: WorkspaceState, after: WorkspaceState, d: Decl, vis: number, label: string) {
  const remembered = mem(before);
  if (!law('S11') || remembered === undefined || mem(after) === undefined) return;
  for (const group of pending) {
    const r = rowsOf(after, d).find(candidate => group.every(id => candidate.panels.includes(id)));
    const old = rowsOf(before, d).find(candidate => group.every(id => candidate.panels.includes(id)));
    if (!r || !old || !r.shared || r.panels.join() !== old.panels.join()) continue;
    const pendingPref = r.pref !== undefined && newPref(r.panels, seenOf(before), d);
    const base = fit(remembered, vis, r.min);
    expect(r.px, `${label}: row ${r.panels.join('+')} changed shared membership while unmeasured and is sized at the first measurement`)
      .toBe(pendingPref ? Math.max(base, fit(r.pref!, vis, r.min)) : base);
  }
}

function checkStep(before: Session, after: Session, d0: Decl, d: Decl, vis: number | null, current: Step, label: string, sized: boolean, pending: string[][], placed: ReadonlySet<string>) {
  const B = rowsOf(before.state, d0);
  const A = rowsOf(after.state, d, layoutIds(after.state).includes('x') && !layoutIds(before.state).includes('x'));
  const commands = current.k === 'cmd' ? current.commands : [];
  const single = commands.length <= 1;
  const replacing = after.state !== before.state && commands.some(cmd => REPLACING.has(cmd.type));
  const subjects = new Set(commands.flatMap(subjectsOf));
  const resized = commands.flatMap(cmd => resizeIndex(cmd) ?? []);
  const seenBefore = seenOf(before.state);
  const memBefore = mem(before.state);
  // A switch back to Stack returns the rows the user left (#4493) instead of allocating them again.
  const { otherMode } = before.state;
  const keptRows = commands[0]?.type === 'mode' && otherMode && restoresKept(before.state, placed)
    ? rowsOf({ ...before.state, layout: otherMode.layout }, d) : [];
  const beforeIds = new Set(layoutIds(before.state));
  const afterIds = new Set(layoutIds(after.state));
  const arrived = [...afterIds].filter(id => !beforeIds.has(id));
  const keptIds = new Set(keptRows.flatMap(row => row.panels));
  // A catalog departure with no arrival in the same transition re-sizes every shared row (pinned rule, K7b R5-1).
  const departure = current.k === 'declare' && before.state.layout.mode === 'stack' && [...beforeIds].some(id => !catalog(d).includes(id));
  const drawnBefore = vis === null ? before.state.layout : layoutForDisplay(before.state, ctxOf(d0, vis), null);
  const projected = drawnBefore.mode === 'stack' ? drawnBefore.rows.map(({ px: value }) => value) : [];
  const hadRecord = (id: string) => before.state.panels?.[id]?.slot !== undefined || (before.state.memory?.departures ?? []).some(record => record.panelId === id);

  if (law('S0') && commands.some(cmd => cmd.type === 'reset') && single) expect(mem(after.state), `${label}: reset clears remembered height`).toBeUndefined();
  // S1 (O1): memory changes only by a user resize of a shared row, a bounded declared raise, or the reset.
  if (law('S1') && mem(after.state) !== memBefore) {
    const byResize = resized.some(index => A[index]?.shared === true) || (!single && resized.length > 0);
    const cleared = commands.some(cmd => cmd.type === 'reset');
    const byRaise = vis !== null && memBefore !== undefined && A.some(r => r.shared && r.pref !== undefined && newPref(r.panels, seenBefore, d)
      && r.px === mem(after.state) && r.px === fit(r.pref, vis, r.min));
    expect(byResize || cleared || byRaise, `${label}: memory ${memBefore} -> ${mem(after.state)} without a writer`).toBe(true);
  }
  // S2: a preference is recorded only by a measured pass or by a replacement, and always as the whole declaration.
  if (law('S2') && JSON.stringify(seenOf(after.state)) !== JSON.stringify(seenBefore)) {
    expect(vis !== null || replacing, `${label}: preference recorded without measurement`).toBe(true);
    expect(seenOf(after.state), `${label}: recorded preferences`).toEqual(recordedPrefs(seenBefore, d));
  }
  if (after.state.layout.mode !== 'stack') return;
  if (after.state === before.state) return;
  // S2r: a replacement allocates from the current declarations, so it records them whether or not the viewport is known (P2).
  // An unmeasured return of the kept rows allocates nothing, so it may leave the declarations for the first measurement.
  if (law('S2r') && single && replacing && (vis !== null || !keptRows.length)) expect(seenOf(after.state), `${label}: a replacement consumes the declarations`).toEqual(recordedPrefs(seenBefore, d));
  // Activation, maximize, restore and the shell commands return before any sizing pass.
  const pureActivation = !sized;
  const first = commands[0];
  const measuresBeforeEditing = first?.type === 'move' || first?.type === 'split' || first?.type === 'moveBelow'
    || (first?.type === 'engineEdit' && (first.edit.kind === 'drop' || first.edit.kind === 'structure'));

  A.forEach((r, index) => {
    const moved = r.panels.some(id => subjects.has(id) || arrived.includes(id));
    const predecessors = B.filter(b => b.panels.some(id => !subjects.has(id) && r.panels.includes(id)));
    // One row may become two when its node collapses into a column; the engine divides its px then.
    const undivided = predecessors.length === 1 && A.filter(other => predecessors[0]!.panels.some(id => !subjects.has(id) && other.panels.includes(id))).length === 1;
    const predecessor = undivided ? predecessors[0] : undefined;
    let kept = predecessor?.px;
    // Structural edits inherit from a layout measured before the moved panels leave their old rows.
    if (kept !== undefined && predecessor?.pref !== undefined && measuresBeforeEditing && vis !== null
      && newPref(predecessor.panels, seenBefore, d0)) {
      kept = Math.max(kept, fit(predecessor.pref, vis, predecessor.min));
    }
    const userResize = resized.includes(index);
    const memberArrivals = arrived.filter(id => r.panels.includes(id) && members(d).includes(id));
    const marks = r.shared && memBefore !== undefined && before.state.layout.mode === 'stack' && (departure || memberArrivals.length > 0);
    const mixed = departure && arrived.length > 0;
    const besideReturn = arrived.some(id => !members(d).includes(id) && hadRecord(id));
    const uncertainMark = (!departure && memberArrivals.some(hadRecord)) || (marks && current.k !== 'declare') || (marks && (mixed || besideReturn));
    const pendingPref = vis !== null && r.pref !== undefined && newPref(r.panels, seenBefore, d);
    const raiseTo = (base: number) => pendingPref ? Math.max(base, fit(r.pref!, vis!, r.min)) : base;

    // S3 (F1): a measured pass that consumes a new preference leaves the row at least at the bounded preferred height.
    if (law('S3') && vis !== null && !replacing && !pureActivation && r.px !== undefined && pendingPref
      && JSON.stringify(seenOf(after.state)) === JSON.stringify(recordedPrefs(seenBefore, d))) {
      expect(r.px, `${label}: row ${r.panels.join('+')} consumed a new preference without the raise`).toBeGreaterThanOrEqual(fit(r.pref!, vis, r.min));
    }
    // S6 (O4, F3, marks): a row with one surviving predecessor keeps its px unless it is marked, raised or resized.
    if (single && !replacing && kept !== undefined && !userResize && !uncertainMark && !pureActivation) {
      if (!marks) {
        // S6k (O4, F3): only the row whose shared membership changed is sized again.
        if (law('S6k')) expect(r.px, `${label}: retained height for ${r.panels.join('+')}`).toBe(raiseTo(keep(kept, r.min)));
      } else if (keep(kept, r.min) === keep(memBefore!, r.min)) {
        // S6x: a row that already holds its remembered height keeps it; the visible bound limits a newly applied height.
        if (law('S6x')) expect(r.px, `${label}: row ${r.panels.join('+')} already holds its remembered height`).toBe(raiseTo(keep(kept, r.min)));
      } else if (vis !== null) {
        // S6m: a marked row takes its remembered height within the visible height, then the raise.
        if (law('S6m')) expect(r.px, `${label}: marked row ${r.panels.join('+')} takes its remembered height within the visible height`).toBe(raiseTo(fit(memBefore!, vis, r.min)));
      } else {
        // S6p: without a viewport the marked row gives up its px and waits.
        if (law('S6p')) expect(r.px, `${label}: marked row ${r.panels.join('+')} waits for the first measurement`).toBeUndefined();
        pending.push(r.panels);
      }
    }
    // S13: a member that arrives while a returning panel holds a place beside the declaration gets a new 360 row (reserved), not memory.
    const reservedBy = current.k === 'declare' ? arrived.find(id => !members(d).includes(id) && hadRecord(id)
      && A.some(other => other.panels.includes(id) && !other.panels.includes('main') && other.panels.some(member => members(d).includes(member)))) : undefined;
    if (law('S13') && reservedBy !== undefined && r.shared && memberArrivals.length > 0 && !memberArrivals.some(hadRecord) && !departure) {
      expect(r.px, `${label}: reserved arrival ${r.panels.join('+')}`).toBe(raiseTo(keep(NEW, r.min)));
    }
    // S12 (RECHECK7): a row an edit created is a new row: preferred height or 360 within the visible height, never memory or a donor's px.
    const createdBy = single && first && (first.type === 'move' || first.type === 'split'
      || (first.type === 'moveBelow' && (B.find(b => b.panels.includes(first.panelId))?.panels.length ?? 0) > 1)
      || (first.type === 'engineEdit' && first.edit.kind === 'drop' && !first.edit.whole)) ? subjectsOf(first)[0] : undefined;
    if (law('S12') && createdBy !== undefined && before.state.layout.mode === 'stack' && r.panels.length === 1 && r.panels[0] === createdBy) {
      if (vis !== null) expect(r.px, `${label}: created row ${createdBy}`).toBe(fit(r.pref ?? NEW, vis, r.min));
      else expect(r.px, `${label}: created row ${createdBy} without a viewport`).toBe(r.shared && memBefore !== undefined ? keep(r.pref ?? NEW, r.min) : undefined);
    }
    // S7: a replacement allocates a shared row from its remembered height and consumes the declarations (P2). A returned row keeps
    // its stored px, taller than the visible height included, raised only by a new preference.
    const keptPx = keptRows.find(row => row.panels.join() === r.panels.join())?.px;
    if (law('S7') && single && replacing && vis !== null && r.shared && memBefore !== undefined && !commands.some(cmd => cmd.type === 'reset')
      && (commands[0]!.type !== 'mode' || before.state.layout.mode === 'fit')) {
      expect(r.px, `${label}: live allocation uses bounded memory, a returned row its own height`)
        .toBe(keptPx === undefined ? fit(memBefore, vis, r.min) : raiseTo(keptPx));
    }
    if (r.px === undefined) return;
    // An edit starts from the measured layout, so an automatic or pending row hands on the height it was drawn at (D3).
    const drawn = (b: Row) => b.px ?? projected[B.indexOf(b)];
    const inherited = !replacing && B.some(b => drawn(b) !== undefined && keep(drawn(b)!, r.min) === r.px && (b.panels.some(id => r.panels.includes(id)) || (b.shared && r.shared)));
    const constant = moved && r.px === keep(r.pref ?? NEW, r.min);
    // A panel that returns to its recorded place brings the row height its departure record holds (placement memory).
    const returned = r.panels.some(id => arrived.includes(id) && hadRecord(id));
    // A row returned from the kept Stack layout brings the height it was left with (#4493). Only the row descending from that kept row
    // may claim it: both hold the same panels, apart from those that have left or arrived since.
    const lineage = r.panels.filter(id => keptIds.has(id)).sort().join();
    const fromKept = lineage !== '' && keptRows.some(b => b.px !== undefined && keep(b.px, r.min) === r.px
      && b.panels.filter(id => afterIds.has(id)).sort().join() === lineage);
    // The engine divides a row's px when the row's node collapses into several rows; the floor may then apply.
    const divided = !replacing && !undivided && predecessors.some(b => drawn(b) !== undefined && (r.px! <= drawn(b)! || r.px === r.min));
    if (vis === null) {
      // S4 (O3 at ⊥): without a viewport nothing is sized; only a constant for a created or reserved row.
      if (law('S4')) expect(inherited || divided || returned || userResize || constant || fromKept || !single, `${label}: row ${r.panels.join('+')} got ${r.px}px without a viewport`).toBe(true);
      return;
    }
    // S5 (O3 live): a newly assigned px never exceeds the visible height.
    if (law('S5') && r.px > Math.max(r.min, vis)) {
      expect(inherited || divided || returned || userResize || fromKept || !single, `${label}: row ${r.panels.join('+')} assigned ${r.px}px above the ${vis}px viewport`).toBe(true);
    }
  });
  // S8 (O6): with a viewport, a sizing transition leaves no row pending.
  if (law('S8') && vis !== null && !pureActivation) {
    expect(A.every(r => r.px !== undefined) || automaticRows(after.state, specOf(d)), `${label}: unsized row with a known viewport`).toBe(true);
  }
  // S9: a measured sizing pass is idempotent.
  if (law('S9') && vis !== null && !pureActivation) {
    expect(applyCommand(after.state, { type: 'stage' }, ctxOf(d, vis)), `${label}: a second measured pass changes the state`).toBe(after.state);
  }
}

function expectedCaps(run: Run, before: Session, after: Session, d0: Decl, current: Step): (boolean | undefined)[] {
  const B = rowsOf(before.state, d0);
  const A = rowsOf(after.state, run.d);
  const commands = current.k === 'cmd' ? current.commands : [];
  // Even when the stored arrangement stays the same object (#3660).
  const replacing = commands.some(cmd => cmd.type === 'preset' || cmd.type === 'reset');
  const subjects = new Set(commands.flatMap(subjectsOf));
  const resized = commands.flatMap(cmd => resizeIndex(cmd) ?? []);
  if (after.state.layout.mode !== 'stack') return [];
  // A switch into Stack caps the rows taller than the visible height at that moment (#4493).
  if (before.state.layout.mode === 'fit' && commands.some(cmd => cmd.type === 'mode') && run.vis !== null) {
    const visible = run.capVis = run.vis;
    return A.map(r => r.px !== undefined && r.px > visible);
  }
  if (commands.length > 1) return A.map(r => r.px === undefined || r.px <= run.capVis ? false : undefined);
  return A.map((r, index) => {
    const created = r.panels.length === 1 && subjects.has(r.panels[0]!);
    if (replacing || r.px === undefined) return false;
    if (resized.includes(index)) return false;
    if (created) return r.px <= run.capVis ? false : undefined;
    const residents = r.panels.filter(id => !subjects.has(id));
    const donors = B.flatMap((previous, old) => previous.px === r.px && previous.panels.some(id => residents.includes(id)) ? [old] : []);
    // A divided row has several heirs; which one keeps the cap is not part of the contract.
    const heirs = donors.length === 1 ? A.filter(other => B[donors[0]!]!.panels.some(id => !subjects.has(id) && other.panels.includes(id))).length : 0;
    if (heirs === 1 && run.capped.length === B.length) return run.capped[donors[0]!];
    if (r.px <= run.capVis) return false;
    return undefined;
  });
}

function runSteps(s0: Stored, d0: Decl, v1: number | null, v2: number, steps: Step[]) {
  checkOpening(storedState(s0), d0, v1 ?? v2, v2, 'open');
  const first = openSession(storedState(s0), d0, v1);
  const run: Run = { s: first, d: d0, vis: v1, capVis: v1 ?? 0, capped: v1 === null ? [] : rowsOf(first.state, d0).map(r => first.opened.hasStoredState && r.px !== undefined && r.px > v1), pending: [], placed: new Set() };
  const settleNow = (label: string) => {
    if (run.s.settled || run.s.state.layout.mode !== 'stack' || run.vis === null) return;
    const untouched = run.s.state === run.s.opened.state;
    const previous = run.s;
    run.s = settle(run.s, run.d, run.vis);
    checkPending(run.pending, previous.state, run.s.state, run.d, run.vis, label);
    const waited = run.pending.flat();
    run.pending = [];
    run.capVis = run.vis;
    const rows = rowsOf(run.s.state, run.d);
    run.capped = rows.map(r => r.px === undefined || r.px <= run.vis! || !previous.opened.hasStoredState ? false : untouched ? true : undefined);
    // S10 (F2): the first measurement sizes what the unmeasured steps left pending and changes nothing else.
    if (law('S10')) {
      const B = rowsOf(previous.state, run.d);
      rows.forEach((r, index) => {
        const old = B[index];
        if (!old || old.panels.join() !== r.panels.join()) return;
        const pendingPref = r.pref !== undefined && newPref(r.panels, seenOf(previous.state), run.d);
        const raiseTo = (base: number) => pendingPref ? Math.max(base, fit(r.pref!, run.vis!, r.min)) : base;
        if (r.panels.some(id => waited.includes(id))) return;
        if (old.px !== undefined) expect(r.px, `${label}: settle keeps ${r.panels.join('+')}`).toBe(raiseTo(keep(old.px, r.min)));
        else if (r.px !== undefined && r.shared && mem(previous.state) !== undefined && previous.opened.hasStoredState) {
          expect(r.px, `${label}: settle sizes pending ${r.panels.join('+')} from memory`).toBe(raiseTo(fit(mem(previous.state)!, run.vis!, r.min)));
        } else if (r.px !== undefined) expect(r.px, `${label}: settle bounds ${r.panels.join('+')}`).toBeLessThanOrEqual(Math.max(r.min, run.vis!));
      });
      expect(rows.every(r => r.px !== undefined) || automaticRows(run.s.state, specOf(run.d)), `${label}: settle leaves a row unsized`).toBe(true);
    }
    if (law('O5')) checkDisplay(run.s, run.d, run.vis, run.capVis, run.capped, `${label} settle`);
  };
  steps.forEach((generated, at) => {
    let current = generated;
    const label = `step ${at} ${JSON.stringify(current)} vis=${run.vis}`;
    if (current.k === 'viewport') {
      run.vis = current.vis;
      settleNow(label);
      if (law('O5')) checkDisplay(run.s, run.d, run.vis, run.capVis, run.capped, label);
      return;
    }
    if (current.k === 'reopen') {
      const projected = current.scoped ? filterScopedPreferredSeen(run.s.state, catalog(run.d)) : run.s.state;
      const bytes = JSON.parse(JSON.stringify(projected));
      checkOpening(bytes, run.d, current.vis ?? current.v2, current.v2, label);
      run.vis = current.vis;
      run.s = openSession(bytes, run.d, run.vis);
      run.capVis = run.vis ?? 0;
      run.capped = run.vis === null ? [] : rowsOf(run.s.state, run.d).map(r => run.s.opened.hasStoredState && r.px !== undefined && r.px > run.vis!);
      run.pending = [];
      return;
    }
    const before = run.s;
    const dBefore = run.d;
    const placed = run.placed;
    let sized = true;
    if (current.k === 'declare') {
      run.d = applyChange(run.d, current.change);
      run.s = declareSession(run.s, run.d, run.vis);
    } else {
      const resolved = current.commands.reduce<{ state: WorkspaceState; list: Command[]; sized: boolean }>((acc, cmd) => {
        const next = resolve(cmd, acc.state);
        if (!next) return acc;
        const state = applyCommand(acc.state, next, ctxOf(run.d, run.vis));
        run.placed = placedAfter(run.placed, acc.state, state, next);
        return { state, list: [...acc.list, next], sized: state === acc.state ? acc.sized : !UNSIZED.has(next.type) && !(next.type === 'engineEdit' && next.edit.kind === 'activate') };
      }, { state: run.s.state, list: [], sized: false });
      if (!resolved.list.length) return;
      sized = resolved.sized;
      run.s = dispatchSession(run.s, resolved.list, run.d, run.vis);
      current = { k: 'cmd', commands: resolved.list };
    }
    // Pending marks survive declaration steps only; the first measured sizing pass must apply them.
    if (run.vis !== null && sized && run.s.state !== before.state) { checkPending(run.pending, before.state, run.s.state, run.d, run.vis, label); run.pending = []; }
    else if (current.k !== 'declare' && run.s.state !== before.state) run.pending = [];
    checkStep(before, run.s, dBefore, run.d, run.vis, current, label, sized, run.pending, placed);
    const caps = expectedCaps(run, before, run.s, dBefore, current);
    if (run.s.state.layout.mode !== 'stack') { if (law('O5')) expect(run.s.caps, `${label}: cap ends on leaving stack`).toBeNull(); }
    else if (law('O5') && run.s.settled) checkDisplay(run.s, run.d, run.vis, run.capVis, caps, label);
    run.capped = caps;
    settleNow(label);
  });
}

// ---- examples: every reported case, in the step format ---------------------------------------------------------
const none: Decl = { peer: false, third: false, extra: false, low: false, split: false, stackPreset: false, returnSlot: false, prefs: {}, minimum: 200 };
const pair: Decl = { ...none, peer: true };
const base: Stored = { variant: 'pair', mode: 'stack', primaryPx: 400, secondPx: 400, thirdPx: undefined, mem: 840, seen: {} };
const one: Stored = { ...base, variant: 'single' };
const cmd = (...commands: Cmd[]): Step => ({ k: 'cmd', commands });
const declare = (value: Partial<Decl>): Step => ({ k: 'declare', change: value });
const viewport = (vis: number | null): Step => ({ k: 'viewport', vis });
const preset = cmd({ type: 'preset', id: 'wide' });
const fitMode = cmd({ type: 'mode', mode: 'fit' });
const stackMode = cmd({ type: 'mode', mode: 'stack' });
const reopen = (vis: number | null, v2: number): Step => ({ k: 'reopen', vis, scoped: false, v2 });
const topDrop = cmd({ type: 'engineEdit', edit: { kind: 'drop', panels: ['peer'], whole: false, target: { panelId: 'main', position: 'top' } } } as Cmd);
export const examples: Record<string, [Stored, Decl, number | null, number, Step[]]> = {
  // #3660: a reset to the arrangement already stored still ends the opening cap.
  'reset ends the cap of an unchanged arrangement': [{ ...one, variant: 'absent' }, { ...none, prefs: { main: 480 } }, 899, 899,
    [cmd({ type: 'reset' }), reopen(300, 300), viewport(899), cmd({ type: 'reset' })]],
  // R6-1: one bad px drops every px; memory restores the shared row canonically, cold and measured.
  'R6-1 measured': [{ ...base, secondPx: 'bad' }, pair, 600, 1000, [cmd({ type: 'activate', panelId: 'tab' }), reopen(1000, 600)]],
  'R6-1 cold': [{ ...base, secondPx: 'bad' }, pair, null, 1000, [viewport(600), cmd({ type: 'activate', panelId: 'tab' }), reopen(1000, 600)]],
  // R6-2: the destination keeps its cap on a move; a resize to the canonical px releases it.
  'R6-2 center': [{ ...base, secondPx: 840 }, pair, 600, 1000, [cmd({ type: 'move', panelId: 'tab', target: { panelId: 'detail', position: 'center' } })]],
  'R6-2 top': [{ ...base, secondPx: 840 }, pair, 600, 1000, [topDrop]],
  'R6-2 resize': [{ ...base, secondPx: 840 }, pair, 600, 1000, [viewport(1000), cmd({ type: 'resizeRow', index: 1, px: 840 })]],
  // RECHECK7: a split creates a row with its own height.
  'RECHECK7 moveBelow': [base, pair, 600, 1000, [cmd({ type: 'moveBelow', panelId: 'peer' })]],
  'RECHECK7 top drop': [{ ...base, secondPx: 840 }, pair, 600, 1000, [topDrop]],
  // RECHECK8: a bounded stack entry or an omitted px never writes memory.
  'RECHECK8 entry': [{ ...base, secondPx: 840 }, pair, 600, 1000, [fitMode, stackMode, declare({ peer: false }), viewport(1000), declare({ peer: true })]],
  'RECHECK8 omitted': [{ ...base, secondPx: undefined }, pair, 600, 1000, [cmd({ type: 'activate', panelId: 'tab' }), reopen(1000, 600)]],
  // RECHECK9: the ordinary arrival settles the final shared-row membership.
  'RECHECK9': [{ ...base, variant: 'gone', secondPx: undefined }, { ...none, extra: true }, 600, 1000, [cmd({ type: 'activate', panelId: 'tab' }), reopen(1000, 600)]],
  // RECHECK10 (P1, P1b, P2): a preset and a stackPreset re-entry allocate live; the raise is bounded.
  'RECHECK10 preset': [base, pair, 600, 1000, [preset]],
  'RECHECK10 stackPreset': [{ ...base, secondPx: 840 }, { ...pair, stackPreset: true }, 1000, 600, [fitMode, viewport(600), stackMode]],
  'RECHECK10 raise': [{ ...base, mem: 500 }, { ...pair, stackPreset: true }, 600, 1000, [fitMode, declare({ prefs: { detail: 900 } }), stackMode]],
  // P3-P5: departure, arrival and a pending preference under an unknown viewport.
  'P3': [base, pair, 600, 1000, [preset, declare({ peer: false })]],
  'P4': [one, none, 600, 1000, [declare({ peer: true })]],
  'P5': [{ ...base, mem: 500 }, pair, 600, 1000, [viewport(null), declare({ prefs: { detail: 900 } }), cmd({ type: 'hide', panelId: 'tab' }), viewport(600), cmd({ type: 'stage' })]],
  // RECHECK11 F1: an arrival into a fixed shared row with a new preference raises it.
  'F1': [{ ...one, secondPx: 500, mem: 500 }, { ...none, prefs: { peer: 900 } }, 600, 1000, [declare({ peer: true })]],
  // RECHECK11 F2: a shared arrival before the first measurement is sized at that measurement.
  'F2': [one, none, null, 1000, [declare({ peer: true }), viewport(600)]],
  // RECHECK11 F3: an arrival leaves the separate row of the same declaration alone.
  'F3': [{ ...base, secondPx: 600 }, pair, 600, 1000, [cmd({ type: 'moveBelow', panelId: 'peer' }), declare({ third: true })]],
  // The same through a departure, and a row already at its remembered height under an opening cap.
  'F2 departure': [base, pair, null, 1000, [declare({ peer: false }), viewport(600)]],
  // A member arrives while a returning panel takes back its place inside the declaration's row: the arrival is a new 360 row.
  'reserved': [{ ...base, secondPx: 500, mem: 840 }, { ...pair, extra: true, returnSlot: true }, 1000, 600,
    [cmd({ type: 'move', panelId: 'extra', target: { panelId: 'detail', position: 'left' } }), declare({ extra: false }), declare({ extra: true, third: true })]],
  // Cap lineage: the row a panel came from outranks another row of the same declaration (found by the generator at 27,364 runs).
  'lineage tie': [{ variant: 'apart', mode: 'stack', primaryPx: 'bad', secondPx: 200, thirdPx: 200, mem: undefined, seen: {} },
    { ...pair, third: true, low: true, minimum: 700 }, 361, 300, [declare({ third: false, prefs: { peer: 900 } })]],
  'X at memory': [{ ...base, secondPx: 840 }, pair, 600, 1000, [declare({ peer: false }), reopen(1000, 600)]],
};
it.each(Object.entries(examples))('example %s', (_name, scenario) => {
  runSteps(...scenario);
});

it('row heights: session laws over every height event', () => {
  fc.assert(fc.property(stored, decl, fc.option(visible, { nil: null }), visible, fc.array(step, { maxLength: 30 }), runSteps),
    { seed: 3548, numRuns: 5000 });
}, 60_000);
