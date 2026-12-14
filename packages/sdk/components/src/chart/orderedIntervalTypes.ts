import type { Assessment } from '@ap/contracts';
import type { ChartTrust } from '../state/trustFormat';
import type { ReactNode } from 'react';
import type { ChartExportActionsPolicy } from './ChartImageCopyButton';
import type { ThemeColorToken } from '@ap/ui/theme';

/** Performance boundary per initial input / range response, not a lane or domain limit. */
export const ORDERED_TRACK_RESPONSE_LIMIT = 10_000;
export type OrderedTrackLane = { laneKey: string; label: string };
export type OrderedTrackState = { label: string; colorToken: ThemeColorToken };
export type OrderedTrackItem = {
  id: string;
  laneKey: string;
  orderStart: number;
  state: string;
  label: string;
} & (
  | { kind?: 'interval'; orderEnd?: number; carryover?: boolean }
  | { kind: 'point'; orderEnd?: never; carryover?: never }
);
export type OrderedTrackMarker = {
  order: number;
  label: string;
  kind: 'boundary' | 'inversion' | 'partial';
};
export type OrderedTrackStatus =
  | 'ready'
  | 'loading'
  | 'empty'
  | 'error'
  | 'partial'
  | 'forbidden'
  | 'unsupported';
export type OrderedTrackLoadState = 'loading' | 'ready' | 'error';
export type OrderedIntervalTrackProps = {
  /** Change with the data source or Scope to reset loaded data and local interaction state. */
  sourceKey?: string;
  ariaLabel: string;
  description?: ReactNode;
  lanes: readonly OrderedTrackLane[];
  items: readonly OrderedTrackItem[];
  states: Readonly<Record<string, OrderedTrackState>>;
  /** Finite increasing order bounds, independent of the currently loaded items. */
  domain: [number, number];
  initialView?: [number, number];
  height?: number;
  axis?: 'order' | 'time';
  /** Consumer-supplied axis name/unit; omitted when not supplied. */
  axisLabel?: string;
  formatTick?: (order: number) => string;
  /** Optional display only: never used for sorting or placement. */
  formatTime?: (order: number) => string;
  markers?: readonly OrderedTrackMarker[];
  /** Consumer-declared unreceived order ranges; finite increasing bounds, clipped to the view. */
  partialGaps?: readonly { orderStart: number; orderEnd: number }[];
  state?: {
    kind: OrderedTrackStatus;
    title: string;
    body?: ReactNode;
    retryLabel?: string;
    onRetry?: () => void;
  };
  /** Trust footer: the response `Trust` (shown via `DataTrustIndicator`, details in popover), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (moved into the trust detail popover). */
  trust?: ChartTrust;
  /** Response `assessments` paired with `trust` so confirmed problems show as a warning label in the chart footer. */
  assessments?: Assessment[];
  selectedId?: string | null;
  onSelect?: (item: OrderedTrackItem | null) => void;
  onRangeRequest?: (
    orderFrom: number,
    orderTo: number,
    signal: AbortSignal,
  ) => Promise<readonly OrderedTrackItem[]>;
  /** Outside a platform only: allows the `내보내기` menu (`내보내기 CSV` of the visible-range table; default off). Inside a `PlatformProvider` it is ignored and the menu manifest's `features.export` decides (#2792). */
  exportActions?: ChartExportActionsPolicy;
  /** Consumers can reflect asynchronous failures in their page-head trust indicator. */
  onLoadStateChange?: (state: OrderedTrackLoadState) => void;
};
