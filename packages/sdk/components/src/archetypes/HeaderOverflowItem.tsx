import { useId, type ReactNode } from 'react';
import { Button } from '@ap/ui';

/**
 * One row of a page's `⋯` menu. `allowed: false` keeps the row, disabled, with `reason` read as its description
 * (06 §22: a link the user may not follow is shown disabled with the reason, not hidden). The menu closes after `onSelect` runs.
 * A blocked row is `aria-disabled`, not native `disabled`, so Tab still reaches it and its reason is read (root DESIGN.md accessibility
 * exception, #2186); a click or Enter on it does nothing and leaves the menu open.
 */
export function HeaderOverflowItem({ label, onSelect, allowed = true, reason, detail }: {
  label: ReactNode;
  onSelect: () => void;
  allowed?: boolean;
  reason?: ReactNode;
  /** Secondary value at the end of an available action, with its full accessible text. */
  detail?: { label: string; full: string };
}) {
  const reasonId = useId();
  const blocked = !allowed;
  return <div className="grid gap-0.5">
    <Button type="button" variant="ghost" size="sm" wrapText={!!detail} className="w-full justify-start aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      aria-disabled={blocked || undefined} aria-describedby={(blocked ? reason : detail) ? reasonId : undefined}
      onClick={event => {
        // The menu closes on any click that bubbles to it; a blocked row must not act or close it.
        if (blocked) { event.preventDefault(); event.stopPropagation(); return; }
        onSelect();
      }}>{label}{!blocked && detail && <span aria-hidden title={detail.full}
        className="ml-auto min-w-0 max-w-44 whitespace-normal wrap-anywhere text-right text-xs font-normal tabular-nums text-text-muted">{detail.label}</span>}</Button>
    {blocked && reason && <span id={reasonId} className="px-3 text-tiny text-text-muted">{reason}</span>}
    {!blocked && detail && <span id={reasonId} className="sr-only">{detail.full}</span>}
  </div>;
}
