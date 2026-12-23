import { cn } from '@ap/ui';

/**
 * The unit of a picture whose value axis does not say it: the head of the legend row. `row` = there is no legend row, so it stands on its own above
 * the plot. `beside` = it shares a line that does not wrap and leaves half of it to the colour ramp.
 */
export function ChartUnitLine({ id, text, compact = false, row = false, beside = false }: { id?: string; text: string; compact?: boolean; row?: boolean; beside?: boolean }) {
  if (!text) return null;
  const line = <span id={id} data-chart-unit className={cn('min-w-0 shrink-0 whitespace-normal break-words text-text-secondary', beside ? 'max-w-1/2' : 'max-w-full', compact ? 'text-tiny' : 'text-xs')}>{text}</span>;
  return row ? <div className="shrink-0 px-4 pt-2">{line}</div> : line;
}
