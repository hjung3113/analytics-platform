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

/** A datum that carries its plain tooltip text so `sameDrawing` sees text changes and the HTML tooltip reads the hovered datum. */
export type TooltipTextDatum = { tooltipText: string };

/**
 * Plain `header: value` tooltip text (` · `-joined) carried on a datum so `sameDrawing` sees renames and the formatter escapes it.
 * An item whose value is empty (a missing bound side, a point without a status) is omitted, as the Chart Frame does (#2426, #3500).
 */
export const datumTooltipText = (headers: readonly string[], values: readonly string[]) =>
  values.flatMap((value, column) => value.trim() ? [`${headers[column]}: ${value}`] : []).join(' · ');

/**
 * HTML-mode tooltip that reads `data.tooltipText` from the hovered datum.
 * `fallback` only supports unit callers that pass `{ seriesIndex, dataIndex }` without `data`; it reads option data, never closures.
 */
export function htmlDatumTooltip<P extends { data?: Partial<TooltipTextDatum> }>(
  fallback?: (params: P) => Partial<TooltipTextDatum> | undefined,
) {
  return {
    renderMode: 'html' as const,
    formatter: (p: P) => {
      const text = (p.data !== undefined ? p.data : fallback?.(p))?.tooltipText;
      return text === undefined ? '' : escapeHtml(text);
    },
  };
}
