import type { ReactNode } from 'react';
import { cn } from '@ap/ui';
import { CHART_MARKS } from './chartMarks';
import type { ChartStatus } from './chartStatus';
import { statusColor, statusGlyph, statusKey } from './chartStatus';

/** The vertical space between the lines of every chart legend: 8px (with 16px text, 24px pitch). */
export const CHART_LEGEND_LINE_GAP = 'gap-y-2';
/** The space between the entries of every chart legend: 12px along a line, 8px between lines. */
export const CHART_LEGEND_GAPS = `gap-x-3 ${CHART_LEGEND_LINE_GAP}`;
/** A legend row, which wraps between its entries. */
export const CHART_LEGEND_ROW = `flex flex-wrap items-center ${CHART_LEGEND_GAPS}`;
/** One entry of a legend: its mark, 4px, its text. A checkbox stands in the entry as a mark does. */
export const CHART_LEGEND_ITEM = 'inline-flex items-center gap-1';

export type LegendEdgeMark = { edge: 'top' | 'bottom'; color: string };

export type ChartLegendSampleProps =
  | { kind: 'status'; status: ChartStatus; fixed?: boolean }
  | { kind: 'line'; stroke: string; strokeWidth?: number; dash?: string; opacity?: number; fixed?: boolean }
  | { kind: 'band'; fill: string; opacity?: number; fixed?: boolean }
  | { kind: 'absent'; fixed?: boolean }
  | { kind: 'event-count'; fill?: string; fixed?: boolean }
  | { kind: 'dense-bin'; fill: string; fixed?: boolean }
  | { kind: 'open-end'; fixed?: boolean }
  | { kind: 'carryover'; fixed?: boolean }
  | { kind: 'circle'; fill?: string; stroke?: string; opacity?: number; fixed?: boolean; className?: string }
  | { kind: 'triangle'; fill?: string; stroke?: string; opacity?: number; fixed?: boolean; className?: string }
  | { kind: 'diamond'; fill?: string; stroke?: string; opacity?: number; fixed?: boolean; className?: string }
  | { kind: 'rect'; fill?: string; stroke?: string; strokeWidth?: number; rx?: number; dashed?: boolean; opacity?: number; mark?: LegendEdgeMark; fixed?: boolean };

/**
 * The one legend sample mark shared by every chart legend (#4560 M2):
 * squares, circles, dashed boxes, status glyphs and symbols stand in 12x12px; lines stand in 24x12px.
 */
export function ChartLegendSample(props: ChartLegendSampleProps) {
  const shrink = props.fixed ? 'shrink-0' : undefined;
  if (props.kind === 'line') {
    return <svg aria-hidden data-legend-sample="line" width="24" height="12" viewBox="0 0 24 12" opacity={props.opacity} className={shrink}>
      <line x1="0" y1="6" x2="24" y2="6" stroke={props.stroke} strokeWidth={props.strokeWidth ?? 2} strokeDasharray={props.dash} />
    </svg>;
  }
  if (props.kind === 'status') {
    return <svg aria-hidden data-legend-sample="status" width="12" height="12" viewBox="0 0 12 12" className={shrink}>
      <text x="6" y="6" textAnchor="middle" dominantBaseline="central" fill={statusColor(props.status)} fontSize="14">{statusGlyph(props.status)}</text>
    </svg>;
  }
  if (props.kind === 'absent') {
    return <svg aria-hidden data-legend-sample="absent" width="12" height="12" viewBox="0 0 12 12" className={cn('shrink-0 text-text-muted', shrink)}>
      <path d="M0 11.5 H12 M0.5 9 V12 M11.5 9 V12" stroke="currentColor" fill="none" />
    </svg>;
  }
  if (props.kind === 'event-count') {
    const fill = props.fill ?? 'currentColor';
    return <svg aria-hidden data-legend-sample="event-count" width="12" height="12" viewBox="0 0 12 12" className={cn(!props.fill && 'text-text-muted', shrink)}>
      <rect x="0" y="6" width="3" height="5" fill={fill} />
      <rect x="4" y="1" width="3" height="10" fill={fill} />
      <rect x="8" y="4" width="3" height="7" fill={fill} />
    </svg>;
  }
  if (props.kind === 'dense-bin') {
    return <svg aria-hidden data-legend-sample="dense-bin" width="12" height="12" viewBox="0 0 12 12" className={shrink}>
      <rect width="12" height="12" rx={CHART_MARKS.legendSwatchRadius} className="fill-border-subtle" />
      <rect y="4" width="12" height="8" rx="1" fill={props.fill} />
    </svg>;
  }
  if (props.kind === 'band') {
    return <svg aria-hidden data-legend-sample="band" width="12" height="12" viewBox="0 0 12 12" className={shrink}>
      <rect x="0" y="1" width="12" height="10" fill={props.fill} opacity={props.opacity} />
    </svg>;
  }
  if (props.kind === 'open-end') {
    return <svg aria-hidden data-legend-sample="open-end" width="12" height="12" viewBox="0 0 12 12" className={shrink}>
      <path d="M0 1H9V11H0Z" className="fill-chart-no-data" />
      <path d="M10 0V12" className="stroke-text-secondary" strokeDasharray="2 2" />
    </svg>;
  }
  if (props.kind === 'carryover') {
    return <svg aria-hidden data-legend-sample="carryover" width="12" height="12" viewBox="0 0 12 12" fill="none" className={cn('stroke-text-secondary', shrink)}>
      <path d="M8 2 L3 6 L8 10" strokeWidth="1.5" />
    </svg>;
  }
  if (props.kind === 'circle') {
    return <svg aria-hidden data-legend-sample="circle" width="12" height="12" viewBox="0 0 12 12" opacity={props.opacity} className={cn(shrink, props.className)}>
      <circle cx="6" cy="6" r="5" fill={props.fill} stroke={props.stroke} />
    </svg>;
  }
  if (props.kind === 'triangle') {
    return <svg aria-hidden data-legend-sample="triangle" width="12" height="12" viewBox="0 0 12 12" opacity={props.opacity} className={cn(shrink, props.className)}>
      <path d="M6 1 L11 11 L1 11 Z" fill={props.fill} stroke={props.stroke} />
    </svg>;
  }
  if (props.kind === 'diamond') {
    const fill = props.fill ?? (props.className?.includes('fill-') ? undefined : 'currentColor');
    const strokeWidth = props.stroke || props.className?.includes('stroke-') ? 1 : undefined;
    return <svg aria-hidden data-legend-sample="diamond" width="12" height="12" viewBox="0 0 12 12" opacity={props.opacity} strokeWidth={strokeWidth} className={cn(shrink, props.className)}>
      <path d="M6 1 L11 6 L6 11 L1 6 Z" fill={fill} stroke={props.stroke} strokeWidth={strokeWidth} />
    </svg>;
  }
  if (props.dashed) {
    const strokeWidth = props.stroke ? (props.strokeWidth ?? 1) : 1;
    const inset = strokeWidth / 2;
    const size = 12 - strokeWidth;
    return <svg aria-hidden data-legend-sample="null-box" width="12" height="12" viewBox="0 0 12 12" opacity={props.opacity} className={shrink}>
      <rect x={inset} y={inset} width={size} height={size} rx={props.rx} fill={props.fill ?? 'none'} stroke={props.stroke} strokeWidth={strokeWidth} strokeDasharray={CHART_MARKS.nullBoxDash.join(' ')} />
    </svg>;
  }
  const edgeStyle = props.mark ? { borderStyle: 'solid' as const, borderColor: props.mark.color, borderWidth: `${props.mark.edge === 'top' ? CHART_MARKS.heatmapEdgeBand : CHART_MARKS.heatmapEdgeRing}px ${CHART_MARKS.heatmapEdgeRing}px ${props.mark.edge === 'bottom' ? CHART_MARKS.heatmapEdgeBand : CHART_MARKS.heatmapEdgeRing}px` } : undefined;
  const strokeStyle = props.stroke ? { borderStyle: 'solid' as const, borderColor: props.stroke, borderWidth: props.strokeWidth ?? 1 } : undefined;
  // Filled squares use CSS borders so forced-colours mode preserves their ring, band and stroke, and an outline when borderless (#4560 M2).
  // eslint-disable-next-line shadcn/no-inline-styles -- swatch reflects runtime chart tokens and forced-colours border geometry
  return <span aria-hidden data-legend-sample="rect" className={cn('inline-block size-3', !props.stroke && !props.mark && 'forced-colors:outline forced-colors:outline-1 forced-colors:outline-current', shrink)} style={{ backgroundColor: props.fill, borderRadius: props.rx, opacity: props.opacity, ...strokeStyle, ...edgeStyle }} />;
}

/** The text of an entry that may be cut to the row, with the whole name for a pointer. */
export function ChartLegendLabel({ name, children = name }: { name: string; children?: ReactNode }) {
  return <span className="min-w-0 max-w-full truncate" title={name}>{children}</span>;
}

/** The glyph that marks a status, as a legend sample. */
export function ChartStatusSample({ status, fixed = false }: { status: ChartStatus; fixed?: boolean }) {
  return <ChartLegendSample kind="status" status={status} fixed={fixed} />;
}

export function ChartStatusLegend({ statuses, singleLine = false }: { statuses: readonly ChartStatus[]; singleLine?: boolean }) {
  return statuses.map(status => <span key={statusKey(status)} className={cn(CHART_LEGEND_ITEM, 'text-xs text-text-secondary', singleLine && 'min-w-0 max-w-full')} data-chart-status-legend>
    <ChartStatusSample status={status} fixed={singleLine} />
    {singleLine ? <ChartLegendLabel name={status.label} /> : status.label}
  </span>);
}
