import type { Slot } from '../../dock/engine/edit';
import type { Box, CornerAlignment, Edge } from '../../dock/engine/shell';
import type { Layout } from '../../dock/engine/tree';

export type { Layout, StackRow } from '../../dock/engine/tree';

export type { Box, CornerAlignment, Edge } from '../../dock/engine/shell';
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
  /** true: arranged by the user. false: follows the declared default.
   *  Absent only in bytes written before #4443 (and hand-built fixtures); classified once per opening. */
  arranged?: boolean;
  /** Revision of the default this following state was built from. Only with `arranged: false`. */
  defaultRevision?: string;
  panels?: Record<string, PanelIntent>;
  shell?: ShellIntent;
  maximized?: { panelId: string; restore: { openEdges: Edge[] } };
  memory?: PlacementMemory;
  sharedRows?: Record<string, SharedRowMemory>;
  preferredSeen?: Record<string, number>;
  hiddenLayout?: { base: Layout; hidden: string[] };
};

export type DepartureRecord = { panelId: string; slot: Slot; outside?: string[] };

export type PlacementMemory = {
  marked?: string[];
  receivers?: Record<string, string[]>;
  departures?: DepartureRecord[];
  /** Ordered oldest-first records for panels that left via `awayPanels`. Each record is the inverse of one single-panel removal. */
  away?: DepartureRecord[];
};

export type SharedRowMemory = {
  share?: Fraction;
  height?: number;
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
  defaultRevision?: string;
  below?: readonly string[];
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
export type RowHeightOrigin = 'stored' | 'live';

export type Ctx = { spec: WorkspaceSpec; viewport: Viewport | null };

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
