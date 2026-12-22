import { escapeHtml } from './chartText';

/** A label on a helper series' datum: its coordinates first (the axis encoding reads `value`), then what it says. */
export type LabelDatum = { value: number[]; name: string; header: string };

/**
 * One label datum. The name and the header are data, not a formatter closure: a rename is a new drawing (`sameDrawing` sees it) and the
 * tooltip reads the hovered datum, the one the item draws.
 */
export const labelDatum = (value: number[], label: { name: string; header: string }): LabelDatum => ({ value, ...label });

/**
 * The tooltip of a helper series that carries label data. `hoverable` is the caller's rule for when its names cannot be read whole;
 * otherwise there is none, as on main. The text is HTML-escaped: the tooltip is HTML.
 */
export function labelTooltip(hoverable: boolean) {
  if (!hoverable) return { show: false };
  return { trigger: 'item', formatter: (p: { data?: LabelDatum }) => (p.data ? escapeHtml(`${p.data.header}: ${p.data.name}`) : '') };
}

/**
 * The one line form of every chart kind's item tooltip: the segments joined with ` · `, and a segment with no value (undefined, empty or
 * whitespace) omitted, as the Chart Frame does (#2426, #3500).
 */
export const tooltipLine = (segments: readonly (string | undefined)[]) =>
  segments.flatMap(segment => segment?.trim() ? [segment] : []).join(' · ');

/** Add a header only when the value contains text. */
export const tooltipValueSegments = (headers: readonly string[], values: readonly string[]) =>
  values.map((value, column) => value.trim() ? `${headers[column]}: ${value}` : undefined);
