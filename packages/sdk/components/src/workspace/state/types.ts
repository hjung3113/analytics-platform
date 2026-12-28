import type { Slot } from '../../dock/engine/edit';
import type { DrawnPx, StoredPx } from '../../dock/engine/rowLimit';
import type { Box, CornerAlignment } from '../../dock/engine/shell';
import type { Edge, FreeNode, Layout, StackRow } from '../../dock/engine/tree';

export type { Edge, Layout, StackRow } from '../../dock/engine/tree';
export type DrawnRow = { node: StackRow['node']; px?: DrawnPx };
export type DrawnLayout = { mode: 'fit'; root: FreeNode } | { mode: 'stack'; rows: DrawnRow[] };

export type { Box, CornerAlignment } from '../../dock/engine/shell';
export type Fraction = { w: number; of: number };
export type PanelPlace =
  | { at: 'free' }
  | { at: 'hidden' }
  | { at: 'edge'; edge: Edge; order: number; open: 'closed' | 'overlay' | 'docked' }
  | { at: 'float'; box: Box }
  | { at: 'popout'; box: Box | null; edgeOrder?: number };

export type PanelIntent = {
  place: PanelPlace;
  edge?: Edge;
  home?: 'free' | 'edge';
  slot?: Slot;
};

export type ShellIntent = {
  edges?: Partial<Record<Edge, { px: number }>>;
  align?: Partial<Record<'top' | 'bottom', CornerAlignment>>;
};

export type WorkspaceState = {
  version: 2;
  preset: string;
  layout: Layout;
  panels?: Record<string, PanelIntent>;
  shell?: ShellIntent;
  maximized?: { panelId: string; restore: { openEdges: Edge[] } };
  memory?: PlacementMemory;
  sharedRows?: Record<string, SharedRowMemory>;
  preferredSeen?: Record<string, StoredPx>;
  hiddenLayout?: { base: Layout; hidden: string[] };
  otherMode?: OtherMode;
  /** Every place of a workspace with steps, kept while the screen holds other panels (`wholeLayout.ts`). It has the mode of `layout`. */
  wholeLayout?: Layout;
  /** The preset «기본 배치» arranged every step with, while nobody changed a panel since (`declared.ts`). Only in memory: the record says it by a layout without rows. */
  declared?: string;
};

/**
 * The height mode the user last left (`layout`, `preset`) and the other mode's layout as it was entered (`otherMode.ts`). `placed`
 * lists the panels absent from `entered` that the user has placed by hand since then.
 */
export type OtherMode = { preset: string; layout: Layout; entered: Layout; placed?: string[] };

export type DepartureRecord = { panelId: string; slot: Slot; outside?: string[] };

export type PlacementMemory = {
  marked?: string[];
  receivers?: Record<string, string[]>;
  departures?: DepartureRecord[];
};

export type SharedRowMemory = {
  share?: Fraction;
  height?: StoredPx;
  widths?: Record<string, number>;
};

export type PanelWorkspaceLayout =
  | { type: 'group'; panels: string[]; active?: string }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: PanelWorkspaceLayout[] };

export type WorkspacePreset = { id: string; layout: PanelWorkspaceLayout };
export type WorkspacePanelSplit = { before: string; share: number } | { below: number };
export type SharedRow = { id: string; panels: readonly string[] };

export type WorkspaceSpec = {
  panelIds: readonly string[];
  awayIds?: ReadonlySet<string>;
  primaryId: string;
  presets: readonly WorkspacePreset[];
  initialPreset: string;
  initialMode?: 'fit' | 'stack';
  stackPreset?: string;
  below?: readonly string[];
  /** Panels that arrive beside their neighbour in the current preset instead of the primary. */
  presetIds?: readonly string[];
  panelSplits?: Readonly<Record<string, WorkspacePanelSplit>>;
  sharedRows?: readonly SharedRow[];
  features?: {
    edges?: readonly Edge[];
    panels?: Readonly<Record<string, { dock?: Edge; autoHide?: true; popout?: true }>>;
    corners?: ShellIntent['align'];
    persistMaximize?: true;
    returnTo?: 'slot';
  };
  rowMinimum?: (node: import('../../dock/engine/tree').FreeNode) => number;
  rowPreferred?: (node: import('../../dock/engine/tree').FreeNode) => number | undefined;
  preferredHeights?: ReadonlyMap<string, number>;
  preserveStackRowHeight?: ReadonlySet<string>;
};

export type Viewport = { visible: number; fitBaseline: number; oneRow: number };
/** Where the rows come from. `opened` is a stored state at an opening (`openScope`), which answers preferences also while the area is unknown. */
export type RowHeightOrigin = 'stored' | 'opened' | 'live' | 'entry';

/**
 * `before` is what the person saw before this event: the rows, under the minimums of the declaration they were drawn with. A raise draws no row lower.
 * `lastFit` is the fit height of the last valid observation. While there is none now, it only tells whether a reset or a preset changes anything.
 */
export type RowPlacement = Pick<WorkspaceSpec, 'sharedRows' | 'panelSplits'>;
export type Ctx = { spec: WorkspaceSpec; viewport: Viewport | null; lastFit?: number; before?: { layout: Layout; rowMinimum?: WorkspaceSpec['rowMinimum']; rowPlacement?: RowPlacement; moved?: { ids: readonly string[]; withRow: boolean } } };

export type Command =
  | { type: 'stage' | 'measure' | 'constraints' | 'restore' | 'reset' }
  | { type: 'restoreRows' }
  | { type: 'hide'; panelId: string }
  | { type: 'show' | 'pinOpen' | 'activate' | 'moveBelow' | 'dock' | 'maximize' | 'peek' | 'dismiss' | 'popout' | 'popin' | 'dockEdge'; panelId: string }
  | { type: 'delete'; panelId: string; panelIds?: readonly string[] }
  | { type: 'collapse'; panelId: string; edge: Edge }
  | { type: 'float' | 'moveFloat'; panelId: string; box: Box }
  | { type: 'move' | 'split'; panelId: string; target: import('../../dock/engine/edit').Target; added?: true }
  | { type: 'engineEdit'; edit: import('../../dock/dockTypes').DockEdit }
  | { type: 'resizeRow'; index: number; px: number }
  | { type: 'preset'; id: string }
  | { type: 'mode'; mode: Layout['mode'] }
  | { type: 'resizeEdge'; edge: Edge; px: number }
  | { type: 'align'; edge: 'top' | 'bottom'; value: CornerAlignment };
