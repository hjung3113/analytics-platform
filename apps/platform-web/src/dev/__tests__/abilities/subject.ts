/** What the ability suite needs to know about a menu: its declarations, its mock data and the names a user would read. No test steps. */
import type { startAppHost } from '@ap/app-host';
import type { AnyMockEndpoint } from '@ap/mock-server';

/** What the declared data must have for an ability. A subject lists what its data has, whether or not the platform uses it. */
export type DataNeed = 'time' | 'two-bases' | 'row-identity' | 'checkable-values' | 'additive-measure' | 'ratio-parts';

export type Row = readonly (string | number | null)[];
/** One drawn value: the series it belongs to, its place on the axis and its number. */
export type Mark = readonly [series: string, at: string, value: number | null];
/** What the user has done on an address. The address itself carries the period and the drill. */
export type State = { mark?: string; days?: readonly [from: string, to: string]; without?: string };
/** What the screen must show: the leading cells of every row of a table, by panel id, and every mark of the main chart. */
export type Facts = { tables: Readonly<Record<string, readonly Row[]>>; marks: readonly Mark[] };

/**
 * What the screen must show, worked out from the raw rows of the synthetic data. Nothing here reads the client, and the test menus'
 * own mock answers are not used either.
 */
export type Truth = {
  facts: (at: string, state?: State) => Facts;
  /** The main chart of `mark` as a table. */
  chartRows: (at: string) => readonly Row[];
  /** The rows behind a mark. */
  sources: (at: string, mark: string) => readonly Row[];
  /** The whole table of `names.table`, head first. A CSV file may hold more columns. */
  file: (at: string) => { head: readonly string[]; rows: readonly Row[] };
  /** What `ratio` would read for these days if daily averages were averaged. */
  averageOfAverages?: (at: string, days: readonly [from: string, to: string]) => readonly Row[];
  /** The runs of the picked mark and of the others, each in ascending order. */
  peers?: (at: string, mark: string) => { picked: readonly number[]; others: readonly number[] };
  /** The columns of `file` in the panel of `names.add`: all rows, or those of one mark. */
  panelRows?: (at: string, mark?: string) => readonly Row[];
  /** What the detail of one row says. */
  detail?: (at: string, row: string) => readonly string[];
  /** The marks of the chart `names.make` describes. */
  made?: (at: string, kind: 'bar' | 'line') => readonly Mark[];
  /** The marks in the order of `names.order`. */
  ordered?: (at: string) => readonly Mark[];
};

/** A chart mark: the panel, the tab to open first when it is behind another, the drawn series id and the value on its axis. */
export type MarkName = { at: string; panel: string; tab?: string; series: string; value: string; index: number };
/** Days on a time chart: positions on its axis, and the dates there. */
export type Days = { at: readonly [number, number]; dates: readonly [from: string, to: string] };

export type Names = {
  /** Address with no required condition, and what the page says is missing. */
  unasked: { at: string; asks: string };
  /** The endpoint and the panel that hold the main result of `at`. */
  main: { at: string; endpoint: string; panel: string };
  /** An address, what stays of it when a period is applied, and the first and last day of another period that has data. */
  period: { at: string; stays: string; days: readonly [from: string, to: string] };
  /** Address holding one value the data does not have, the same address without it, where its editor opens, and what removes it. */
  badValue: { at: string; clean: string; value: string; opens?: string; removes: string };
  /** One checkable value. `opens` is the button that shows the checks. */
  check: { at: string; opens?: string; value: string };
  /** A mark whose selection narrows other panels, and a second mark of the same chart. */
  mark: MarkName & { other: { value: string; index: number } };
  /** A time chart whose selected days narrow other panels: two ranges next to each other. */
  range: { at: string; panel: string; days: readonly [Days, Days] };
  /** The panel that holds an average whose denominator is a count. */
  ratio?: { panel: string };
  /** A mark that can be split, the two bases, and the address keys and path bar step each gives. */
  drill: MarkName & Record<'basis' | 'other', { choice: string; keys: string; path: string }>;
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
  /** Address of a screen that shows where the data came from, the button that shows it when it is not on the page head, and what its answer declared. */
  trust: { at: string; opens?: string; says: Readonly<Record<string, string>> };
  // Names of what only some subjects offer. The run asks for them when a subject starts to offer the ability.
  add?: { title: string; panel: string };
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
