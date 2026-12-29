import { valueWithUnit } from './chartUnitText';

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Text for an HTML-mode ECharts tooltip: markup in a server-supplied name must stay text. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => { const escaped = HTML_ESCAPES[ch]; return escaped !== undefined ? escaped : ch; });

export function itemTooltipDetail(name: string, value: number, axis: { valueFormat: (v: number) => string; unit: string }) {
  return `${name}: ${valueWithUnit(axis.valueFormat(value), axis.unit)}`;
}

