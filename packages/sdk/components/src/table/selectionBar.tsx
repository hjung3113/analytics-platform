import { createContext, useContext, useId, useRef, useState, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { formatNumber } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { Button, cn, FocusTooltip } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';

const ActionsSlot = createContext<HTMLElement | null | undefined>(undefined);
/**
 * Where a `BatchActionBar` inside the table's bar puts its action buttons: the row that already has the count and «선택 해제».
 * `undefined` outside the table's bar, null before the row is mounted.
 */
export const useSelectionActionsSlot = () => useContext(ActionsSlot);

type Props = {
  lang: 'ko' | 'en';
  /** The surrounding card draws the corners. */
  embedded: boolean;
  count: number;
  /** Selected rows the column filters hide, on every page. */
  hidden: number;
  /** Selected rows of this page inside a collapsed group. */
  collapsed: number;
  onKeepVisible: () => void;
  onClear: () => void;
  children: ReactNode;
};

/**
 * Selected-rows bar below the rows (`rowSelection`): the page's content (a notice, a result) on top, one row with the count and the actions under it.
 * Both elements stay mounted while nothing is selected, so a result can stay and focus is never on a remounted node.
 */
export function SelectionBar({ lang, embedded, count, hidden, collapsed, onKeepVisible, onClear, children }: Props) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const countRef = useRef<HTMLSpanElement>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const selected = count > 0;
  return <div data-table-selection-bar="" className={cn('sticky bottom-0 z-10 flex shrink-0 flex-col text-sm', !embedded && 'rounded-b-lg', selected ? 'bg-accent-primary-soft' : 'bg-surface-card')}>
    {/* Without a visible result it takes no space, but stays rendered: it holds the live region. */}
    <div className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto border-t border-border-subtle px-3 py-2 empty:border-t-0 empty:p-0 has-[>[data-batch-bar-empty]:only-child]:border-t-0 has-[>[data-batch-bar-empty]:only-child]:p-0">
      <ActionsSlot.Provider value={actionsSlot}>{children}</ActionsSlot.Provider>
    </div>
    <div className={selected ? 'flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border-subtle px-3 py-2' : 'hidden'}>
      {selected && <span ref={countRef} tabIndex={-1} aria-live="polite" className="font-semibold tabular focus-visible:outline-hidden" data-testid="selected-count">
        {m('tableSelectionBarCount', { count: formatNumber(count, lang) })}
        {hidden > 0 && <span className="font-normal text-text-secondary"> · {m('tableSelectionBarHidden', { count: formatNumber(hidden, lang) })}</span>}
        {collapsed > 0 && <span className="font-normal text-text-secondary"> · {m('tableSelectedCollapsedNote', { count: formatNumber(collapsed, lang) })}</span>}
      </span>}
      <div ref={setActionsSlot} className="min-w-0 flex-1" />
      {selected && hidden > 0 && <Button variant="ghost" size="toolbar" onClick={() => { countRef.current?.focus(); onKeepVisible(); }}>{m('tableSelectionBarKeepVisible')}</Button>}
      {selected && <Button variant="ghost" size="toolbar" onClick={onClear}>{m('tableClearSelection')}</Button>}
    </div>
  </div>;
}

/** Takes the place of the row checkbox (`rowLockReason`). A focusable button, so the reason is reachable without a pointer. */
export function RowLock({ label, reason }: { label: string; reason: string }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const reasonId = useId();
  return <>
    <FocusTooltip label={reason} describedBy={reasonId}>
      <button type="button" aria-disabled="true" aria-label={m('tableRowLocked', { id: label })}
        className="inline-flex size-3.5 cursor-default items-center justify-center rounded-xs text-text-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring">
        <Lock aria-hidden className="size-3.5 shrink-0" />
      </button>
    </FocusTooltip>
    <span id={reasonId} hidden>{reason}</span>
  </>;
}
