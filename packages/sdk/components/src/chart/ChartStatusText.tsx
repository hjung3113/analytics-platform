import type { CSSProperties } from 'react';
import { statusColor, statusGlyph, statusLabel, type ChartStatus, type HeatmapStatusEdge } from './chartStatus';

export function ChartStatusText({ status, edge, color = statusColor(status) }: { status: ChartStatus; edge?: HeatmapStatusEdge; color?: string }) {
  if (edge) return statusLabel(status);
  return <><span className="text-(color:--chart-status-text-color)" style={{ '--chart-status-text-color': color } as CSSProperties}>{statusGlyph(status)}</span> {statusLabel(status)}</>;
}
