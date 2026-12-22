/** What the ability suite needs to know about a menu: its declarations, its mock data and the names a user would read. No test steps. */
import type { startAppHost } from '@ap/app-host';
import type { AnyMockEndpoint } from '@ap/mock-server';

/** What the declared data must have for an ability. A subject lists what its data has, whether or not the platform uses it. */
export type DataNeed = 'time' | 'two-bases' | 'row-identity' | 'checkable-values' | 'additive-measure' | 'ratio-parts';

export type Row = readonly (string | number | null)[];
/** One drawn value: the series it belongs to as the legend names it, its place on the axis and its number. */
export type Mark = readonly [series: string, at: string, value: number | null];
/** What the user has done on an address. The address itself carries the period and the drill. */
export type State = { mark?: string; days?: readonly [from: string, to: string]; without?: string };
/** Rows under the heads that name their cells. `paged`: the table says how many rows it holds and renders the first ones only. */
export type Sheet = { head: readonly string[]; rows: readonly Row[]; paged?: boolean };
/** What a chart draws: the kind of its series, every mark in order, and its reference lines as label, axis and value. */
export type Drawn = { type: string; marks: readonly Mark[]; lines?: readonly Mark[] };
/** What a histogram has to count, and what its legend calls it. */
export type Counts = { name: string; values: readonly number[] };
/** What the screen must show, by panel id: tables, charts, and the values a histogram has to count. */
export type Facts = { tables: Readonly<Record<string, Sheet>>; charts: Readonly<Record<string, Drawn>>; counts?: Readonly<Record<string, Counts>> };

/**
 * What the screen must show, worked out from the raw rows of the synthetic data. Nothing here reads the client, and the test menus'
 * own mock answers are not used either.
 */
export type Truth = {
  facts: (at: string, state?: State) => Facts;
  /** The main chart of `mark` as a table. */
  chartRows: (at: string) => Sheet;
  /** The rows behind a mark. */
  sources: (at: string, mark: string) => Sheet;
  /** The table of `names.table` and of `names.add` as a screen writes it: all rows, or those of one mark. */
  sheet: (at: string, mark?: string) => Sheet;
  /** The same table as a CSV file writes it: every column and every row. */
  file: (at: string) => Sheet;
  /** What `ratio` would read for these days if daily averages were averaged. */
  averageOfAverages?: (at: string, days: readonly [from: string, to: string]) => readonly Row[];
  /** Every run beside its owner, the picked mark's own first, and the average of the picked one as a line. */
  peers?: (at: string, mark: string) => Drawn;
  /** What the detail of one row lists, and its charts: the parts and the days. */
  detail?: (at: string, row: string) => { lists: readonly string[]; charts: readonly Drawn[] };
  /** The chart `names.make` describes. */
  made?: (at: string, kind: 'bar' | 'line') => Drawn;
  /** The main chart in the order of `names.order`. */
  ordered?: (at: string) => Facts['charts'];
};

/** A chart mark: the panel, the tab to open first when it is behind another, the drawn series id and the value on its axis. */
export type MarkName = { at: string; panel: string; tab?: string; series: string; value: string; index: number };
/** Days on a time chart: positions on its axis, the dates there and what the selection bar calls them. */
export type Days = { at: readonly [number, number]; dates: readonly [from: string, to: string]; says: string };

export type Names = {
  /** Address with no required condition, and what the page says is missing. */
  unasked: { at: string; asks: string };
  /** The endpoint and the panel that hold the main result of `at`. */
  main: { at: string; endpoint: string; panel: string };
  /** An address, what stays of it when a period is applied, and the first and last day of another period that has data. */
  period: { at: string; stays: string; days: readonly [from: string, to: string] };
  /**
   * Address holding one value the data does not have, the same address without it, whether the main read ends without a result there or
   * with a chart that has no marks, the panel or the condition editor that names the value, and what resets that category.
   */
  badValue: { at: string; clean: string; value: string; ends: 'empty' | 'no marks'; panel?: string; opens?: string; resets: string };
  /** One checkable value. `opens` is the button that shows the checks. */
  check: { at: string; opens?: string; value: string };
  /** A mark whose selection narrows other panels, what the selection bar calls its kind, and a second mark of the same chart. */
  mark: MarkName & { kind: string; other: { value: string; index: number } };
  /** A time chart whose selected days narrow other panels: two ranges next to each other. */
  range: { at: string; panel: string; days: readonly [Days, Days] };
  /** The panel that holds an average whose denominator is a count. */
  ratio?: { panel: string };
  /** A mark that can be split, what the selection bar says once it is picked («» when it names nothing there), the two bases, and the keys and path bar step each gives. */
  drill: MarkName & { says: string } & Record<'basis' | 'other', { choice: string; keys: string; path: string }>;
  /** A table of rows with a sortable column, and the column that names a row. */
  table: { at: string; panel: string; column: string; id: string };
  /** A table whose rows stand for one thing, and one of them. */
  rows: { at: string; panel: string; row: string };
  /** A panel's title and the title of the panel whose group it can join. */
  arrange: { at: string; title: string; to: string };
  /** A panel on an address that shows it. */
  explain: { at: string; panel: string; title: string };
  /** An address to save, what is selected there, and another address with other conditions. */
  view: { at: string; select: 'mark' | 'range'; elsewhere: string };
  /** Address of a screen that shows where the data came from, the button that shows it when it is not on the page head, and everything its answer declared. */
  trust: { at: string; opens?: string; says: Readonly<Record<string, string>> };
  // Names of what only some subjects offer. The run asks for them when a subject starts to offer the ability.
  add?: { title: string; panel: string };
  compare?: { title: string; tab: string };
  held?: string;
  make?: { measure: string; breakdown: string };
  order?: { at: string; choice: string };
};

export type Subject = {
  name: string;
  menuId: string;
  path: string;
  declarations: Parameters<typeof startAppHost>[0]['declarations'];
  endpoints: readonly AnyMockEndpoint[];
  data: readonly DataNeed[];
  names: Names;
  truth: Truth;
};
