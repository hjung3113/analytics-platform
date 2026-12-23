import { cn } from '@ap/ui';

/** The unit of a picture whose value axis does not say it: the head of the legend row. `row` = there is no legend row, so it stands on its own above the plot. */
export function ChartUnitLine({ text, compact = false, row = false }: { text: string; compact?: boolean; row?: boolean }) {
  if (!text) return null;
  const line = <span data-chart-unit className={cn('min-w-0 max-w-full shrink-0 whitespace-normal break-words text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{text}</span>;
  return row ? <div className="shrink-0 px-4 pt-2">{line}</div> : line;
}
