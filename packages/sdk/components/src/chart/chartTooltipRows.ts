export type TooltipLine = { value: number | null; html: string };

/** Measure the complete content first. When it overflows, the lowest kept row gives its place to the pin. */
export function cutTooltipLines(rows: readonly TooltipLine[], { fits, pin, summary, header, fixed }: {
  fits: (lines: readonly string[]) => boolean;
  pin: () => number | undefined;
  summary: (omitted: number) => string;
  header?: string;
  fixed: readonly string[];
}): string[] {
  const heading = header === undefined ? [] : [header];
  const full = [...heading, ...rows.map(row => row.html), ...fixed];
  if (fits(full) || rows.length === 0) return full;

  const ranked = rows.map((row, index) => ({ row, index }))
    .sort((a, b) => (b.row.value ?? -Infinity) - (a.row.value ?? -Infinity) || a.index - b.index);
  const pinnedIndex = pin();
  const pinned = ranked.find(entry => entry.index === pinnedIndex);
  const minimum = pinned ? 1 : 0;
  let lines = full;
  for (let count = ranked.length - 1; count >= minimum; count--) {
    const shown = ranked.slice(0, count);
    if (pinned && !shown.includes(pinned)) shown[count - 1] = pinned;
    lines = [...heading, ...shown.map(entry => entry.row.html), summary(rows.length - count), ...fixed];
    if (fits(lines)) break;
  }
  // At very small heights even the pin, summary and fixed content may exceed the viewport.
  return lines;
}
