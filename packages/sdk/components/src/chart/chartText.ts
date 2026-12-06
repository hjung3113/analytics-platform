const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Text for an HTML-mode ECharts tooltip: markup in a server-supplied name must stay text. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);

export function itemTooltipDetail(name: string, value: number, axis: { valueFormat: (v: number) => string; unit: string }) {
  const formatted = `${axis.valueFormat(value)} ${axis.unit}`.trim();
  return `${name}: ${formatted}`;
}

