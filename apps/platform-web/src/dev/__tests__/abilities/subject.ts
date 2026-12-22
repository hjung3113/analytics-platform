/** What the ability suite needs to know about a menu: its declarations, its mock data and the names a user would read. No test steps. */
import type { startAppHost } from '@ap/app-host';
import type { AnyMockEndpoint } from '@ap/mock-server';

/** What the declared data must have for an ability. A subject lists what its data has, whether or not the platform uses it. */
export type DataNeed = 'time' | 'two-bases' | 'row-identity' | 'checkable-values' | 'additive-measure' | 'ratio-parts';

/** A chart mark: the panel, the tab to open first when it is behind another, the drawn series id and the value on its axis. */
export type MarkName = { at: string; panel: string; tab?: string; series: string; value: string; index: number };

export type Names = {
  /** Address with no required condition, and the text or control label the screen asks with. */
  unasked: { at: string; asks: RegExp };
  /** An applied address, before any drill. */
  start: string;
  /** Address holding one value the data does not have. */
  badValue: { at: string; text: string };
  /** One checkable value. `opens` is the button that shows the checks. `seen` is how the value reads in the `watch` panel. */
  check: { at: string; opens?: string; value: string; watch: string; seen: string };
  /** A mark whose selection narrows the `follower` table to rows that hold `value`; `other` is a second mark of the same chart. */
  mark: MarkName & { follower: string; other: { value: string; index: number } };
  /** A time chart whose selected days narrow the `follower` table. `days` are two ranges next to each other, as category positions. */
  range: { at: string; panel: string; follower: string; days: readonly [readonly [number, number], readonly [number, number]] };
  /** The count and average columns of the `range` follower. The average is a ratio whose denominator is the count. */
  ratio?: { row: string; count: string; average: string };
  /** A mark that can be split, the basis to split by, the other basis, and how the path bar reads after each. */
  drill: MarkName & { basis: string; path: string; otherBasis: string; otherPath: string };
  /** A table of rows with a sortable column. */
  table: { at: string; panel: string; column: string };
  /** A table whose rows stand for one thing. */
  rows: { at: string; panel: string };
  /** A panel the user can hide. */
  arrange: { at: string; panel: string; title: string };
  /** A panel's title, on an address that shows it. */
  explain: { at: string; title: string };
  /** The order to choose and an address and panel it applies to. */
  order: { at: string; panel: string; choice: string };
  /** Endpoint behind the panels at `start`. */
  mainEndpoint: string;
  /** Address of a screen that shows where the data came from, and the button that shows it when it is not on the page head. */
  trust: { at: string; opens?: string };
};

export type Subject = {
  name: string;
  menuId: string;
  path: string;
  declarations: Parameters<typeof startAppHost>[0]['declarations'];
  endpoints: readonly AnyMockEndpoint[];
  data: readonly DataNeed[];
  names: Names;
};
