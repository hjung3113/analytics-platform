type Span = Readonly<{ left: number; right: number }>;

/** Positions are measured in fractions of a pixel. */
const ROUNDING_PX = 1;

/**
 * How far to scroll so that `chip` stands clear of both buttons, or 0 when it already does. A chip wider than the space
 * between them shows its start.
 */
export function edgeRevealDelta(chip: Span, width: number, band: number): number {
  const fromStart = chip.left - band;
  return fromStart < 0 ? fromStart : Math.min(fromStart, Math.max(0, chip.right - (width - band)));
}

/**
 * How far to scroll a row of chips so that the first chip not clear of the button on `side` comes next to the button
 * on the other side. `chips` are in row order, measured from the left edge of the `width` px strip, and `band` is what
 * a button takes at each end. Moving by chips and not by a share of the width leaves no chip out between two stops.
 * A chip wider than the space between the bands is passed once it is at the near one.
 */
export function edgeScrollDelta(side: 'left' | 'right', chips: readonly Span[], width: number, band: number): number {
  const start = band;
  const end = width - band;
  if (side === 'right') {
    const next = chips.find(chip => chip.right > end + ROUNDING_PX && chip.left > start + ROUNDING_PX);
    if (next) return next.left - start;
    const last = chips.at(-1);
    return last ? Math.max(0, last.right - end) : 0;
  }
  const previous = chips.filter(chip => chip.left < start - ROUNDING_PX && chip.right < end - ROUNDING_PX).at(-1);
  if (previous) return previous.right - end;
  const [first] = chips;
  return first ? Math.min(0, first.left - start) : 0;
}
