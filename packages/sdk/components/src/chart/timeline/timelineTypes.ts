import type { ThemeColorToken } from '@ap/ui/theme';

/** The row value that means «this bar is on no row». */
export const NO_ROW = 0xffff;

/** Bars of one stretch of time, as columns. `key` never changes while the chunk's contents stay the same: placements and colours are paired by it. */
export type TimelineChunk = {
  key: string; from: number; to: number;
  start: Float64Array; end: Float64Array;
  /** The first `carried` bars started before `from` and still run in this chunk. The rest started in it. */
  carried: number;
  /** The same bar has the same id in every chunk, in every row basis and after a new query. */
  barId: (index: number) => string;
};
export type TimelineData = {
  /** The same query gives the same value. A new one puts the view back to the start. */
  revision: string;
  domain: readonly [number, number];
  /** In time order; only the chunks that have arrived. An earlier one may arrive later. */
  chunks: readonly TimelineChunk[];
  /** Times without collected data, for every row or for `rowIds`. */
  gaps?: readonly { from: number; to: number; rowIds?: readonly string[] }[];
};
/** Where the bars of one chunk go: one row per bar, or a list when a bar can be on several rows. */
export type TimelinePlacement = { row: Uint16Array } | { bar: Uint32Array; row: Uint16Array };
export type TimelineRows = {
  rows: readonly { id: string; label: string; group?: string }[];
  /** By chunk key. A chunk without one is drawn as still loading. */
  placements: ReadonlyMap<string, TimelinePlacement>;
};
export type TimelinePaint = {
  /** A later entry wins where bars meet in one pixel. */
  palette: readonly { colorToken: ThemeColorToken; label: string }[];
  /** By chunk key: one palette number per bar. A chunk without one uses 0. */
  colorOf: ReadonlyMap<string, Uint8Array>;
};
