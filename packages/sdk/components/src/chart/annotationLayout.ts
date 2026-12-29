/** One note's range in axis units: epoch ms on a time axis, a category index on a category axis. */
export type NoteSpan = { from: number; to: number };

const MIN_LABEL_WIDTH = 24;

/** Row for each note: notes whose ranges overlap take successive rows. Depends only on the spans, so callers cache it across zoom and resize. */
export function assignNoteLevels(spans: readonly NoteSpan[]): number[] {
  const placed: { from: number; to: number; level: number }[] = [];
  return spans.map(span => {
    const from = Math.min(span.from, span.to);
    const to = Math.max(span.from, span.to);
    const taken = new Set(placed.filter(o => o.from <= to && from <= o.to).map(o => o.level));
    let level = 0;
    while (taken.has(level)) level++;
    placed.push({ from, to, level });
    return level;
  });
}

/** Pixel budget per note, clamped to the plot so a long text truncates with an ellipsis instead of running past the chart edge. */
export function noteLabelWidths(spans: readonly NoteSpan[], pxPerUnit: number, plotWidth: number): number[] {
  return spans.map(span => Math.min(Math.max(plotWidth, MIN_LABEL_WIDTH), Math.max(MIN_LABEL_WIDTH, Math.round(Math.abs(span.to - span.from) * pxPerUnit))));
}

/**
 * Row of the selection label among the note labels: the first one no note takes where the two would meet. `edge` is half a category band (0 on a
 * time axis) and `pad` is what the label needs beyond its own range, both in axis units.
 */
export function selectionLabelRow(selection: NoteSpan, notes: readonly NoteSpan[], levels: readonly number[], { edge, pad }: { edge: number; pad: number }): number {
  const from = Math.min(selection.from, selection.to) - edge - pad;
  const to = Math.max(selection.from, selection.to) + edge + pad;
  const taken = new Set(levels.filter((_, n) => {
    const note = notes[n];
    return note !== undefined && Math.min(note.from, note.to) - edge < to && Math.max(note.from, note.to) + edge > from;
  }));
  let row = 0;
  while (taken.has(row)) row++;
  return row;
}
