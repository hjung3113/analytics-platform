// Extended row-height property (advisor prototype, second pass).
// Session model = what PanelWorkspace does around the pure functions:
//   open (read at the current viewport state) -> [steps] -> a measured render ends what waits for the area -> [steps]
// A stored height never depends on the visible height (`rowHeights.laws` compares histories and checks how high a row is drawn).
// Laws carry an id; A3548_LAWS=S3,S6 asserts only those (used to shrink HEAD to one finding at a time).
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { automaticRows, layoutForDisplay } from '../rows';
import { applyWorkspaceCommands, filterScopedPreferredSeen, openScope, reconcileWorkspaceDeclaration, settleWaitingRows, type ScopeOpening } from '../scope';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';
import { drawnAt } from './rowHeightLimits';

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
  extraSplit?: boolean;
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
    panelSplits: {
      ...(d.split ? { x: { before: 'detail', share: 300_000 } } : {}),
      ...(d.extraSplit ? { extra: { before: 'detail', share: 500_000 } } : {}),
    },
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

const tracksOf = (node: Node): string[][] =>
  (node.type === 'branch' && node.dir === 'row' ? node.children : [node]).map(panelsOf);
const ownTracks = (tracks: string[][], d: Decl, recorded: string[] = []) => {
  const declared = [...members(d), ...recorded];
  if (tracks.some(track => track.includes('detail'))) {
    if (d.split) declared.push('x');
    if (d.extra && d.extraSplit) declared.push('extra');
  }
  return tracks.filter(track => track.some(id => declared.includes(id)));
};
const oneToOne = (own: string[][], before: string[][], after: string[][]) => own.every(track => {
  const panels = new Set(track);
  const [match, ...others] = after.filter(other => other.some(id => panels.has(id)));
  return match !== undefined && !others.length && before.every(other => other === track || !other.some(id => match.includes(id)));
});

type Row = { panels: string[]; tracks: string[][]; px: number | undefined; shared: boolean; min: number; pref: number | undefined };
/** `justSplit`: the sizing pass includes a newly declared split in its shared row. */
function rowsOf(state: WorkspaceState, d: Decl, justSplit = false): Row[] {
  if (state.layout.mode !== 'stack') return [];
  const declared = justSplit ? [...members(d), 'x'] : members(d);
  return state.layout.rows.map(({ node, px }) => {
    const n = node as Node;
    const groups = n.type === 'branch' && n.dir === 'row' ? n.children : [n];
    const single = groups.every(child => child.type === 'group' && child.panels.length === 1);
    const panels = panelsOf(n);
    return { panels, tracks: tracksOf(n), px, shared: single && panels.every(id => declared.includes(id)) && panels.some(id => id !== 'x'), min: minimumFor(panels, d), pref: preferredFor(panels, d) };
  });
}
const layoutIds = (state: WorkspaceState): string[] => state.layout.mode === 'stack'
  ? state.layout.rows.flatMap(({ node }) => panelsOf(node as Node)) : panelsOf(state.layout.root as Node);
const mem = (state: WorkspaceState) => state.sharedRows?.details?.height;
const keep = (px: number, min = MIN) => Math.max(min, Math.min(px, 1_000_000));
const seenOf = (state: WorkspaceState) => state.preferredSeen ?? {};
/** A recording takes the declaration of every panel with a sized Stack row in `after`, or with one kept by the undo record. The others keep the entry they had. */
const recordedPrefs = (seen: Record<string, number>, d: Decl, after: WorkspaceState, cleared?: ReadonlySet<string>) => {
  const answered = after.layout.mode === 'stack'
    ? [...after.layout.rows.flatMap(({ node, px }) => px === undefined ? [] : panelsOf(node as Node)), ...after.hiddenLayout?.hidden ?? []]
    : [];
  const kept = Object.entries(seen).filter(([id]) => !cleared?.has(id) && (!catalog(d).includes(id) || declaredPrefs(d)[id] !== undefined));
  return { ...Object.fromEntries(kept), ...Object.fromEntries(Object.entries(declaredPrefs(d)).filter(([id]) => answered.includes(id))) };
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
type Session = { state: WorkspaceState; opened: ScopeOpening };
function settle(s: Session, d: Decl, vis: number | null): Session {
  return vis === null ? s : settleWaitingRows(s, { spec: specOf(d), viewport: measured(vis) });
}
function read(input: unknown, d: Decl, vis: number | null): Session {
  const opened = openScope(ctxOf(d, vis), input === undefined ? null : structuredClone(input));
  return { state: opened.state, opened };
}
const openSession = (input: unknown, d: Decl, vis: number | null) => settle(read(input, d, vis), d, vis);
function declareSession(s: Session, before: Decl, d: Decl, vis: number | null): Session {
  const previous = specOf(before);
  return reconcileWorkspaceDeclaration(s, { followsDefault: false, seen: s.state.layout, rowMinimum: previous.rowMinimum, rowPlacement: previous }, ctxOf(d, vis));
}
function dispatchSession(s: Session, commands: Command[], d: Decl, vis: number | null): Session {
  return { ...s, state: applyWorkspaceCommands(s.state, commands, ctxOf(d, vis)) };
}
/** The heights the rows are drawn at while `vis` px can be seen. */
function drawnRows(s: Session, d: Decl, vis: number): (number | undefined)[] {
  const display = layoutForDisplay(s.state, ctxOf(d, vis), vis);
  return display.mode === 'stack' ? display.rows.map(({ px }) => px) : [];
}

// ---- stored bytes ------------------------------------------------------------------------------------------
type Px = number | 'bad' | undefined;
type Stored = {
  variant: 'absent' | 'broken' | 'empty' | 'none' | 'pair' | 'single' | 'gone' | 'triple' | 'apart' | 'tabbed' | 'placed'; mode: 'stack' | 'fit';
  primaryPx: Px; secondPx: Px; thirdPx: Px; mem: number | undefined; seen: Partial<Record<'detail' | 'peer', number>>;
  widthAndMark?: boolean;
};
function storedState(s: Stored): unknown {
  if (s.variant === 'absent') return undefined;
  if (s.variant === 'broken') return { version: 2, preset: 'base', layout: { mode: 'stack', rows: 7 } };
  if (s.variant === 'empty') return { version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: { type: 'group', panels: [], active: '' }, px: 400 }] } };
  const px = (value: Px) => value === undefined ? {} : { px: value === 'bad' ? -5 : value };
  const lower: [Node, Px][] = s.variant === 'pair' ? [[row(g('detail'), g('peer')), s.secondPx]]
    : s.variant === 'single' ? [[g('detail'), s.secondPx]]
    : s.variant === 'gone' ? [[row(g('detail'), g('gone')), s.secondPx]]
    : s.variant === 'tabbed' ? [[g('detail', 'peer'), s.secondPx]]
    : s.variant === 'placed' ? [[row(g('detail'), g('extra')), s.secondPx]]
    : s.variant === 'triple' ? [[row(g('detail'), g('peer'), g('third')), s.secondPx]]
    : s.variant === 'apart' ? [[g('detail'), s.secondPx], [g('peer'), s.thirdPx]] : [];
  const rows = [{ node: g('main', 'tab'), ...px(s.primaryPx) }, ...lower.map(([node, value]) => ({ node, ...px(value) }))];
  const seen = Object.fromEntries(Object.entries(s.seen).filter(([, value]) => value !== undefined));
  const widths = s.variant === 'gone' ? { detail: 500_000, gone: 500_000 }
    : s.variant === 'placed' && s.widthAndMark ? { detail: 500_000, extra: 500_000 } : undefined;
  const marked = s.variant === 'placed' ? ['extra'] : s.variant === 'gone' && s.widthAndMark ? ['gone'] : undefined;
  return {
    version: 2, preset: 'base',
    layout: s.mode === 'stack' ? { mode: 'stack', rows }
      : { mode: 'fit', root: rows.length === 1 ? rows[0]!.node : { type: 'branch', dir: 'column', sizes: rows.map(() => 1), children: rows.map(({ node }) => node) } },
    ...(s.mem === undefined ? {} : { sharedRows: { details: { height: s.mem, ...(widths ? { widths } : {}) } } }),
    ...(marked ? { memory: { marked } } : {}),
    ...(Object.keys(seen).length ? { preferredSeen: seen } : {}),
  };
}

// ---- O2: an opening keeps every value that has a stored source, whatever the viewport or the measurement timing.
function checkOpening(input: unknown, d: Decl, v1: number, v2: number, label: string, expected?: [string[], number][]) {
  const saved = input as undefined | { layout: { mode: string; rows?: { node: Node; px?: number }[] } } & Pick<WorkspaceState, 'sharedRows' | 'preferredSeen' | 'memory'>;
  const coldFirst = settle(read(input, d, null), d, v1);
  const baselineRows = rowsOf(coldFirst.state, d);
  const storedRows = saved?.layout.mode === 'stack' && Array.isArray(saved.layout.rows) ? saved.layout.rows : [];
  const validPx = storedRows.every(({ px }) => px === undefined || (Number.isFinite(px) && px > 0));
  const remembered = saved?.sharedRows?.details?.height;
  const raise = saved !== undefined && newPref(catalog(d), saved.preferredSeen ?? {}, d);
  const savedIds = storedRows.flatMap(({ node }) => panelsOf(node));
  const arrivingTabs = ['tab', 'extra'].filter(id => !savedIds.includes(id));
  const recorded = Object.keys(saved?.sharedRows?.details?.widths ?? {})
    .filter(id => !catalog(d).includes(id) && !saved?.memory?.marked?.includes(id));
  const priorRows = storedRows.map(({ node, px }) => {
    const tracks = tracksOf(node);
    return { tracks, own: ownTracks(tracks, d, recorded), px };
  });
  for (const [opening, visible] of [
    [coldFirst, v1], [openSession(input, d, v1), v1],
    [settle(read(input, d, null), d, v2), v2], [openSession(input, d, v2), v2],
  ] as const) {
    const rows = rowsOf(opening.state, d);
    if (expected) {
      expect(rows.map(r => [r.panels, r.px]), label).toEqual(expected);
      expect(drawnRows(opening, d, visible), label).toEqual(expected.map(([panels, px]) => drawnAt({ px, limit: () => visible }, minimumFor(panels, d), visible)));
    }
    if (law('O2')) expect(rows.map(r => r.panels), `${label} membership`).toEqual(baselineRows.map(r => r.panels));
    if (!raise && storedRows.length && law('O2')) {
      expect(mem(opening.state), `${label} opening must not write memory`).toBe(remembered);
      rows.forEach((r, index) => {
        const overlapping = validPx ? storedRows.filter(({ node, px }) => px !== undefined && panelsOf(node).some(id => r.panels.includes(id))) : [];
        const exact = overlapping.find(({ node }) => {
          const ids = panelsOf(node);
          return ids.length === r.panels.length && ids.every(id => r.panels.includes(id));
        });
        const own = ownTracks(r.tracks, d);
        const shared = own.length === r.tracks.length;
        const sibling = rows.some(other => other !== r && ownTracks(other.tracks, d).length === other.tracks.length);
        const storedPx = validPx ? priorRows.find(prior => prior.px !== undefined && (
          oneToOne(own, r.tracks, prior.tracks) && oneToOne(prior.own, prior.tracks, r.tracks)
          || sibling && prior.own.some(track => track.some(id => r.panels.includes(id)))
        ))?.px : undefined;
        // Sizing a row without a stored height still follows the initial placement.
        const initialShared = shared && r.tracks.every(track => track.filter(id => !arrivingTabs.includes(id)).length === 1);
        if (shared && remembered !== undefined && (storedPx !== undefined || overlapping.length || initialShared)) {
          expect(r.px, `${label}: shared row ${r.panels.join('+')} uses its stored height or memory`).toBe(keep(storedPx ?? remembered, r.min));
        } else if (exact) {
          expect(r.px, `${label}: exact stored row keeps its px`).toBe(keep(exact.px!, r.min));
        } else if (overlapping.length) {
          expect(r.px, `${label}: row ${r.panels.join('+')} depends on the opening viewport`).toBe(baselineRows[index]!.px);
        } else if (r.px !== undefined) {
          expect(drawnRows(opening, d, visible)[index], `${label}: new row with no stored source`).toBeLessThanOrEqual(Math.max(r.min, visible));
        }
      });
    }
    // O5: an opening draws every row it has a height for within the visible height.
    if (law('O5') && opening.opened.hasStoredState) rows.forEach((r, index) => {
      if (r.px !== undefined) expect(drawnRows(opening, d, visible)[index], `${label}: display for ${r.panels.join('+')}`).toBe(keep(Math.min(r.px, visible), r.min));
    });
  }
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
  variant: fc.constantFrom('absent', 'broken', 'empty', 'none', 'pair', 'pair', 'single', 'single', 'gone', 'triple', 'apart', 'apart', 'tabbed', 'placed'),
  mode: fc.constantFrom('stack', 'stack', 'stack', 'fit'),
  primaryPx: px, secondPx: px, thirdPx: px, mem: fc.option(height, { nil: undefined }),
  seen: fc.record({ detail: fc.constantFrom(undefined, 480, 900), peer: fc.constantFrom(undefined, 480, 900) }),
  widthAndMark: fc.boolean(),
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

type Run = { s: Session; d: Decl; vis: number | null; placed: ReadonlySet<string> };

function checkStep(before: Session, after: Session, d0: Decl, d: Decl, vis: number | null, current: Step, label: string, sized: boolean, placed: ReadonlySet<string>) {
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
  const drawnBefore = vis === null ? before.state.layout : layoutForDisplay(before.state, ctxOf(d0, vis), vis);
  const projected = drawnBefore.mode === 'stack' ? drawnBefore.rows.map(({ px: value }) => value) : [];
  const hadRecord = (id: string) => before.state.panels?.[id]?.slot !== undefined || (before.state.memory?.departures ?? []).some(record => record.panelId === id);

  if (law('S0') && commands.some(cmd => cmd.type === 'reset') && single) expect(mem(after.state), `${label}: reset clears remembered height`).toBeUndefined();
  // S1 (O1): memory changes only by a user resize of a shared row, a declared raise, or the reset.
  if (law('S1') && mem(after.state) !== memBefore) {
    const byResize = resized.some(index => A[index]?.shared === true) || (!single && resized.length > 0);
    const cleared = commands.some(cmd => cmd.type === 'reset');
    const byRaise = memBefore !== undefined && A.some(r => r.shared && r.pref !== undefined && newPref(r.panels, seenBefore, d)
      && mem(after.state) === keep(r.pref));
    expect(byResize || cleared || byRaise, `${label}: memory ${memBefore} -> ${mem(after.state)} without a writer`).toBe(true);
  }
  const clearedByPreset = after.state.layout.mode === 'stack' && commands.some(cmd => cmd.type === 'preset' || cmd.type === 'reset')
    ? new Set(after.state.layout.rows.flatMap(({ node, px }) => px === undefined ? panelsOf(node as Node) : [])) : undefined;
  // S2: the preferences of all panels with a sized row are recorded together, also before the area is known.
  // Multi-command steps check S2 after each individual command in `runSteps`, since a later command may switch to Fit or hide a row.
  if (law('S2') && single && JSON.stringify(seenOf(after.state)) !== JSON.stringify(seenBefore)) {
    expect(seenOf(after.state), `${label}: recorded preferences`).toEqual(recordedPrefs(seenBefore, d, after.state, clearedByPreset));
  }
  if (after.state.layout.mode !== 'stack') return;
  if (after.state === before.state) return;
  // S2r: a replacement allocates from the current declarations, so it records them whether or not the viewport is known (P2).
  // An unmeasured return of the kept rows allocates nothing, so it may leave the declarations for the first measurement.
  if (law('S2r') && single && replacing && (vis !== null || !keptRows.length)) expect(seenOf(after.state), `${label}: a replacement consumes the declarations`).toEqual(recordedPrefs(seenBefore, d, after.state, clearedByPreset));
  // Activation, maximize, restore and the shell commands return before any sizing pass.
  const pureActivation = !sized;
  const first = commands[0];
  const measuresBeforeEditing = first?.type === 'move' || first?.type === 'split' || first?.type === 'moveBelow'
    || (first?.type === 'engineEdit' && (first.edit.kind === 'drop' || first.edit.kind === 'structure'));

  const drawnNow = vis === null ? [] : drawnRows(after, d, vis);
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
      kept = Math.max(kept, keep(predecessor.pref, predecessor.min));
    }
    const userResize = resized.includes(index);
    const memberArrivals = arrived.filter(id => r.panels.includes(id) && members(d).includes(id));
    const currentMembers = ownTracks(r.tracks, d);
    const previousTracks = predecessor?.tracks ?? [];
    const previousMembers = ownTracks(previousTracks, d0);
    const shared = currentMembers.length === r.tracks.length;
    const changedMembers = !oneToOne(previousMembers, previousTracks, r.tracks) || !oneToOne(currentMembers, r.tracks, previousTracks);
    const sibling = A.some(other => other !== r && ownTracks(other.tracks, d).length === other.tracks.length);
    const marks = current.k === 'declare' && shared && memBefore !== undefined && before.state.layout.mode === 'stack'
      && changedMembers && (!previousMembers.length || !sibling);
    const besideReturn = arrived.some(id => !members(d).includes(id) && hadRecord(id));
    const uncertainMark = memberArrivals.some(hadRecord) || (marks && besideReturn);
    const pendingPref = r.pref !== undefined && newPref(r.panels, seenBefore, d);
    const raiseTo = (base: number) => pendingPref ? Math.max(base, keep(r.pref!, r.min)) : base;

    const frozenAuto = current.k === 'cmd' && automaticRows(before.state, specOf(d0))
      && B.some(old => old.px === undefined && old.panels.some(id => r.panels.includes(id)));
    // S3 (F1): a pass that consumes a new preference leaves the row at least at the preferred height (except a user action freezing an automatic row: law 5).
    if (law('S3') && !replacing && !pureActivation && !frozenAuto && r.px !== undefined && pendingPref
      && JSON.stringify(seenOf(after.state)) === JSON.stringify(recordedPrefs(seenBefore, d, after.state))) {
      expect(r.px, `${label}: row ${r.panels.join('+')} consumed a new preference without the raise`).toBeGreaterThanOrEqual(keep(r.pref!, r.min));
    }
    // S6 (O4, F3, marks): a row with one surviving predecessor keeps its px unless it is marked, raised or resized.
    if (single && !replacing && kept !== undefined && !userResize && !uncertainMark && !pureActivation) {
      if (!marks) {
        // S6k (O4, F3): only the row whose shared membership changed is sized again.
        if (law('S6k')) expect(r.px, `${label}: retained height for ${r.panels.join('+')}`).toBe(raiseTo(keep(kept, r.min)));
      } else if (keep(kept, r.min) === keep(memBefore!, r.min)) {
        // S6x: a row that already holds its remembered height keeps it.
        if (law('S6x')) expect(r.px, `${label}: row ${r.panels.join('+')} already holds its remembered height`).toBe(raiseTo(keep(kept, r.min)));
      } else if (law('S6m')) {
        // S6m: a marked row takes its remembered height, then the raise, also before the area is known.
        expect(r.px, `${label}: marked row ${r.panels.join('+')} takes its remembered height`).toBe(raiseTo(keep(memBefore!, r.min)));
      }
    }
    // S13: a member that arrives while a returning panel holds a place beside the declaration gets a new 360 row (reserved), not memory.
    const reservedBy = current.k === 'declare' ? arrived.find(id => !members(d).includes(id) && hadRecord(id)
      && A.some(other => other.panels.includes(id) && !other.panels.includes('main') && other.panels.some(member => members(d).includes(member)))) : undefined;
    if (law('S13') && reservedBy !== undefined && r.shared && memberArrivals.length > 0 && !memberArrivals.some(hadRecord) && !previousMembers.length) {
      expect(r.px, `${label}: reserved arrival ${r.panels.join('+')}`).toBe(raiseTo(keep(NEW, r.min)));
    }
    // S12 (RECHECK7): a row an edit created is a new row: preferred height or 360, never memory or a donor's px.
    const createdBy = single && first && (first.type === 'move' || first.type === 'split'
      || (first.type === 'moveBelow' && (B.find(b => b.panels.includes(first.panelId))?.panels.length ?? 0) > 1)
      || (first.type === 'engineEdit' && first.edit.kind === 'drop' && !first.edit.whole)) ? subjectsOf(first)[0] : undefined;
    if (law('S12') && createdBy !== undefined && before.state.layout.mode === 'stack' && r.panels.length === 1 && r.panels[0] === createdBy) {
      expect(r.px, `${label}: created row ${createdBy}`).toBe(keep(r.pref ?? NEW, r.min));
    }
    // S7: a replacement allocates a shared row from its remembered height (P2), a returned row keeps its stored px, taller than the
    // visible height included. Only a new preference raises either (#3660).
    const keptPx = keptRows.find(row => row.panels.join() === r.panels.join())?.px;
    if (law('S7') && single && replacing && vis !== null && r.shared && memBefore !== undefined && !commands.some(cmd => cmd.type === 'reset')
      && (commands[0]!.type !== 'mode' || before.state.layout.mode === 'fit')) {
      expect(r.px, `${label}: live allocation uses the memory, a returned row its own height`)
        .toBe(raiseTo(keptPx ?? keep(memBefore, r.min)));
    }
    if (r.px === undefined) return;
    // An edit starts from the measured layout, so an automatic or pending row hands on the height it was drawn at (D3).
    const drawn = (b: Row) => b.px ?? projected[B.indexOf(b)];
    const inherited = !replacing && B.some(b => drawn(b) !== undefined && keep(drawn(b)!, r.min) === r.px && (b.panels.some(id => r.panels.includes(id)) || (b.shared && r.shared)));
    // A panel that returns to its recorded place brings the row height its departure record holds (placement memory).
    const returned = r.panels.some(id => arrived.includes(id) && hadRecord(id));
    // A row returned from the kept Stack layout brings the height it was left with (#4493). Only the row descending from that kept row
    // may claim it: both hold the same panels, apart from those that have left or arrived since.
    const lineage = r.panels.filter(id => keptIds.has(id)).sort().join();
    const fromKept = lineage !== '' && keptRows.some(b => b.px !== undefined && keep(b.px, r.min) === r.px
      && b.panels.filter(id => afterIds.has(id)).sort().join() === lineage);
    // The engine divides a row's px when the row's node collapses into several rows; the floor may then apply.
    const divided = !replacing && !undivided && predecessors.some(b => drawn(b) !== undefined && (r.px! <= drawn(b)! || r.px === r.min));
    if (vis === null) return;
    // S5 (O3 live): a newly assigned height is drawn within the visible height, or as high as the row was drawn before.
    if (law('S5') && (drawnNow[index] ?? 0) > Math.max(r.min, vis, ...predecessors.map(b => projected[B.indexOf(b)] ?? 0))) {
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

function runSteps(s0: Stored, d0: Decl, v1: number | null, v2: number, steps: Step[]) {
  checkOpening(storedState(s0), d0, v1 ?? v2, v2, 'open');
  const first = openSession(storedState(s0), d0, v1);
  const run: Run = { s: first, d: d0, vis: v1, placed: new Set() };
  const settleNow = (label: string) => {
    if (run.s.state.layout.mode !== 'stack' || run.vis === null) return;
    const previous = run.s;
    run.s = settle(run.s, run.d, run.vis);
    if (run.s.state === previous.state) return;
    const rows = rowsOf(run.s.state, run.d);
    // S10 (F2): the first measurement sizes what the unmeasured steps left pending and changes nothing else.
    if (law('S10')) {
      const B = rowsOf(previous.state, run.d);
      rows.forEach((r, index) => {
        const old = B[index];
        if (!old || old.panels.join() !== r.panels.join()) return;
        const pendingPref = r.pref !== undefined && newPref(r.panels, seenOf(previous.state), run.d);
        const raiseTo = (base: number) => pendingPref ? Math.max(base, keep(r.pref!, r.min)) : base;
        if (old.px !== undefined) expect(r.px, `${label}: settle keeps ${r.panels.join('+')}`).toBe(raiseTo(keep(old.px, r.min)));
        else if (r.px !== undefined && r.shared && mem(previous.state) !== undefined && previous.opened.hasStoredState) {
          expect(r.px, `${label}: settle sizes pending ${r.panels.join('+')} from memory`).toBe(raiseTo(keep(mem(previous.state)!, r.min)));
        } else if (r.px !== undefined) expect(drawnRows(run.s, run.d, run.vis!)[index], `${label}: settle bounds ${r.panels.join('+')}`).toBeLessThanOrEqual(Math.max(r.min, run.vis!));
      });
      expect(rows.every(r => r.px !== undefined) || automaticRows(run.s.state, specOf(run.d)), `${label}: settle leaves a row unsized`).toBe(true);
    }
  };
  steps.forEach((generated, at) => {
    let current = generated;
    const label = `step ${at} ${JSON.stringify(current)} vis=${run.vis}`;
    if (current.k === 'viewport') {
      run.vis = current.vis;
      settleNow(label);
      return;
    }
    if (current.k === 'reopen') {
      const projected = current.scoped ? filterScopedPreferredSeen(run.s.state, catalog(run.d)) : run.s.state;
      const bytes = JSON.parse(JSON.stringify(projected));
      checkOpening(bytes, run.d, current.vis ?? current.v2, current.v2, label);
      run.vis = current.vis;
      run.s = openSession(bytes, run.d, run.vis);
      return;
    }
    const before = run.s;
    const dBefore = run.d;
    const placed = run.placed;
    let sized = true;
    if (current.k === 'declare') {
      run.d = applyChange(run.d, current.change);
      run.s = declareSession(run.s, dBefore, run.d, run.vis);
    } else {
      const resolved = current.commands.reduce<{ state: WorkspaceState; list: Command[]; sized: boolean }>((acc, cmd) => {
        const next = resolve(cmd, acc.state);
        if (!next) return acc;
        const state = applyCommand(acc.state, next, ctxOf(run.d, run.vis));
        if (law('S2') && JSON.stringify(seenOf(state)) !== JSON.stringify(seenOf(acc.state))) {
          const cleared = state.layout.mode === 'stack' && (next.type === 'preset' || next.type === 'reset')
            ? new Set(state.layout.rows.flatMap(({ node, px }) => px === undefined ? panelsOf(node as Node) : [])) : undefined;
          expect(seenOf(state), `${label} [${next.type}]: recorded preferences`).toEqual(recordedPrefs(seenOf(acc.state), run.d, state, cleared));
        }
        run.placed = placedAfter(run.placed, acc.state, state, next);
        return { state, list: [...acc.list, next], sized: state === acc.state ? acc.sized : !UNSIZED.has(next.type) && !(next.type === 'engineEdit' && next.edit.kind === 'activate') };
      }, { state: run.s.state, list: [], sized: false });
      if (!resolved.list.length) return;
      sized = resolved.sized;
      run.s = dispatchSession(run.s, resolved.list, run.d, run.vis);
      current = { k: 'cmd', commands: resolved.list };
    }
    checkStep(before, run.s, dBefore, run.d, run.vis, current, label, sized, placed);
    settleNow(label);
  });
}

// ---- examples: every reported case, in the step format ---------------------------------------------------------
const none: Decl = { peer: false, third: false, extra: false, low: false, split: false, stackPreset: false, returnSlot: false, prefs: {}, minimum: 200 };
it('O2 R1: serialized standing shared rows keep their own heights when peer leaves', () => {
  const bytes = JSON.stringify({
    version: 2, preset: 'base',
    layout: { mode: 'stack', rows: [
      { node: g('main'), px: 480 },
      { node: row(g('detail', 'tab'), g('peer')), px: 400 },
      { node: g('third'), px: 650 },
    ] },
    sharedRows: { details: { height: 650, widths: { detail: 500_000, peer: 500_000 } } },
    memory: { marked: ['third', 'tab'] },
  });
  checkOpening(JSON.parse(bytes), { ...none, third: true }, 900, 600, 'R1 standing rows', [
    [['main'], 480], [['detail', 'tab'], 400], [['third'], 650],
  ]);
});

it.each([
  { label: 'R2 retained split hint without width', hint: true, width: false, marked: false, height: 400 },
  { label: 'R2 retained split hint with width and mark', hint: true, width: true, marked: true, height: 400 },
  { label: 'R2 retained split hint with unmarked width', hint: true, width: true, marked: false, height: 840 },
  { label: 'R4 width and mark without a split hint', hint: false, width: true, marked: true, height: 400 },
])('O2 $label', ({ label, hint, width, marked, height }) => {
  const bytes = JSON.stringify({
    version: 2, preset: 'base',
    layout: { mode: 'stack', rows: [
      { node: g('main'), px: 480 },
      { node: row(g('extra'), g('detail', 'tab')), px: 400 },
    ] },
    sharedRows: { details: { height: 840, ...(width ? { widths: { detail: 500_000, extra: 500_000 } } : {}) } },
    memory: { marked: marked ? ['tab', 'extra'] : ['tab'] },
  });
  checkOpening(JSON.parse(bytes), { ...none, extraSplit: hint }, 900, 600, label, [
    [['main'], 480], [['detail', 'tab'], height],
  ]);
});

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
  'C1 declared tab replaced': [{ ...base, variant: 'tabbed' }, pair, 900, 1000, [declare({ peer: false, extra: true })]],
  'C5 manual track absent on opening': [{ ...base, variant: 'placed' }, { ...none, low: true }, 900, 1000, []],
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
  // The same through a departure, and a row already at its remembered height in an opened row.
  'F2 departure': [base, pair, null, 1000, [declare({ peer: false }), viewport(600)]],
  // A member arrives while a returning panel takes back its place inside the declaration's row: the arrival is a new 360 row.
  'reserved': [{ ...base, secondPx: 500, mem: 840 }, { ...pair, extra: true, returnSlot: true }, 1000, 600,
    [cmd({ type: 'move', panelId: 'extra', target: { panelId: 'detail', position: 'left' } }), declare({ extra: false }), declare({ extra: true, third: true })]],
  // Lineage: the row a panel came from outranks another row of the same declaration (found by the generator at 27,364 runs).
  'lineage tie': [{ variant: 'apart', mode: 'stack', primaryPx: 'bad', secondPx: 200, thirdPx: 200, mem: undefined, seen: {} },
    { ...pair, third: true, low: true, minimum: 700 }, 361, 300, [declare({ third: false, prefs: { peer: 900 } })]],
  'X at memory': [{ ...base, secondPx: 840 }, pair, 600, 1000, [declare({ peer: false }), reopen(1000, 600)]],
};
it.each(Object.entries(examples))('example %s', (_name, scenario) => {
  runSteps(...scenario);
});

it('row heights: session laws over every height event', () => {
  fc.assert(fc.property(stored, decl, fc.option(visible, { nil: null }), visible, fc.array(step, { maxLength: 30 }), runSteps),
    { seed: Number(process.env.FC_SEED ?? 3548), numRuns: 5000 });
}, 60_000);
