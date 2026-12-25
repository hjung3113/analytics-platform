import { createContext, useContext, useId, useRef, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { formatNumber } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { Button, cn, FocusTooltip } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';

const InSelectionBar = createContext(false);
/** The table's bar already draws the frame, the count and «선택 해제», so a `BatchActionBar` inside it leaves them out. */
export const useInSelectionBar = () => useContext(InSelectionBar);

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

/** Selected-rows bar below the rows (`rowSelection`). Its element and the page's content stay mounted while nothing is selected, so a result can stay. */
export function SelectionBar({ lang, embedded, count, hidden, collapsed, onKeepVisible, onClear, children }: Props) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const countRef = useRef<HTMLSpanElement>(null);
  const selected = count > 0;
  const hasContent = children != null && typeof children !== 'boolean';
  return <div data-table-selection-bar="" className={cn('sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm', !embedded && 'rounded-b-lg',
    (selected || hasContent) && 'border-t border-border-subtle px-3 py-2',
    selected ? 'min-h-11 bg-accent-primary-soft' : 'bg-surface-card has-[[data-batch-bar-empty]]:border-t-0 has-[[data-batch-bar-empty]]:p-0')}>
    {selected && <span ref={countRef} tabIndex={-1} aria-live="polite" className="font-semibold tabular focus-visible:outline-hidden" data-testid="selected-count">
      {m('tableSelectionBarCount', { count: formatNumber(count, lang) })}
      {hidden > 0 && <span className="font-normal text-text-secondary"> · {m('tableSelectionBarHidden', { count: formatNumber(hidden, lang) })}</span>}
      {collapsed > 0 && <span className="font-normal text-text-secondary"> · {m('tableSelectedCollapsedNote', { count: formatNumber(collapsed, lang) })}</span>}
    </span>}
    <div key="content" className="min-w-0 flex-1"><InSelectionBar.Provider value>{children}</InSelectionBar.Provider></div>
    {selected && hidden > 0 && <Button variant="ghost" size="toolbar" onClick={() => { countRef.current?.focus(); onKeepVisible(); }}>{m('tableSelectionBarKeepVisible')}</Button>}
    {selected && <Button variant="ghost" size="toolbar" onClick={onClear}>{m('tableClearSelection')}</Button>}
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
