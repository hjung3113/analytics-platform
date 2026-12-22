import type { ThemeColorToken } from '@ap/ui/theme';

/** One thing a flow passes through. `color` defaults to the category colour order, by position in `items`. */
export type SankeyItem = { id: string; label: string; color?: ThemeColorToken };
/** An item, or an item with the part of it that was used. */
export type SankeyVisit = string | { item: string; part?: string };
/** One ordered path and the value that took it. Repeats of an item stay in order. */
export type SankeyPath = { steps: readonly SankeyVisit[]; value: number };
/** A total that moved from one item to another. */
export type SankeyTotal = { from: SankeyVisit; to: SankeyVisit; value: number };
/** `step` 1 is the move out of the first column. */
export type SankeySteppedTotal = SankeyTotal & { step: number };

/** What the chart sends on. `step` is the 1-based column; it is absent where the data has no order. `part` is null for units with no part given and absent while the node is not split. */
export type SankeyPlace = { item: string; step?: number; part?: string | null };
export type SankeySelection =
  | ({ kind: 'item' } & SankeyPlace)
  | { kind: 'flow'; from: SankeyPlace; to: SankeyPlace }
  | { kind: 'path'; steps: readonly SankeyPlace[] };

type SankeyInput =
  /** Full form: the order is known, so a return to an earlier item reads left to right. */
  | { paths: readonly SankeyPath[]; totals?: never }
  /** For data that has lost the order. Give every total a `step`, or none of them. */
  | { paths?: never; totals: readonly SankeySteppedTotal[] | readonly (SankeyTotal & { step?: never })[] };

export type SankeySpec = SankeyInput & {
  kind: 'sankey';
  /** Declaration order is the top-to-bottom order of every column. Totals without a `step` are the exception: their columns are ordered by where the ribbons come in, so that ribbons cross less. */
  items: readonly SankeyItem[];
  /** Ribbon colour at rest. Default `quiet`: neutral grey. `source`: the colour of the item the ribbon leaves. */
  ribbonColor?: 'quiet' | 'source';
  /** Turns on splitting a node by the parts its visits name. */
  parts?: {
    /** What a part is called, for example `Slot`. */
    label: string;
    /** Nodes that start split; without `step`, the item in every column. The reader splits and joins the others. An item whose parts do not add up to its own amount stays whole, and the chart says so. */
    split?: readonly { item: string; step?: number }[];
  };
  /** Named items per column, largest first; two or more others become Other. A single one keeps its name, since a group of one takes the same row, so a column can hold one more than this. Default 8. A split node keeps as many parts by the same rule. */
  maxItemsPerStep?: number;
  /** Items under this fraction of the total also join Other, unless only one item would be in it. Default 0.03; 0 turns it off. */
  minShare?: number;
  /** Columns shown before the reader extends them: at least 2, and never more than 60 however far they extend. Default 6. The table view and the CSV list every column. */
  maxSteps?: number;
  valueFormat?: (v: number) => string;
  /** Selection only. Null when the selection is cleared, or is Other, a later-steps node or an end, which have no consumer id. */
  onSelectedChange?: (selection: SankeySelection | null) => void;
};
