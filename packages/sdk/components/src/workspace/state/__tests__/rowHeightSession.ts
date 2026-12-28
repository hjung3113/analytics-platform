// One workspace session over the code that PanelWorkspace runs around the engine: open a scope, observe the area, declare, dispatch.
// `rowHeights.laws` drives it through random events. Nothing here says which height or limit is right.
import { layoutPanelOrder } from '../layoutPanels';
import { panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { automaticRows, layoutForDisplay } from '../rows';
import { sameStored } from '../sameState';
import { applyWorkspaceCommands, openScope, owedPreference, reconcileWorkspaceDeclaration, resetUntouched, settleWaitingRows, type ScopeOpening } from '../scope';
import { serializePreference } from '../storage';
import { isRowResize } from '../store';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

export const MEMBERS = ['detail', 'peer', 'third'] as const;
export const UNIVERSE = ['main', 'tab', ...MEMBERS, 'low', 'extra'] as const;
export type PanelId = (typeof UNIVERSE)[number];
export type Declared = {
  steps: boolean;
  shown: Partial<Record<PanelId, boolean>>;
  prefs: Partial<Record<PanelId, number>>;
  /** Of every row that holds `detail`. The others have 200. */
  minimum: number;
  thirdMinimum?: number;
  revision: number;
  /** Panels a dispatch deletes: `store.ts` takes them out of the declared ones for all its commands, before the menu declares again. */
  deleted?: readonly string[];
  /** The height one row fills the area with, which automatic rows share. */
  oneRow?: number;
  fitHeight?: number;
  presetExtra?: boolean;
};
/** What the workspace knows of its area; `null` while it is narrow or not measured yet. */
export type Area = number | null;

export const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0] ?? '' });
export const split = (dir: 'row' | 'column', sizes: number[], ...children: FreeNode[]): FreeNode => ({ type: 'branch', dir, sizes, children });
export const declaredIds = (d: Declared): string[] => UNIVERSE.filter(id => id === 'main' || id === 'tab' || d.shown[id]);
const askedBy = (d: Declared, panels: readonly string[]) => declaredIds(d).filter(id => panels.includes(id)).flatMap(id => d.prefs[id as PanelId] ?? []);
export const preferenceOf = (d: Declared, panels: readonly string[]): number | undefined => {
  const asked = askedBy(d, panels);
  return asked.length ? Math.max(...asked) : undefined;
};
export const minimumOf = (d: Declared, panels: readonly string[]): number => Math.max(panels.includes('detail') ? d.minimum : 200, panels.includes('third') ? d.thirdMinimum ?? 200 : 200);

export const FIT_HEIGHT = 860;
export const heightsPreset = {
  rows: [[['main', 'tab']], [['detail'], ['peer'], ['third']]],
  weights: { base: [3, 1], wide: [1, 4] },
};

export function specOf(d: Declared): WorkspaceSpec {
  const [top = [], bottom = []] = heightsPreset.rows;
  const members = split('row', [1, 1, 1], ...bottom.map(ids => group(...ids)));
  const panelIds = declaredIds(d);
  const preset = (id: string, sizes: number[]) => ({ id, layout: split('column', sizes, group(...top.flat(), ...(d.presetExtra ? ['extra'] : [])), members) });
  return {
    primaryId: 'main', panelIds: d.deleted ? panelIds.filter(id => !d.deleted?.includes(id)) : panelIds, initialMode: 'stack', initialPreset: d.revision % 2 ? 'wide' : 'base',
    presets: [preset('base', heightsPreset.weights.base), preset('wide', heightsPreset.weights.wide)],
    below: d.shown.low ? ['low'] : [],
    sharedRows: [{ id: 'details', panels: MEMBERS.filter(id => d.shown[id]) }],
    preferredHeights: new Map(panelIds.flatMap(id => { const px = d.prefs[id as PanelId]; return px === undefined ? [] : [[id, px] as const]; })),
    rowPreferred: node => preferenceOf(d, panelOrder(node)),
    rowMinimum: node => minimumOf(d, panelOrder(node)),
    ...(d.steps ? { awayIds: new Set(UNIVERSE.filter(id => !panelIds.includes(id))) } : {}),
  };
}
/** The fit height and the height of one row are held still, so that only the visible height differs between two histories. */
export const ctxOf = (d: Declared, area: Area): Ctx => ({ spec: specOf(d), viewport: area === null ? null : { visible: area, fitBaseline: d.fitHeight ?? FIT_HEIGHT, oneRow: d.oneRow ?? 300 } });

/** `apart`: every panel of the row stands on its own, as in a row that members share. */
export type Row = { panels: string[]; px: number | undefined; apart: boolean };
/** A record of «기본 배치» with steps holds no rows: they are the declared ones at the next opening. */
export const rowsIn = (layout: Layout | undefined): Row[] => layout?.mode === 'stack' && 'rows' in layout ? layout.rows.map(({ node, px }) => ({
  panels: panelOrder(node), px, apart: (node.type === 'branch' ? node.children : [node]).every(child => child.type === 'group' && child.panels.length === 1),
})) : [];

export type Session = {
  state: WorkspaceState;
  opened: ScopeOpening;
  edited: boolean;
  scope: string;
  records: Readonly<Record<string, string>>;
  /** The fit height of the last area this opening saw, as `store.ts` remembers it. */
  lastFit?: number;
};

const saved = (s: Session, d: Declared) => serializePreference(owedPreference(s.state, s.scope, declaredIds(d)));

/** A render that knows the area. */
export function observe(s: Session, d: Declared, area: Area): Session {
  const ctx = ctxOf(d, area);
  const { viewport } = ctx;
  return viewport ? { ...s, lastFit: viewport.fitBaseline, ...settleWaitingRows(s, { spec: ctx.spec, viewport }) } : s;
}

export function open(scope: string, records: Session['records'], d: Declared, area: Area): Session {
  const input = records[scope];
  const opened = openScope(ctxOf(d, area), input === undefined ? null : JSON.parse(input));
  return observe({ state: opened.state, opened, edited: false, scope, records }, d, area);
}

/** Leaves the scope, which saves an edit, and opens `scope`: the same one again after a reload. */
export function enter(s: Session, scope: string, before: Declared, d: Declared, area: Area): Session {
  return open(scope, s.edited ? { ...s.records, [s.scope]: saved(s, before) } : s.records, d, area);
}

/** Whether the declaration replaces the arrangement: a new default layout for one the person never touched. */
export const followsDefault = (s: Session, before: Declared, d: Declared) => before.revision !== d.revision && !s.opened.hasStoredState && !s.edited;

export function declare(s: Session, before: Declared, d: Declared, area: Area): Session {
  const previous = specOf(before);
  return observe({ ...s, ...reconcileWorkspaceDeclaration(s, { followsDefault: followsDefault(s, before, d), seen: s.state.layout, rowMinimum: previous.rowMinimum, rowPlacement: previous }, ctxOf(d, area)) }, d, area);
}

export function dispatch(s: Session, commands: readonly Command[], d: Declared, area: Area): Session {
  const ctx = { ...ctxOf(d, area), lastFit: s.lastFit }, untouched = resetUntouched(s, s.edited, commands, ctx);
  if (untouched) return observe({ ...s, ...untouched }, d, area);
  const state = applyWorkspaceCommands(s.state, commands, ctx);
  const storesOther = !sameStored(s.state, state);
  const dragged = !storesOther && state !== s.state && commands.some(isRowResize);
  return observe({ ...s, state, edited: s.edited || storesOther || dragged }, d, area);
}

/** The heights PanelWorkspace gives the dock while the visible height is `visible`. */
export function drawnHeights(s: Session, d: Declared, visible: number): (number | undefined)[] {
  const layout = layoutForDisplay(s.state, ctxOf(d, visible), visible);
  return layout.mode === 'stack' ? layout.rows.map(({ node, px }) => px === undefined ? undefined : Math.max(px, minimumOf(d, panelOrder(node)))) : [];
}

export const isAutomatic = (s: Session, d: Declared) => automaticRows(s.state, specOf(d));
export const panelsOf = (s: Session) => layoutPanelOrder(s.state.layout);
