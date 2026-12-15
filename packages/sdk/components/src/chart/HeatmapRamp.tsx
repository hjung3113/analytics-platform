import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@ap/ui';
import { itemAt, lastAt } from '../itemAt';
import { token } from './EChart';
import { useChartFontGeneration } from './chartTextMeasure';
import type { HeatmapRampScale } from './heatmapScale';

type RampTick = { text: string; fraction: number };
type LabelBox = { left: number; right: number };
type LabelPlacement = number | null;
const MIN_TICK_LABEL_GAP = 8;

function labelFits(left: number, width: number, bandWidth: number, occupied: readonly LabelBox[]) {
  const right = left + width;
  return left >= 0 && right <= bandWidth &&
    occupied.every(box => right + MIN_TICK_LABEL_GAP <= box.left || left >= box.right + MIN_TICK_LABEL_GAP);
}

function placeThreshold(cut: number, width: number, bandWidth: number, occupied: readonly LabelBox[]) {
  const centered = cut - width / 2;
  // The left edge can travel only within the band and only as far as the cut stays inside the label.
  const minLeft = Math.max(0, cut - width);
  const maxLeft = Math.min(cut, bandWidth - width);
  const candidates = [Math.max(minLeft, Math.min(centered, maxLeft)), ...occupied.flatMap(box => [
    box.left - MIN_TICK_LABEL_GAP - width,
    box.right + MIN_TICK_LABEL_GAP,
  ])];
  let nearest: number | null = null;
  for (const left of candidates) {
    if (left < minLeft || left > maxLeft || !labelFits(left, width, bandWidth, occupied)) continue;
    if (nearest === null || Math.abs(left - centered) < Math.abs(nearest - centered)) nearest = left;
  }
  return nearest;
}

function deduplicateCutTicks(ticks: readonly RampTick[]): RampTick[] {
  if (ticks.length <= 2) return [...ticks];
  const first = itemAt(ticks, 0);
  const last = lastAt(ticks);
  const seen = new Set([first.text, last.text]);
  const kept: RampTick[] = [first];
  for (let index = 1; index < ticks.length - 1; index++) {
    const tick = itemAt(ticks, index);
    if (seen.has(tick.text)) continue;
    seen.add(tick.text);
    kept.push(tick);
  }
  kept.push(last);
  return kept;
}

export function HeatmapRamp({ scale, unit, format = String, pivot, inline }: {
  scale: HeatmapRampScale;
  unit: string;
  format?: (value: number) => string;
  pivot?: string;
  inline?: boolean;
}) {
  const band = useRef<HTMLDivElement>(null);
  const [placements, setPlacements] = useState<readonly LabelPlacement[]>([]);
  const fontGeneration = useChartFontGeneration({ enabled: true });
  const { steps, ticks: cuts } = scale;
  const pivotStep = pivot === undefined ? undefined : steps.find(({ from, to }) => from < 0.5 && to > 0.5);
  const displayedCuts = useMemo(
    () => deduplicateCutTicks(cuts.map(({ value, fraction }) => ({ text: `${format(value)} ${unit}`, fraction }))),
    [cuts, format, unit],
  );
  const ticks = [...displayedCuts];
  if (pivot !== undefined) ticks.push({ text: pivot, fraction: 0.5 });
  const accessibleName = [...new Set(ticks.map(tick => tick.text).filter(Boolean))].join(' · ');

  useLayoutEffect(() => {
    const element = band.current;
    if (!element) return;
    const fit = () => {
      const width = element.getBoundingClientRect().width || element.clientWidth;
      if (!width) return;
      const occupied: LabelBox[] = [];
      const next: LabelPlacement[] = [];
      // Endpoints and the named target take priority over intermediate boundaries when space runs out.
      const nodes = [...element.querySelectorAll<HTMLElement>('[data-heatmap-tick]')];
      const cutCount = displayedCuts.length;
      const order = [0, cutCount - 1, ...(pivot === undefined ? [] : [cutCount]), ...displayedCuts.slice(1, -1).map((_, index) => index + 1)];
      for (const index of new Set(order)) {
        const node = nodes[index];
        const fraction = index === cutCount ? 0.5 : displayedCuts[index]?.fraction;
        if (!node || fraction === undefined) continue;
        const textWidth = node.getBoundingClientRect().width || node.offsetWidth;
        const cut = fraction * width;
        let anchor = cut - textWidth / 2;
        if (fraction === 0) anchor = 0;
        if (fraction === 1) anchor = width - textWidth;
        const isThreshold = fraction === pivotStep?.from || fraction === pivotStep?.to;
        let left = anchor;
        if (!labelFits(anchor, textWidth, width, occupied)) {
          const shifted = isThreshold ? placeThreshold(cut, textWidth, width, occupied) : null;
          if (shifted === null) {
            next[index] = null;
            continue;
          }
          left = shifted;
        }
        next[index] = left - anchor;
        occupied.push({ left, right: left + textWidth });
      }
      setPlacements(next);
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [displayedCuts, pivot, pivotStep, fontGeneration]);

  return <div ref={band} role="group" aria-label={accessibleName} title={accessibleName}
    className={cn('relative min-w-0 pb-4', inline ? 'w-96 max-w-full' : 'w-full')}>
    <div aria-hidden className="flex h-2 overflow-hidden rounded">
      {steps.map(({ color, from, to }) =>
        // eslint-disable-next-line shadcn/no-inline-styles -- the ramp uses the exact resolved fill and numeric interval of each step
        <span key={color} data-heatmap-step style={{ backgroundColor: token(color), width: `${100 * (to - from)}%` }} />)}
    </div>
    {ticks.map(({ text, fraction }, index) => {
      const target = pivot !== undefined && index === ticks.length - 1;
      const shift = placements[index];
      return <span key={index} data-heatmap-tick aria-hidden className={cn('absolute top-2 whitespace-nowrap', target && 'left-1/2',
        fraction > 0 && fraction < 1 && '-translate-x-1/2', fraction === 1 && '-translate-x-full', shift === null && 'invisible')}
        // eslint-disable-next-line shadcn/no-inline-styles -- place each label against its numeric boundary using measured text widths
        style={{ left: `${fraction * 100}%`, transform: shift ? `translateX(${shift}px)` : undefined }}>
        {target && <span aria-hidden className="absolute bottom-full left-1/2 h-2 border-l border-border-strong" />}
        <span>{text}</span>
      </span>;
    })}
  </div>;
}
