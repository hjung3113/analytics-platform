import type { ThemeColorToken } from '@ap/ui/theme';

/**
 * Four-layer data model for the timeline (#4934). Each layer changes for its own reason:
 * data (chunks and gaps), row placement, paint (color indices), and view.
 * The SDK attaches no domain meaning to bars, rows, or colors.
 */

/** Sentinel row index meaning a bar is not placed on any row; every valid row index is below this value. */
export const TIMELINE_NO_ROW = 4294967295;

/**
 * One time-bounded chunk of bars in columnar typed arrays.
 * Bars in a chunk are ordered by `start`; the first `carried` bars started before `from`, including those that end exactly at `from`,
 * and the rest started in `[from, to)`. It holds every bar with `start < to` and `end >= from`: one left out here and carried by a later chunk
 * would come after bars that start later, and is not drawn everywhere. Every chunk that holds a bar gives it the same id, start and end. Every `end` is finite and not before its `start`.
 * Coordinates use epoch ms by default. A custom axis uses the same numeric units for the domain, chunks, bars and view.
 */
export type TimelineChunk = {
  /** Stable chunk identifier used to pair placements and paint. */
  readonly key: string;
  /** Inclusive start of this chunk's time window (epoch ms). */
  readonly from: number;
  /** Exclusive end of this chunk's time window (epoch ms). */
  readonly to: number;
  /** Bar start times in non-decreasing order (epoch ms, including fractions). The strip rounds them once on the domain's grid. */
  readonly start: Float64Array;
  /** Bar end times (epoch ms, including fractions); each value is finite and `>= start[i]`. The same grid applies, and times rounded to the same point are equal. */
  readonly end: Float64Array;
  /** Number of leading bars that started before `from` and are carried into this chunk. */
  readonly carried: number;
  /** Stable bar identifier for index `i`, independent of row grouping and preserved across re-queries. */
  readonly barId: (index: number) => string;
};

/** Layer 1 (data): revision, time domain, loaded chunks, and optional missing-data gaps. */
export type TimelineData = {
  /** Same within one query; changing it resets the view to its initial state. */
  revision: string;
  /**
   * Full query time span `[from, to]` in epoch ms, including fractions. The strip rounds both ends once on the finest power-of-two ms grid
   * for which period steps × 16,384 ≤ 2^53. Its origin is epoch zero and halfway times round toward the later point.
   */
  domain: [number, number];
  /** Loaded chunks in time order; earlier chunks may arrive later. Their `[from, to)` windows are not empty and do not overlap. */
  chunks: readonly TimelineChunk[];
  /** Missing-data intervals drawn as hatched regions, optionally scoped to specific `rowIds`. */
  gaps?: readonly { from: number; to: number; rowIds?: readonly string[] }[];
  /** Times whose chunk could not be read (epoch ms), shared by all row bases. */
  failed?: readonly { from: number; to: number }[];
};

/**
 * Layer 2 placement for one chunk:
 * - Short form `{ row }`: one row per bar; `TIMELINE_NO_ROW` means the bar is not drawn.
 * - List form `{ bar, row }`: explicit `(bar, row)` pairs in bar order so one bar can appear on several rows.
 * Every valid row number is below `TIMELINE_NO_ROW`.
 * A bar held by several chunks must have the same set of rows in each chunk's placement.
 */
export type TimelinePlacement =
  | { row: Uint32Array }
  | { bar: Uint32Array; row: Uint32Array };

/** Layer 2 (rows): row definitions and per-chunk placements keyed by `TimelineChunk.key`. */
export type TimelineRows = {
  rows: readonly { id: string; label: string; group?: string; spacer?: boolean }[];
  /**
   * Names the groups of `rows[].group`, whose rows must follow each other. Each group then has a heading row (id `group:<id>`) that folds it.
   * Omitted, a group is only marked by a line over it. If a row names an unknown group, a group's rows are parted, or a heading id `group:<id>`
   * that will be created clashes with an original row id, the timeline warns once in development and draws ungrouped.
   */
  groups?: readonly { id: string; label: string }[];
  /** Times whose placement for these rows could not be read. Other row bases use their own failures. */
  failed?: TimelineData['failed'];
  /** Placement per chunk key; a missing key is loading unless that time is in the failures. */
  placements: ReadonlyMap<string, TimelinePlacement>;
};

/** Layer 3 (paint): color palette and per-chunk bar color indices keyed by `TimelineChunk.key`. */
export type TimelinePaint = {
  /**
   * Palette entries, 255 at most.
   * Set `emphasis: true` for rare marks or highlight colours that must stay visible over denser bars (least width included);
   * set `emphasis: false` for ordinary state/category colours, where the bar covering more of a pixel wins.
   * Within emphasis colours, within least-width-only bars, and on equal cover, the higher palette index wins.
   */
  palette: readonly {
    colorToken: ThemeColorToken;
    /** Optional consumer CSS variable containing three whitespace-separated integers from 0 to 255. `colorToken` is the fallback. */
    colorVariable?: `--${string}`;
    /** Optional opaque sRGB fill, six hex digits with #. Takes precedence over the CSS variable and token. */
    colorHex?: `#${string}`;
    label: string;
    emphasis: boolean;
    /** Mix with the chart's card surface while keeping the palette entry opaque. */
    soft?: boolean;
  }[];
  /** Color index per bar for each chunk key; a missing key paints with index 0. */
  colorOf: ReadonlyMap<string, Uint8Array>;
};

/**
 * The text and optional row jump for a resting plot with all shown times read and no painted bar pixels.
 * The action moves the Timeline that shows it and adds a person view step.
 * `rowIds` contains each row whose bar area intersects the plot, excluding
 * the row insets. Split rows are reported by their combined bar area.
 */
export type TimelinePlotNote = (shown: { time: readonly [number, number]; rowIds: readonly string[] }) =>
  { text: string; action?: { label: string; rowId: string } } | null;
