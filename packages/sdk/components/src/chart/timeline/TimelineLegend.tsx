import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@ap/ui';
import { useMessages } from '@ap/kernel';
import { ChartOverflowPopover } from '../analysisChartFrameParts';
import { elementTextFont, measureChartText, useChartFontGeneration } from '../chartTextMeasure';
import { CHART_LEGEND_ITEM, CHART_LEGEND_LINE_GAP } from '../ChartStatusLegend';
import { CHART_MESSAGES } from '../messages';

export type TimelineLegendEntry = {
  readonly key: string;
  readonly label: string;
  readonly sample: ReactNode;
};

const GAP_PX = 12;
const SAMPLE_AND_GAP_PX = 16;
const MORE_BUTTON_RESERVE_PX = 44;

/**
 * Single-line legend for Timeline: chart kinds first, then empty/read states, then highlight lines
 * in list order. Overflowing entries collapse into one "+{n}" button backed by `ChartOverflowPopover`
 * (press or keyboard) and expose hidden names to assistive technology.
 * A rich `note` keeps its own wrapping line below the entries row so it is never truncated.
 */
export function TimelineLegend({
  entries,
  note,
}: {
  entries: readonly TimelineLegendEntry[];
  note?: ReactNode;
}) {
  const m = useMessages(CHART_MESSAGES);
  const descId = useId();
  const fontGeneration = useChartFontGeneration({ enabled: true });
  const rowRef = useRef<HTMLDivElement>(null);
  const widthCache = useRef(new Map<string, number>());
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const [visibleCount, setVisibleCount] = useState<number>(entries.length);
  const [open, setOpen] = useState(false);

  // Clear cached item widths when loaded fonts change.
  const prevFontGen = useRef(fontGeneration);
  if (prevFontGen.current !== fontGeneration) {
    prevFontGen.current = fontGeneration;
    widthCache.current.clear();
  }

  const recompute = useCallback(() => {
    const row = rowRef.current;
    const currentEntries = entriesRef.current;
    if (!row) return;
    const available = row.clientWidth;
    if (available <= 0) {
      setVisibleCount(currentEntries.length);
      return;
    }

    // Harvest actual rendered widths for visible items and prune stale cache entries.
    const activeIds = new Set<string>();
    for (const entry of currentEntries) activeIds.add(`${entry.key}\0${entry.label}`);
    for (const cachedId of widthCache.current.keys()) {
      if (!activeIds.has(cachedId)) widthCache.current.delete(cachedId);
    }
    const nodes = row.querySelectorAll<HTMLElement>('[data-timeline-legend-item]');
    for (const node of nodes) {
      const id = node.dataset.timelineLegendItem;
      const w = Math.ceil(node.getBoundingClientRect().width);
      if (id && w > 0) widthCache.current.set(id, w);
    }

    const font = elementTextFont(row);
    const widths: number[] = [];
    let total = 0;
    for (let i = 0; i < currentEntries.length; i++) {
      const entry = currentEntries[i];
      if (!entry) continue;
      const id = `${entry.key}\0${entry.label}`;
      const cached = widthCache.current.get(id);
      const w = cached ?? (Math.ceil(measureChartText(entry.label, font)) + SAMPLE_AND_GAP_PX);
      widths.push(w);
      total += w + (i > 0 ? GAP_PX : 0);
    }
    if (total <= available + 0.5) {
      setVisibleCount(currentEntries.length);
      return;
    }
    // Reserve space for the "+{n}" pill and its preceding gap.
    let used = 0;
    let fit = 0;
    for (let i = 0; i < widths.length; i++) {
      const w = widths[i] ?? 0;
      const nextUsed = used + (i > 0 ? GAP_PX : 0) + w;
      const needed = nextUsed + GAP_PX + MORE_BUTTON_RESERVE_PX;
      if (needed <= available + 0.5) {
        used = nextUsed;
        fit = i + 1;
      } else {
        break;
      }
    }
    setVisibleCount(fit);
  }, []);

  const entryKey = entries.map(e => `${e.key}:${e.label}`).join('\0');

  useLayoutEffect(() => {
    recompute();
  }, [recompute, entryKey, fontGeneration]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { recompute(); });
    observer.observe(row);
    return () => observer.disconnect();
  }, [recompute]);

  const clampedVisible = Math.min(visibleCount, entries.length);
  const visible = entries.slice(0, clampedVisible);
  const hidden = entries.slice(clampedVisible);

  // Close popover if all items now fit on one line.
  if (hidden.length === 0 && open) {
    setOpen(false);
  }

  return (
    <div
      data-timeline-legend=""
      className="px-4 py-2 t-caption text-text-secondary"
    >
      <div
        ref={rowRef}
        data-timeline-legend-entries=""
        className="flex h-4 flex-nowrap items-center gap-x-3 overflow-hidden whitespace-nowrap"
      >
        {visible.map(entry => (
          <span
            key={entry.key}
            data-timeline-legend-item={`${entry.key}\0${entry.label}`}
            className={cn(CHART_LEGEND_ITEM, 'shrink-0')}
          >
            {entry.sample}
            {entry.label}
          </span>
        ))}

        {hidden.length > 0 && (
          <>
            <ChartOverflowPopover
              label={m('chartLegend')}
              open={open}
              onOpenChange={setOpen}
              trigger={
                <button
                  type="button"
                  aria-label={m('chartLegendMore', { count: hidden.length })}
                  aria-describedby={descId}
                  className="inline-flex h-4 shrink-0 items-center rounded border border-border-control px-1.5 text-xs leading-none tabular-nums text-text-secondary hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
                >
                  +{hidden.length}
                </button>
              }
            >
              <div className={cn('flex flex-col items-start t-caption text-text-secondary', CHART_LEGEND_LINE_GAP)}>
                {hidden.map(entry => (
                  <span key={entry.key} className={CHART_LEGEND_ITEM}>
                    {entry.sample}
                    {entry.label}
                  </span>
                ))}
              </div>
            </ChartOverflowPopover>
            <span id={descId} className="sr-only">
              {hidden.map(entry => entry.label).join(', ')}
            </span>
          </>
        )}
      </div>

      {note && (
        <div data-timeline-legend-note="" className="mt-1 min-w-0 whitespace-normal break-words">
          {note}
        </div>
      )}
    </div>
  );
}
