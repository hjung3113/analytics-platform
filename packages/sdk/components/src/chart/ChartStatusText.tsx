import type { CSSProperties } from 'react';
import { statusColor, statusGlyph, statusLabel, type ChartStatus } from './chartStatus';

export function ChartStatusText({ status, color = statusColor(status) }: { status: ChartStatus; color?: string }) {
  return <><span className="text-(color:--chart-status-text-color)" style={{ '--chart-status-text-color': color } as CSSProperties}>{statusGlyph(status)}</span> {statusLabel(status)}</>;
}
