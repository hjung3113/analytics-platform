import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@ap/ui';
import type { ThemeColorToken } from '@ap/ui/theme';
import { token } from './EChart';
import { useChartFontGeneration } from './chartTextMeasure';

type RampTick = { fraction: number; text: string };

/** Nearest ramp stop owns the interval between its two midpoints. */
export function heatmapRampBoundaries(count: number) {
  return [0, ...Array.from({ length: count - 1 }, (_, i) => (i + 0.5) / (count - 1)), 1];
}

export function HeatmapRamp({ ramp, boundaries, labels, pivot, inline }: {
  ramp: readonly ThemeColorToken[];
  boundaries: readonly number[];
  labels: readonly string[];
  pivot?: string;
  inline?: boolean;
}) {
  const band = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set());
  const fontGeneration = useChartFontGeneration({ enabled: true });
  const ticks: RampTick[] = labels.map((text, index) => ({ text, fraction: boundaries[index]! }));
  if (pivot !== undefined) ticks.push({ text: pivot, fraction: 0.5 });
  const accessibleName = ticks.map(tick => tick.text).filter(Boolean).join(' · ');

  useLayoutEffect(() => {
    const element = band.current;
    if (!element) return;
    const fit = () => {
      const width = element.clientWidth;
      if (!width) return;
      const occupied: { left: number; right: number }[] = [];
      const invisible = new Set<number>();
      // Endpoints and the named target take priority over intermediate boundaries when space runs out.
      const nodes = [...element.querySelectorAll<HTMLElement>('[data-heatmap-tick]')];
      const order = [0, labels.length - 1, ...(pivot === undefined ? [] : [labels.length]), ...labels.slice(1, -1).map((_, index) => index + 1)];
      for (const index of new Set(order)) {
        const node = nodes[index];
        const fraction = index === labels.length ? 0.5 : boundaries[index];
        if (!node || fraction === undefined) continue;
        const textWidth = node.offsetWidth;
        let left = fraction * width - textWidth / 2;
        if (fraction === 0) left = 0;
        if (fraction === 1) left = width - textWidth;
        const right = left + textWidth;
        if (left < 0 || right > width || occupied.some(other => left < other.right && right > other.left)) {
          invisible.add(index);
        } else {
          occupied.push({ left, right });
        }
      }
      setHidden(invisible);
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [boundaries, labels, pivot, fontGeneration]);

  return <div ref={band} role="group" aria-label={accessibleName} title={accessibleName}
    className={cn('relative min-w-0 pb-4', inline ? 'w-96 max-w-full' : 'w-full')}>
    <div aria-hidden className="flex h-2 overflow-hidden rounded">
      {ramp.map((color, index) =>
        // eslint-disable-next-line shadcn/no-inline-styles -- the ramp uses the exact resolved fill and numeric interval of each step
        <span key={color} data-heatmap-step style={{ backgroundColor: token(color), width: `${100 * (boundaries[index + 1]! - boundaries[index]!)}%` }} />)}
    </div>
    {ticks.map(({ text, fraction }, index) => {
      const target = pivot !== undefined && index === ticks.length - 1;
      return <span key={index} data-heatmap-tick aria-hidden className={cn('absolute top-2 whitespace-nowrap', target && 'left-1/2',
        fraction > 0 && fraction < 1 && '-translate-x-1/2', fraction === 1 && '-translate-x-full', hidden.has(index) && 'invisible')}
        // eslint-disable-next-line shadcn/no-inline-styles -- anchor labels to the numeric boundaries of the ramp
        style={{ left: `${fraction * 100}%` }}>
        {target && <span aria-hidden className="absolute bottom-full left-1/2 h-2 border-l border-border-strong" />}
        <span>{text}</span>
      </span>;
    })}
  </div>;
}
